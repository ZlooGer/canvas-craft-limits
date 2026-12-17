import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';
import {mkdir,lstat,realpath} from 'node:fs/promises';
import {resolve} from 'node:path';

export function driver({data,routes,install,authority,executable}) {
  return async function run({member,home,cwd,thread,prompt,rules,tools,write,signal,event,call,control}){
    const helper=fileURLToPath(new URL('../hermes-provider/persistent_host.py',import.meta.url));
    const env={};
    for(const [k,v] of Object.entries(process.env))
      if(/^(PATH|PATHEXT|SYSTEMROOT|WINDIR|COMSPEC|TEMP|TMP|LOCALAPPDATA|APPDATA|USERPROFILE|HOMEDRIVE|HOMEPATH|PROGRAMFILES(?:\(X86\))?|PROGRAMDATA|USERNAME|SYSTEMDRIVE|PROCESSOR_ARCHITECTURE)$/i.test(k))env[k]=v;
    await mkdir(home,{recursive:true});
    for(const path of [home,cwd])if((await lstat(path)).isSymbolicLink()||(await realpath(path)).toLowerCase()!==resolve(path).toLowerCase())throw Error('HOME');
    const {id:account,mode,revision,principal,group,model}=member;
    const payload={account,mode,revision,principal,group,model,data,install,authority,home,cwd,thread,prompt,rules,tools,write,
      exe:mode==='codex'?await executable():undefined};
    const python=await routes.runtime();
    const body=JSON.stringify(payload)+'\n';
    if(Buffer.byteLength(body)>950000)throw Error('SIZE');
    signal.throwIfAborted();
    return new Promise((ok,no)=>{
      const child=spawn(python,['-I','-B',helper],{cwd,env,windowsHide:true,stdio:['pipe','pipe','ignore']});
      let answer,error,force;
      const send=data=>{if(!child.stdin.destroyed&&!child.stdin.writableEnded)child.stdin.write(JSON.stringify(data)+'\n')};
      const fail=reason=>{
        if(error)return;
        error=reason;
        child.stdin.end();
        force=setTimeout(()=>child.kill(),3500);
      };
      const abort=()=>fail('INTERRUPTED');
      signal.addEventListener('abort',abort,{once:true});
      const timer=setTimeout(()=>fail('TIMEOUT'),(tools?10800:3600)*1000);
      child.on('error',()=>fail('PROCESS'));
      child.stdin.on('error',()=>{if(!answer)fail('PROCESS')});
      child.stdin.write(body);
      control?.(send);
      createInterface({input:child.stdout}).on('line',line=>{
        try{
          if(line.length>2000000)throw Error();
          const msg=JSON.parse(line);
          if(msg.error){error=msg.error;return}
          if(msg.call){
            void Promise.resolve().then(()=>call(msg.name,msg.args)).then(
              result=>send({reply:msg.call,ok:true,text:JSON.stringify(result)}),
              err=>send({reply:msg.call,ok:false,text:err.public||'Operation refused. Inspect status.'}));
          }else if('final' in msg||'wait' in msg)answer=msg;
          else event(msg);
        }catch{fail('OUTPUT')}
      });
      child.once('close',code=>{
        clearTimeout(timer);clearTimeout(force);signal.removeEventListener('abort',abort);
        if(error||code!==0||!answer)no(Error(error||'PROCESS_'+code));
        else ok(answer);
      });
    });
  };
}
