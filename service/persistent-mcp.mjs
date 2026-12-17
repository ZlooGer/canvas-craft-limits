// Started by the AgentLimits stdio companion. The host chooses cwd, never tool arguments.
import {createInterface} from 'node:readline';
import {join} from 'node:path';
import {homedir} from 'node:os';
import {fleet} from './fleet.mjs';
import {tools,leaderArgs} from './persistent-tools.mjs';
import {codexExecutable,localEmail} from './codex.mjs';

const cwd=process.cwd(),cliSession=process.argv[2];
const install=join(process.env.LOCALAPPDATA,'hermes');
const controller=fleet({data:join(process.env.APPDATA,'canvastty/plugin-data/local.agent-limits'),cliSession,
  install,home:process.env.HERMES_HOME||install,executable:codexExecutable,desktopEmail:()=>localEmail(join(homedir(),'.codex'))});
const definitions=[{name:'persistent_open',description:'In an enabled project start a distributed goal with goal, or resume a saved conversation by id. Check persistent_status first. You are the coordinator. Prefer local execution for simple tasks. Use persistent_delegate for independent work and review and verify before finishing.',
  inputSchema:{type:'object',properties:{goal:{type:'string'},id:{type:'string'}},additionalProperties:false}},
  ...tools.map(({name,description,inputSchema})=>({name,description,inputSchema}))];
// Only waits run concurrently with later commands. Each result is correlated with
// the companion's local request number. Unnumbered requests support older clients.
const pending=new Map();
let serial=Promise.resolve();
function send(seq,value){console.log(JSON.stringify(seq==null?value:{seq,value}))}
function failure(e){return {isError:true,content:[{type:'text',text:e?.public||'Operation unavailable. Check project authorization and job status.'}]}}
async function invoke(req,signal){
  if(req.list)return definitions;
  if(!definitions.some(t=>t.name===req.name))throw Error();
  const args=leaderArgs(req.name,req.arguments);
  const result=await controller.desktop(cwd,req.name,args,signal);
  return {content:[{type:'text',text:JSON.stringify(result)}]};
}
for await(const line of createInterface({input:process.stdin})){
  let seq;
  try{
    const req=JSON.parse(line);
    seq=req.seq;
    if(line.length>131072)throw Error();
    if(Number.isSafeInteger(req.cancel)){pending.get(req.cancel)?.control.abort();continue}
    if(seq==null){send(null,await invoke(req));continue}
    if(!Number.isSafeInteger(seq)||pending.has(seq))throw Error();
    const control=new AbortController();
    const task=serial.then(()=>invoke(req,control.signal)).then(
      result=>send(seq,result),err=>send(seq,failure(err))
    ).finally(()=>pending.delete(seq));
    pending.set(seq,{control,task});
    if(!leaderArgs(req.name,req.arguments).wait)serial=task;
  }catch(e){send(seq,failure(e))}
}
for(const {control} of pending.values())control.abort();
await Promise.allSettled([...pending.values()].map(item=>item.task));
await controller.shutdown();
