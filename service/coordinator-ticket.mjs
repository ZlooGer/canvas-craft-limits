// Owner-created one-use launch intents. This is not a same-user OS sandbox.
import {readFile,writeFile,mkdir,lstat,rename} from 'node:fs/promises';
import {join,resolve} from 'node:path';import {randomUUID,randomBytes,createHash} from 'node:crypto';
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const fail=()=>new Error('Plugin coordinator launch refused');
export const coordinatorEndpoint=root=>'\\\\.\\pipe\\agent-limits-coordinator-'+createHash('sha256').update(resolve(root)).digest('hex').slice(0,40);
export async function makeTicket(root,{groupId,cwd,task=null,grant=null}){
 if(!uuid.test(groupId)||typeof cwd!=='string')throw fail();
 const id='coord-'+randomUUID(),dir=join(root,'coordinator-tickets');await mkdir(dir,{recursive:true});
 const value={version:1,id,groupId,cwd,grant:task?null:grant,kind:task?'worker':'coordinator',createdAt:Date.now(),token:randomBytes(32).toString('hex'),...(task?{taskId:task.taskId,revision:task.revision,parentSessionId:task.sessionId}:{})};
 await writeFile(join(dir,id+'.json'),JSON.stringify(value),{flag:'wx',mode:0o600});return id;
}
export async function claimTicket(root,id,sessionId){
 if(typeof id!=='string'||!/^coord-[a-f0-9-]{36}$/.test(id)||!uuid.test(id.slice(6))||!uuid.test(sessionId))throw fail();
 const file=join(root,'coordinator-tickets',id+'.json'),info=await lstat(file);if(!info.isFile()||info.isSymbolicLink()||info.size>16384)throw fail();
 const value=JSON.parse(await readFile(file,'utf8'));if(value.version!==1||value.id!==id||!['coordinator','worker'].includes(value.kind)||!uuid.test(value.groupId)||!/^\w{64}$/.test(value.token)||Date.now()-value.createdAt>60000||Date.now()<value.createdAt)throw fail();
 // The destination is unique to this claim; rename of an absent source rejects replay.
 await rename(file,file+'.used-'+sessionId);return value;
}
