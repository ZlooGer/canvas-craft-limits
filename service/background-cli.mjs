import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {stat} from 'node:fs/promises';

export async function claudePath(){
  const file=join(homedir(),'.local','bin','claude.exe');
  if(!(await stat(file).catch(()=>null))?.isFile()) throw Error('CLAUDE');
  return file;
}

export function command(exe,provider,write,model){
  const choice=model?['--model',model]:[];
  if(provider==='codex') return [exe,'exec',...choice,'--ephemeral','--json','--sandbox',write?'workspace-write':'read-only','-'];
  return [exe,'-p',...choice,'--verbose','--output-format','stream-json','--include-partial-messages',
    '--no-session-persistence','--permission-mode','dontAsk','--tools',write?'Read,Glob,Grep,Edit,Write':'Read,Glob,Grep',
    '--strict-mcp-config','--mcp-config','{"mcpServers":{}}'];
}

export function streamParser(provider,emit){
  let final='',passed=false,failed=false,partial=false;
  function line(raw){
    let event;
    try{event=JSON.parse(raw)}catch{return}
    if(!event?.type)return;
    const {type,item}=event;
    if(type==='error'||type==='turn.failed'||(item?.type==='error'&&!/^Model metadata for .* not found/.test(item.message))) failed=true;
    if(provider==='codex'){
      if(type==='item.completed'&&item?.type==='agent_message'&&typeof item.text==='string'){
        final=item.text;emit('answer',final+'\n');
      }
      if(type==='item.started'&&['command_execution','file_change','mcp_tool_call'].includes(item?.type))
        emit('status',item.type==='file_change'?'Изменяет файлы':'Выполняет действие');
      if(type==='turn.completed')passed=true;
    }else{
      const delta=event.event?.delta;
      if(type==='stream_event'&&delta?.type==='text_delta'&&typeof delta.text==='string'){
        partial=true;emit('answer',delta.text);
      }
      if(type==='assistant'&&Array.isArray(event.message?.content)){
        for(const block of event.message.content){
          if(!partial&&block.type==='text'&&typeof block.text==='string')emit('answer',block.text+'\n');
          if(block.type==='tool_use')emit('status','Выполняет действие');
        }
        partial=false;
      }
      if(type==='result'){
        passed=event.subtype==='success'&&!event.is_error;
        final=typeof event.result==='string'?event.result:'';
      }
    }
  }
  return {line,finish(){
    if(!passed||failed||!final.trim())throw Error('INCOMPLETE');
    return final;
  }};
}

export function runCLI({python,cmd,home,route,cwd,prompt,provider,signal,emit}){
  if(signal.aborted)throw Error('STOP');
  const env={};
  for(const [key,value] of Object.entries(process.env)){
    if(/^(PATH|PATHEXT|SYSTEMROOT|WINDIR|COMSPEC|TEMP|TMP|LOCALAPPDATA|APPDATA|USERPROFILE|HOMEDRIVE|HOMEPATH|PROGRAMFILES(?:\(X86\))?|PROGRAMDATA|USERNAME|SYSTEMDRIVE|PROCESSOR_ARCHITECTURE)$/i.test(key))env[key]=value;
  }
  if(provider==='codex')env.CODEX_HOME=home;
  const helper=fileURLToPath(new URL('../hermes-provider/background.py',import.meta.url));
  return new Promise((resolve,reject)=>{
    const child=spawn(python,['-I','-B',helper],{env,cwd,windowsHide:true,stdio:['pipe','pipe','ignore']});
    const parser=streamParser(provider,emit);
    let buffer='',error,force;
    const stop=reason=>{
      if(error)return;
      error=reason;
      child.stdin.end();
      force=setTimeout(()=>child.kill(),5000);
    };
    const abort=()=>stop('STOP');
    const timer=setTimeout(()=>stop('TIMEOUT'),30*60*1000);
    signal.addEventListener('abort',abort,{once:true});
    child.stdin.on('error',()=>stop('PROCESS'));
    child.on('error',()=>stop('PROCESS'));
    child.stdout.setEncoding('utf8');
    child.stdout.on('data',data=>{
      if(error)return;
      buffer+=data;
      if(buffer.length>4194304)return stop('OUTPUT');
      const rows=buffer.split('\n');buffer=rows.pop();
      try{for(const row of rows)parser.line(row)}catch{stop('OUTPUT')}
    });
    child.once('close',code=>{
      clearTimeout(timer);clearTimeout(force);signal.removeEventListener('abort',abort);
      try{
        if(error||code!==0)throw Error(error||(code===78?'PROXY':code===91?'CHILD':'PROCESS'));
        if(buffer)parser.line(buffer);
        resolve(parser.finish());
      }catch(e){reject(e)}
    });
    child.stdin.write(JSON.stringify({cmd,prompt,route})+'\n');
  });
}
