import {execFile,spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {lstatSync} from 'node:fs';
import {isAbsolute,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';

const exec=promisify(execFile);
const helper=fileURLToPath(new URL('../hermes-provider/proxy_rules.py',import.meta.url));
const resolvePython=[
  'import sys','from pathlib import Path','sys.path.insert(0,sys.argv[1])',
  'from pm.environments import selected_venv,venv_python',
  'print(venv_python(selected_venv(Path(sys.argv[1]))))'
].join(';');

export function createProxyService({dataDir,install,home,known}) {
  if(![dataDir,install,home].every(isAbsolute))throw Error('Missing local paths');
  const project=join(install,'hermes-agent');
  const env={...process.env,HERMES_HOME:install,HERMES_DISABLE_LAZY_INSTALLS:'1',PYTHONUTF8:'1'};
  delete env.ELECTRON_RUN_AS_NODE;
  const options={env,timeout:10000,windowsHide:true,maxBuffer:131072};
  let runtime;
  async function python(){
    const command=await exec(join(install,'bin','hermes.exe'),['--print-runtime-command'],options);
    const base=JSON.parse(command.stdout)[0];
    if(!isAbsolute(base))throw Error('Runtime unavailable');
    const result=await exec(base,['-I','-B','-c',resolvePython,project],options);
    const file=result.stdout.trim();
    if(!isAbsolute(file))throw Error('Runtime unavailable');
    return file;
  }
  function active(){
    try {
      return ['hermes-proxies.required','hermes-proxies.bin'].some(name=>
        !!lstatSync(join(dataDir,name),{throwIfNoEntry:false}));
    } catch {return true;}
  }
  async function run(method,params){
    runtime??=python().catch(error=>{runtime=null;throw error;});
    const program=await runtime;
    const args=['-I','-B',helper,dataDir,join(home,'auth.json'),project];
    // The secret travels only over the local stdin pipe, never in argv or logs.
    return new Promise((resolve,reject)=>{
      const child=execFile(program,args,{...options,timeout:method==='usage'?55000:16000},(error,stdout)=>{
        try{
          if(error)throw error;
          resolve(JSON.parse(stdout));
        }catch{reject(Error('Proxy operation unavailable'));}
      });
      child.stdin.on('error',()=>{});
      child.stdin.end(JSON.stringify({method,params}));
    });
  }
  return {
    active,
    runtime(){ return runtime??=python().catch(error=>{runtime=null;throw error}); },
    async emailFor(hash){
      const result=await run('codex.email',{hash});
      if(typeof result?.email!=='string')throw Error('Profile identity unavailable');
      return result.email;
    },
    async route(email){
      const value=await run('codex.route',{email});
      if(value?.configured===false)return null;
      if(value?.configured!==true||!/^[a-f0-9]{6,64}$/i.test(value.accountId)||!/^[a-f0-9-]{36}$/i.test(value.revision))
        throw Error('Route identity unavailable');
      const worker=fileURLToPath(new URL('../hermes-provider/codex_window.py',import.meta.url));
      return {tag:value.revision.slice(0,8),revision:value.revision,command:await runtime,
        bridge:{root:dataDir,id:value.accountId,revision:value.revision},
        args:['-I','-B',worker,dataDir,value.accountId,value.revision]};
    },
    testLogin(route){return run('proxy.test',{accountId:'000000',route});},
    async login(request,onState){
      runtime??=python().catch(error=>{runtime=null;throw error;});
      const worker=fileURLToPath(new URL('../hermes-provider/login_window.py',import.meta.url));
      const child=spawn(await runtime,['-I','-B',worker,dataDir,home,project],{
        env:{...env,HERMES_HOME:home},windowsHide:true,stdio:['pipe','pipe','ignore']
      });
      const lines=createInterface({input:child.stdout});
      let reason='failed';
      lines.on('line',line=>{
        if(line==='OPENED')onState('opened');
        if(['chrome','unreachable','invalid','store'].includes(line))reason=line;
      });
      child.stdin.on('error',()=>{});
      child.stdin.end(JSON.stringify(request));
      return new Promise(resolve=>{
        child.once('error',()=>resolve('failed'));
        child.once('close',code=>resolve(code===0?'complete':reason));
      });
    },
    async redeem(params){
      if(!known(params.accountId)||params.confirmed!==true)throw Error('Missing confirmation');
      return run('redeem',params);
    },
    members(){return run('fleet.members',{});},
    async usage(){
      const rows=await run('usage',{});
      if(!Array.isArray(rows))throw Error('Managed usage unavailable');
      return rows;
    },
    async call(method,params){
      if(!['proxy.get','proxy.set','proxy.test','proxy.remove'].includes(method)||
         typeof params?.accountId!=='string'||!/^[a-f0-9]{6,64}$/i.test(params.accountId)||
         !known(params.accountId))throw Error('Unknown account');
      if(method==='proxy.get'&&!active())return {configured:false,revision:null};
      return run(method,params);
    }
  };
}

