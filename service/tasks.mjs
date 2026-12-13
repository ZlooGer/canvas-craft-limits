// Typed managed dispatch; not an adversarial same-user OS or semantic-text sandbox.
import {checkGrant} from './team-work.mjs';
import {readFile,writeFile,mkdir,rename,lstat,unlink,rmdir} from 'node:fs/promises';
import {dirname,isAbsolute,join,resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const idOK=x=>typeof x==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/.test(x);
const fail=()=>new Error('Task binding refused; ask the owner, never borrow another battery.');
export function createTasks({file,groups,now=Date.now}) {
 if(!isAbsolute(file))throw fail();
 async function get(){
  let info;try{info=await lstat(file);}catch(e){if(e.code==='ENOENT')return {version:1,sessions:[],tasks:[]};throw e;}
  if(!info.isFile()||info.isSymbolicLink()||info.size>262144)throw fail();
  const state=JSON.parse(await readFile(file,'utf8'));
  if(state.version!==1||!Array.isArray(state.sessions)||!Array.isArray(state.tasks)||state.sessions.length>64||state.tasks.length>128)throw fail();
  return state;
 }
 // Serialize local writers. A second service process still takes the filesystem lock.
 let pending=Promise.resolve();
 function transaction(fn){
   const work=pending.then(()=>locked(fn));
   pending=work.catch(()=>{});
   return work;
 }
 async function locked(fn){
  await mkdir(dirname(file),{recursive:true});const lock=file+'.lock';
  // Refuse ambiguous/stale ownership; never guess that another writer is dead.
  for(let n=0;;n++){try{await mkdir(lock);break;}catch(e){if(e.code!=='EEXIST'||n===300)throw fail();await new Promise(r=>setTimeout(r,10));}}
  try{
   const state=await get(),result=await fn(state),bytes=JSON.stringify(state);
   if(state.tasks.length>128||state.sessions.length>64||Buffer.byteLength(bytes)>262144)throw fail();
   const temp=file+'.'+randomUUID()+'.tmp';await writeFile(temp,bytes,{flag:'wx',mode:0o600});await rename(temp,file);
   if(await readFile(file,'utf8')!==bytes)throw fail();return structuredClone(result);
  }finally{await rmdir(lock);}
 }
 async function eligible(groupId){
  const state=await groups.get(),group=state.groups.find(g=>g.id===groupId);
  if(!group||group.allowNewTasks!==true||!group.accountIds.length||new Set(group.accountIds).size!==group.accountIds.length||
   group.accountIds.some(id=>state.groups.filter(g=>g.accountIds.includes(id)).length!==1))throw fail();
  return group;
 }
 async function register({sessionId,groupId,cwd,grant}){
  if(!uuid.test(sessionId)||!uuid.test(groupId))throw fail();
  return transaction(state=>{
   const previous=state.sessions.find(s=>s.sessionId===sessionId);
   if(previous){if(previous.groupId!==groupId)throw fail();return previous;}
   const session={sessionId,groupId,...grant?{grant}:{},...cwd?{cwd}:{}};state.sessions.push(session);return session;
  });
 }
 // Called ONLY by the service's host/renderer RPC branch, never from MCP/model args.
 async function owner(method,p){
  return transaction(async state=>{
   if(method!=='task.approve'||!idOK(p.taskId)||!uuid.test(p.sessionId)||!uuid.test(p.groupId)||
      typeof p.prompt!=='string'||!p.prompt.trim()||p.prompt.length>8192||!isAbsolute(p.cwd))throw fail();
   const ownerSession=state.sessions.find(s=>s.sessionId===p.sessionId);
   if(!ownerSession)throw fail();
   if(ownerSession.groupId!==p.groupId) {
     if(!ownerSession.grant || resolve(ownerSession.cwd)!==resolve(p.cwd))throw fail();
     await checkGrant(groups,ownerSession,p.groupId);
   }
   await eligible(p.groupId);
   const previous=state.tasks.find(t=>t.taskId===p.taskId);
   if(previous&&(previous.teamId||previous.sessionId!==p.sessionId||p.expectedRevision!==previous.revision||!['READY','CANCELED'].includes(previous.state)))throw fail();
   const history=previous?[...(previous.history||[]),{revision:previous.revision,groupId:previous.groupId,sessionId:previous.sessionId,state:previous.state}]:[];
   if(history.length>32)throw fail();
   const task={taskId:p.taskId,sessionId:p.sessionId,groupId:p.groupId,prompt:p.prompt,cwd:p.cwd,revision:(previous?.revision||0)+1,state:'READY',childId:null,history};
   if(previous)state.tasks[state.tasks.indexOf(previous)]=task;else state.tasks.push(task);
   return task;
  });
 }
 async function model(sessionId,method,p,bridge,teamId=null){
  if(!['task.dispatch','task.status','task.cancel'].includes(method)||!p||Object.keys(p).some(k=>!['taskId','revision'].includes(k))||!idOK(p.taskId)||!Number.isSafeInteger(p.revision))throw fail();
  let task,execute=false;
  await transaction(async state=>{
   task=state.tasks.find(t=>t.taskId===p.taskId&&t.sessionId===sessionId&&t.revision===p.revision);
   if(!task)throw fail();
   if(method==='task.status')return;
   if(method==='task.dispatch'){
    if(task.state!=='READY')return;
    const source=state.sessions.find(s=>s.sessionId===sessionId);
    if(task.teamId && (teamId!==task.teamId || source?.plan?.id!==teamId || source.plan.state!=='ACTIVE'))throw fail();
    if(source?.groupId!==task.groupId)await checkGrant(groups,source,task.groupId);
    await eligible(task.groupId);task.state='DISPATCHING';execute=true;
   }else{
    if(task.teamId&&teamId!==task.teamId)throw fail();
    if(task.state==='CANCELED')return;
    if(['DISPATCHING','RESUMING','UNCERTAIN','CANCELING'].includes(task.state))throw fail();
    task.state='CANCELING';execute=true;
   }
  });
  if(method==='task.status'||!execute)return task;
  if(method==='task.dispatch'&&task.state!=='DISPATCHING')return task;
  if(method==='task.cancel'&&task.state!=='CANCELING')return task;
  try{
   const result=method==='task.dispatch'?await bridge.call('spawn_agent',{provider:'hermes',profile:'normal',cwd:task.cwd,prompt:task.prompt,
    launchOptions:{'local.agent-limits':{groupId:task.groupId,taskId:task.taskId,revision:String(task.revision)}}}):task.childId?await bridge.call('cancel_agent',{sessionId:task.childId}):{};
   if(method==='task.dispatch'&&!uuid.test(result?.sessionId))throw fail();
   return await transaction(state=>{const current=state.tasks.find(t=>t.taskId===task.taskId);if(current.revision!==task.revision||current.state!==task.state)throw fail();
    if(method==='task.dispatch'){current.childId=result.sessionId;current.state='RUNNING';}else current.state='CANCELED';return current;});
  }catch(e){
   await transaction(state=>{const current=state.tasks.find(t=>t.taskId===task.taskId);if(current?.revision===task.revision&&current.state===task.state)current.state='UNCERTAIN';});
   throw fail();
  }
 }
 async function authorizeLaunch(context,prepare){
  if(context.provider!=='hermes'||context.profile!=='normal'||context.role!=='subagent'||!uuid.test(context.sessionId)||!uuid.test(context.parentSessionId))throw fail();
  return transaction(async state=>{
   const p=context.options;
   if(!p||Object.keys(p).some(k=>!['groupId','taskId','revision'].includes(k)))throw fail();
   const task=state.tasks.find(t=>t.taskId===p.taskId&&t.sessionId===context.parentSessionId&&String(t.revision)===p.revision&&t.groupId===p.groupId);
   if(!task||task.state!=='DISPATCHING'||task.preparedSessionId)throw fail();
   const source=state.sessions.find(s=>s.sessionId===task.sessionId);
   if(task.teamId && (source?.plan?.id!==task.teamId||source.plan.state!=='ACTIVE'))throw fail();
   if(source?.groupId!==task.groupId)await checkGrant(groups,source,task.groupId);
   const result=await prepare(structuredClone(task));
   if(!result||!isAbsolute(result.home))throw fail();
   task.preparedSessionId=context.sessionId;task.home=result.home;
   return result;
  });
 }
 async function tick(sessionId,bridge){
  const snapshot=await get();
  for(const copy of snapshot.tasks.filter(t=>t.sessionId===sessionId&&['RUNNING','WAIT'].includes(t.state)&&t.home)){
   let event;
   try{const p=join(copy.home,'quota.json'),info=await lstat(p);if(!info.isFile()||info.isSymbolicLink()||info.size>4096)throw fail();event=JSON.parse(await readFile(p,'utf8'));}
   catch(e){if(e.code!=='ENOENT')throw e;}
   let resume;
   await transaction(state=>{
    const task=state.tasks.find(t=>t.taskId===copy.taskId);
    if(task.revision!==copy.revision||!['RUNNING','WAIT'].includes(task.state))return;
    if(event&&event.eventId!==task.quotaEvent){
     if(event.version!==1||!idOK(event.eventId)||event.taskId!==task.taskId||event.groupId!==task.groupId||event.revision!==task.revision||
        (event.resetAt!==null&&(!Number.isSafeInteger(event.resetAt)||event.resetAt<0)))throw fail();
     task.state='WAIT';task.resetAt=event.resetAt;task.quotaEvent=event.eventId;
    }
    if(task.state==='WAIT'&&task.resetAt!==null&&now()>=task.resetAt){task.state='RESUMING';resume=structuredClone(task);}
   });
   if(!resume)continue;
   try{
    await bridge.call('send_to_agent',{sessionId:resume.childId,prompt:`Continue the SAME approved task ${resume.taskId}, revision ${resume.revision}, on your SAME group ${resume.groupId}. Resume from your checkpoint; do not restart completed work or move batteries.`,submit:true});
    await transaction(state=>{const task=state.tasks.find(t=>t.taskId===resume.taskId);if(task.state==='RESUMING'&&task.revision===resume.revision)task.state='RUNNING';});
   }catch(e){await transaction(state=>{const task=state.tasks.find(t=>t.taskId===resume.taskId);if(task.state==='RESUMING')task.state='UNCERTAIN';});}
  }
 }
 return {file,get,register,owner,model,authorizeLaunch,tick,teamTransaction:transaction};
}
