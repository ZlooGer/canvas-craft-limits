import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile, writeFile, lstat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';

const exec=promisify(execFile), uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const pluginId='local.agent-limits', kind='hermes-group';
const helper=fileURLToPath(new URL('../hermes-provider/launch_home.py',import.meta.url));
const bootstrap=fileURLToPath(new URL('../hermes-provider/bootstrap.py',import.meta.url));
const fail=()=>new Error('Не удалось подготовить Hermes только на аккаунтах этой группы.');
async function readJSON(file){const info=await lstat(file);if(!info.isFile()||info.isSymbolicLink()||info.size>65536)throw fail();return JSON.parse(await readFile(file,'utf8'));}

export function createHermesLaunch({root,authority,groups,host,executable}) {
  if(!isAbsolute(root)||!isAbsolute(authority)||!isAbsolute(executable))throw fail();
  const runs=join(root,'runs'), preparing=new Map(), launching=new Set();
  let pythonPromise;
  async function python(){
    if(!pythonPromise)pythonPromise=exec(executable,['--print-runtime-command'],{windowsHide:true,timeout:10000,maxBuffer:65536})
      .then(({stdout})=>{const command=JSON.parse(stdout);if(!Array.isArray(command)||!isAbsolute(command[0]))throw fail();return command[0];})
      .catch(error=>{pythonPromise=null;throw fail();});
    return pythonPromise;
  }
  async function group(id){
    if(typeof id!=='string'||!uuid.test(id))throw fail();
    const found=(await groups.get()).groups.find(g=>g.id===id);
    if(!found||!found.accountIds.length)throw fail();
    return structuredClone(found);
  }
  async function record(params){
    const ref=params.ref;
    if(ref?.version!==1||!uuid.test(ref.launchId)||!uuid.test(params.sessionId))throw fail();
    const home=join(runs,ref.launchId), info=await lstat(home);
    if(!info.isDirectory()||info.isSymbolicLink())throw fail();
    const data=await readJSON(join(home,'launch.json'));
    if(data.sessionId!==params.sessionId||data.groupId!==ref.groupId||resolve(data.home)!==resolve(home))throw fail();
    const config=await readJSON(join(home,'config.yaml'));
    if(config.model?.provider!==data.provider||config.auth?.adopt_external_logins!==false||config.nous?.guest!==false)throw fail();
    return data;
  }
  async function prepare(params){
    if(params.provider!=='hermes'||!uuid.test(params.sessionId)||!isAbsolute(params.cwd))throw fail();
    const chosen=await group(params.options?.groupId);
    const program=await python();
    const {stdout}=await exec(program,['-I','-B',helper,'--root',runs,'--authority',authority,'--group',JSON.stringify(chosen)],
      {windowsHide:true,timeout:10000,maxBuffer:65536});
    const ready=JSON.parse(stdout), launchId=basename(ready.home);
    if(!uuid.test(launchId)||relative(runs,ready.home)!==launchId||ready.groupId!==chosen.id)throw fail();
    const data={...ready,sessionId:params.sessionId,cwd:params.cwd,label:`Hermes · ${chosen.name}`};
    await writeFile(join(ready.home,'launch.json'),JSON.stringify(data),{flag:'wx',mode:0o600});
    return {ref:{version:1,launchId,groupId:chosen.id},label:data.label,cwd:data.cwd};
  }
  return {
    async launch(params){
      const chosen=await group(params?.groupId);
      if(launching.has(chosen.id))throw fail();
      launching.add(chosen.id);
      try {
        const cwd=params.cwd??homedir();
        if(typeof cwd!=='string'||!isAbsolute(cwd)||!(await lstat(cwd)).isDirectory())throw fail();
        const result=await host('sessions.create',{provider:'hermes',profile:'normal',cwd,title:`Hermes · ${chosen.name}`,
          environment:{pluginId,kind,options:{groupId:chosen.id}}});
        if(typeof result?.sessionId!=='string'||!uuid.test(result.sessionId))throw fail();
        return {created:true,sessionId:result.sessionId};
      } finally {launching.delete(chosen.id);}
    },
    async environment(step,params){
      if(params?.kind!==kind)throw fail();
      if(step==='prepare'){
        if(!preparing.has(params.sessionId))preparing.set(params.sessionId,prepare(params));
        try{return await preparing.get(params.sessionId);}
        catch(error){preparing.delete(params.sessionId);throw fail();}
      }
      if(step==='release'){preparing.delete(params.sessionId);return null;}
      const data=await record(params);
      if(step==='resume')return {ok:true};
      if(step==='describe')return {label:data.label,detail:'Только аккаунты закреплённой группы Hermes'};
      if(step==='wrap'){
        if(params.provider!=='hermes')throw fail();
        return {command:await python(),args:['-I','-B',bootstrap,'--home',data.home,'--launcher',executable],cwd:data.cwd,env:{}};
      }
      throw fail();
    },
  };
}
