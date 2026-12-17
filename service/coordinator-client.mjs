// MCP stdio client for this one owner-created plugin coordinator launch.
import {readFile,lstat} from 'node:fs/promises';import {createConnection} from 'node:net';import {createInterface} from 'node:readline';import {join,resolve} from 'node:path';
const index=process.argv.indexOf('--home');if(index<0)throw new Error('Coordinator home required');const home=resolve(process.argv[index+1]);
const file=join(home,'launch.json'),info=await lstat(file);if(!info.isFile()||info.isSymbolicLink()||info.size>16384)throw new Error('Coordinator launch unavailable');
const record=JSON.parse(await readFile(file,'utf8'));if(record.pluginCoordinator!==true||record.home!==home||typeof record.coordinatorToken!=='string')throw new Error('Coordinator identity unavailable');
const input=createInterface({input:process.stdin});const pending=new Map();let seq=0,stopped=false;
const socket=createConnection(record.coordinatorEndpoint);const lines=createInterface({input:socket});
function close(){if(stopped)return;stopped=true;socket.destroy();input.close();process.stdin.pause();for(const timer of pending.values())clearTimeout(timer);pending.clear();}
socket.on('error',()=>{process.exitCode=1;close();});socket.on('close',close);process.on('SIGTERM',close);
lines.on('line',line=>{if(Buffer.byteLength(line)>262144){close();return;}let message;try{message=JSON.parse(line);}catch{close();return;}const timer=pending.get(message.seq);if(!timer)return;clearTimeout(timer);pending.delete(message.seq);if(message.response)process.stdout.write(JSON.stringify(message.response)+'\n');});
input.on('line',line=>{let request;try{request=JSON.parse(line);}catch{close();return;}if(Buffer.byteLength(line)>65536){
 if(request.id!==undefined)process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:request.id,error:{code:-32602,message:'Request exceeds 64 KiB. Reduce the plan.'}})+'\n');
 return;
}const id=++seq;const timer=setTimeout(()=>{if(request.id!==undefined)process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:request.id,error:{code:-32000,message:'Coordinator service unavailable; no automatic retry'}})+'\n');pending.delete(id);},65000);pending.set(id,timer);socket.write(JSON.stringify({seq:id,home,token:record.coordinatorToken,request})+'\n');});input.on('close',close);
