// Plugin-owned coordinator. Uses public sessions API, never native orchestrator role.
import {teamManager} from './team.mjs';
import {readFile,lstat} from 'node:fs/promises';import {createServer} from 'node:net';import {createInterface} from 'node:readline';import {join,resolve,dirname,basename} from 'node:path';import {timingSafeEqual} from 'node:crypto';
import {coordinatorEndpoint} from './coordinator-ticket.mjs';import {tools,definitions} from './coordinator-protocol.mjs';
const fail=()=>new Error('Coordinator operation refused or unconfirmed');
const liveStatuses=new Set(['idle','working','running','needs_approval']);
async function readJSON(file){const i=await lstat(file);if(!i.isFile()||i.isSymbolicLink()||i.size>262144)throw fail();return JSON.parse(await readFile(file,'utf8'));}
export function createCoordinator({root,tasks,groups,launcher,host,now=Date.now}){
 const sockets=new Set();let server,promise,timer,ticking=false;
 async function sessions(){const result=await host('sessions.list',{ownedOnly:true});if(!Array.isArray(result?.sessions))throw fail();return result.sessions;}
 async function owned(id){const row=(await sessions()).find(s=>s.id===id&&s.owned!==false);if(!row)throw fail();return row;}
 async function alive(id){const row=await owned(id);if(row.exitCode!==null&&row.exitCode!==undefined||!liveStatuses.has(row.status))throw fail();return row;}
 async function homeOf(id){const ref=await readJSON(join(root,'sessions',id+'.json'));if(!/^[a-f0-9-]{36}$/.test(ref.launchId))throw fail();return join(root,'runs',ref.launchId);}
 async function check(message){
  if(!message||typeof message.home!=='string'||typeof message.token!=='string'||!/^[a-f0-9]{64}$/.test(message.token))throw fail();
  const home=resolve(message.home);if(dirname(home)!==resolve(root,'runs')||!/^[a-f0-9-]{36}$/.test(basename(home)))throw fail();
  const record=await readJSON(join(home,'launch.json'));
  if(record.pluginCoordinator!==true||resolve(record.home)!==home||record.coordinatorEndpoint!==coordinatorEndpoint(root)||typeof record.coordinatorToken!=='string')throw fail();
  const a=Buffer.from(record.coordinatorToken),b=Buffer.from(message.token);if(a.length!==b.length||!timingSafeEqual(a,b))throw fail();
  await alive(record.sessionId);return record;
 }
 function bridge(parent){return {call:async(name,args)=>{
  if(name==='spawn_agent'){
   const snapshot=await tasks.get(),p=args.launchOptions?.['local.agent-limits'];
   const task=snapshot.tasks.find(t=>t.sessionId===parent&&t.taskId===p?.taskId&&String(t.revision)===p.revision&&t.groupId===p.groupId&&t.state==='DISPATCHING');
   if(!task||task.prompt!==args.prompt||resolve(task.cwd)!==resolve(args.cwd))throw fail();
   const child=await launcher.launchTask(task);let ready=false;const deadline=Date.now()+40000;
   while(Date.now()<deadline){const row=await alive(child.sessionId);const current=(await tasks.get()).tasks.find(t=>t.taskId===task.taskId&&t.revision===task.revision);
    if(row.status==='needs_approval')throw fail();
    if(current?.preparedSessionId===child.sessionId&&current.home&&['idle','working','running'].includes(row.status)){ready=true;break;}await new Promise(r=>setTimeout(r,150));
   }
   if(!ready)throw fail();const sent=await host('sessions.send',{sessionId:child.sessionId,text:task.prompt,submit:true});if(sent?.sent!==true)throw fail();return child;
  }
  const task=(await tasks.get()).tasks.find(t=>t.sessionId===parent&&t.childId===args.sessionId);if(!task)throw fail();
  const row=await owned(args.sessionId);
  if(name==='cancel_agent')return host('sessions.stop',{sessionId:args.sessionId});
  if(name==='send_to_agent'){
   if(task.state!=='RESUMING'||row.status==='needs_approval'||!args.prompt.startsWith(`Continue the SAME approved task ${task.taskId}, revision ${task.revision},`))throw fail();
   const sent=await host('sessions.send',{sessionId:args.sessionId,text:args.prompt,submit:true});if(sent?.sent!==true)throw fail();return sent;
  }
  if(name==='observe_agent'||name==='get_agent_result'){
   const result=task.home?await launcher.readTaskResult(task):{resultAvailable:false};
   return {session:row,...result,replyReady:result.resultAvailable===true&&row.status==='idle'};
  }
  throw fail();
 }};}
 const team=teamManager({root,groups,tasks,bridge,alive});
 async function dispatch(record,request){
  const response=result=>({jsonrpc:'2.0',id:request.id??null,result});
  if(request.method?.startsWith('notifications/'))return null;
  if(request.method==='initialize')return response({protocolVersion:'2025-06-18',capabilities:{tools:{}},serverInfo:{name:'agent-limits-plugin-coordinator',version:'1.0'},instructions:'You are the plugin coordinator, not CanvasTTY native orchestrator. Use task_list. In team-enabled windows team_plan allocates authorized task IDs within granted groups. Other tasks require explicit owner approval. Exhaustion waits for SAME group. Never rename or move tasks or answer approval prompts.'});
  if(request.method==='tools/list'){
    const session=(await tasks.get()).sessions.find(s=>s.sessionId===record.sessionId);
    return response({tools:definitions(!!session?.grant)});
  }if(request.method==='ping')return response({});
  if(request.method!=='tools/call')return {jsonrpc:'2.0',id:request.id??null,error:{code:-32601,message:'Method unavailable'}};
  try{
   const {name,arguments:args={}}=request.params||{};if(!tools.includes(name))throw fail();let result;
   if(name.startsWith('team_'))result=await team.call(record.sessionId,name,args);
   else if(name==='task_list'){if(Object.keys(args).length)throw fail();const state=await tasks.get();const session=state.sessions.find(s=>s.sessionId===record.sessionId);
     const ids=session?.grant?.ids||[];
     result={ownGroup:record.groupId,parallelism:session?.grant?.limit||0,project:session?.cwd,
       tasks:state.tasks.filter(t=>t.sessionId===record.sessionId).map(({taskId,groupId,revision,state,teamId})=>({taskId,groupId,revision,state,teamId})),
       groups:(await groups.get()).groups.filter(g=>ids.includes(g.id)||g.id===record.groupId)
         .map(g=>({id:g.id,name:g.name,delegated:ids.includes(g.id),allowNewTasks:g.allowNewTasks===true}))};}
   else if(name==='task_observe'||name==='task_result'){const task=await tasks.model(record.sessionId,'task.status',args,bridge(record.sessionId));if(!task.childId)throw fail();result=await bridge(record.sessionId).call(name==='task_observe'?'observe_agent':'get_agent_result',{sessionId:task.childId});}
   else result=await tasks.model(record.sessionId,name.replace('_','.'),args,bridge(record.sessionId));
   return response({content:[{type:'text',text:JSON.stringify(result)}],isError:false});
  }catch(error){
    const text=error.planValidation&&request.params?.name==='team_plan'?
      'Invalid plan: '+error.message.slice(0,240)+' Check task_list and team_status. Correct the plan without changing the owner goal or moving assigned work.':
      'Operation refused or unconfirmed. Inspect status before acting. Never reroute or retry creation blindly.';
    return response({content:[{type:'text',text}],isError:true});
  }
 }
 async function tick(){if(ticking)return;ticking=true;try{for(const session of (await tasks.get()).sessions){try{const home=await homeOf(session.sessionId),record=await readJSON(join(home,'launch.json'));if(record.pluginCoordinator===true){await alive(session.sessionId);await tasks.tick(session.sessionId,bridge(session.sessionId));
      if(session.plan?.state==='ACTIVE')void team.tick(session.sessionId).catch(()=>{});}}catch{}}}finally{ticking=false;}}
 async function start(){if(promise)return promise;promise=(async()=>{
  server=createServer(socket=>{sockets.add(socket);socket.on('error',()=>{});socket.on('close',()=>sockets.delete(socket));let pending=0,queue=Promise.resolve();
   createInterface({input:socket}).on('line',line=>{if(Buffer.byteLength(line)>73728||pending>=16){socket.destroy();return;}let message;try{message=JSON.parse(line);}catch{socket.destroy();return;}pending++;
    queue=queue.then(()=>check(message)).then(record=>dispatch(record,message.request)).then(response=>{if(!socket.destroyed)socket.write(JSON.stringify({seq:message.seq,response})+'\n');},()=>{if(!socket.destroyed)socket.write(JSON.stringify({seq:message.seq,response:{jsonrpc:'2.0',id:message.request?.id??null,error:{code:-32000,message:'Coordinator identity unavailable'}}})+'\n');}).finally(()=>{pending--;});
  });});await new Promise((ok,no)=>{server.once('error',no);server.listen(coordinatorEndpoint(root),ok)});timer=setInterval(()=>void tick().catch(()=>{}),5000);timer.unref();
 })();return promise;}
 function close(){clearInterval(timer);for(const socket of sockets)socket.destroy();server?.close();}
 async function snapshot(){
  const state=await tasks.get(),live=await sessions(),active=[];
  for(const session of state.sessions){const row=live.find(s=>s.id===session.sessionId&&s.exitCode==null&&liveStatuses.has(s.status));if(!row)continue;
   try{const record=await readJSON(join(await homeOf(session.sessionId),'launch.json'));if(record.pluginCoordinator===true)active.push({...session,label:row.title||'Оркестратор плагина'});}catch{}
  }return {...state,sessions:active};
 }
 return {start,close,tick,snapshot,endpoint:coordinatorEndpoint(root)};
}
