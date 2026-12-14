// Session-private typed MCP relay; native capability exists only in this broker's memory.
import {readFile,lstat} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {createServer,createConnection} from 'node:net';
import {createInterface} from 'node:readline';
import {join,resolve} from 'node:path';
import {pathToFileURL,fileURLToPath} from 'node:url';
import {createTasks} from './tasks.mjs';
import {createGroups} from './groups.mjs';
const fail=()=>new Error('Typed task relay refused; ask owner, do not move batteries.');
const missingContract=()=>Object.assign(new Error('HERMES_HOST_BRIDGE_MISSING: Hermes host bridge is not configured. Provision hermes-provider/host-bridge-contract.json locally; see docs/HERMES-SETUP.md. The example is not active configuration.'),{code:'HERMES_HOST_BRIDGE_MISSING'});
async function readJSON(p){const info=await lstat(p);if(!info.isFile()||info.isSymbolicLink()||info.size>262144)throw fail();return JSON.parse(await readFile(p,'utf8'));}
export function endpoint(home){return '\\\\.\\pipe\\agent-limits-task-'+createHash('sha256').update(resolve(home)).digest('hex').slice(0,40);}
const names=['task_list','task_dispatch','task_status','task_cancel','task_observe','task_result'];
function definitions(){return names.map(name=>({name,description:name==='task_dispatch'?'Dispatch ONLY an owner-approved task ID/revision on its fixed battery. Never rename or move the work.':name.replaceAll('_',' '),inputSchema:name==='task_list'?{type:'object',properties:{},additionalProperties:false}:{type:'object',properties:{taskId:{type:'string'},revision:{type:'integer'}},required:['taskId','revision'],additionalProperties:false}}));}
async function broker(home){
 const record=await readJSON(join(home,'launch.json'));
 if(record.orchestrator!==true||record.sessionId!==process.env.CANVASTTY_TERMINAL_SESSION_ID)throw fail();
 let contract;
 try{contract=await readJSON(fileURLToPath(new URL('../hermes-provider/host-bridge-contract.json',import.meta.url)));}
 catch(error){if(error.code==='ENOENT')throw missingContract();throw error;}
 const helper=Object.keys(contract.file_hashes).find(p=>p.endsWith('orchestration-helper.mjs'));
 if(createHash('sha256').update(await readFile(helper)).digest('hex')!==contract.file_hashes[helper])throw fail();
 const {OrchestrationClient}=await import(pathToFileURL(helper));
 const identity={address:process.env.CANVASTTY_ORCHESTRATION_ADDRESS,capabilityToken:process.env.CANVASTTY_ORCHESTRATION_CAPABILITY,connectionId:process.env.CANVASTTY_ORCHESTRATION_CONNECTION_ID,terminalSessionId:record.sessionId};
 if(Object.values(identity).some(v=>typeof v!=='string'||!v))throw fail();
 for(const key of Object.keys(process.env))if(key.startsWith('CANVASTTY_ORCHESTRATION_')||key.startsWith('CANVASTTY_CONTROL_'))delete process.env[key];
 const client=new OrchestrationClient(identity,{callTimeoutMs:10000});
 const groups=createGroups(record.groupsFile,async()=>{throw fail();});
 const tasks=createTasks({file:record.taskStore,groups});let ticking=false;
 async function dispatch(request){
  const response=result=>({jsonrpc:'2.0',id:request.id??null,result});
  if(request.method==='initialize'){await client.connect();return response({protocolVersion:'2025-06-18',capabilities:{tools:{}},serverInfo:{name:'canvastty-bound-tasks',version:'1.0'},instructions:'Use task_list and owner-approved task IDs only. Exhaustion waits for the SAME group; never copy or rename work onto another battery.'});}
  if(request.method==='tools/list')return response({tools:definitions()});
  if(request.method==='ping')return response({});
  if(request.method?.startsWith('notifications/'))return null;
  if(request.method!=='tools/call')return {jsonrpc:'2.0',id:request.id??null,error:{code:-32601,message:'Method not found'}};
  try{
   const {name,arguments:args={}}=request.params||{};if(!names.includes(name))throw fail();
   let result;
   if(name==='task_list'){
    if(Object.keys(args).length)throw fail();
    const state=await tasks.get();result={ownGroup:record.groupId,tasks:state.tasks.filter(t=>t.sessionId===record.sessionId),groups:(await groups.get()).groups.map(g=>({id:g.id,name:g.name,allowNewTasks:g.allowNewTasks===true}))};
   }else if(name==='task_observe'||name==='task_result'){
    const task=await tasks.model(record.sessionId,'task.status',args,client);if(!task.childId)throw fail();
    result=await client.call(name==='task_observe'?'observe_agent':'get_agent_result',{sessionId:task.childId});
   }else result=await tasks.model(record.sessionId,name.replace('_','.'),args,client);
   return response({content:[{type:'text',text:JSON.stringify(result)}],isError:false});
  }catch{return response({content:[{type:'text',text:'Task operation refused or unconfirmed; inspect task status and ask the owner. Never reroute.'}],isError:true});}
 }
 const sockets=new Set();
 const server=createServer(socket=>{sockets.add(socket);socket.on('error',()=>{});socket.on('close',()=>sockets.delete(socket));
  createInterface({input:socket}).on('line',line=>{if(Buffer.byteLength(line)>16384){socket.destroy();return;}let request;try{request=JSON.parse(line);}catch{socket.destroy();return;}
   void dispatch(request).then(result=>{if(result&&!socket.destroyed)socket.write(JSON.stringify(result)+'\n');},()=>{if(!socket.destroyed)socket.write(JSON.stringify({jsonrpc:'2.0',id:request.id??null,error:{code:-32000,message:'Native bridge unavailable; no task dispatch'}})+'\n');});});
 });
 await new Promise((ok,no)=>{server.once('error',no);server.listen(endpoint(home),ok);});
 const timer=setInterval(()=>{if(ticking)return;ticking=true;void tasks.tick(record.sessionId,client).catch(()=>{}).finally(()=>{ticking=false;});},5000);timer.unref();
 let closed=false;function close(){if(closed)return;closed=true;clearInterval(timer);client.close();for(const socket of sockets)socket.destroy();server.close();process.stdin.pause();}
 process.stdin.resume();process.stdin.on('end',close);process.on('SIGTERM',close);process.stdout.write('READY\n');
}
function proxy(home){
 const socket=createConnection(endpoint(home));socket.on('error',()=>{process.exitCode=1;process.stdin.pause();});
 socket.on('connect',()=>process.stdin.pipe(socket));socket.pipe(process.stdout,{end:false});
 process.stdin.on('end',()=>socket.destroy());socket.on('close',()=>process.stdin.pause());
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
 const index=process.argv.indexOf('--home'),home=process.argv[index+1];
 if(index<0||!home)process.exitCode=1;
 else if(process.argv.includes('--broker'))void broker(home).catch(error=>{process.exitCode=1;process.stderr.write((error.code==='HERMES_HOST_BRIDGE_MISSING'?missingContract().message:'Task relay unavailable')+'\n');});
 else if(process.argv.includes('--stdio'))proxy(home);else process.exitCode=1;
}
