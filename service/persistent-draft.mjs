// An interrupted worker owns a private copy. Keep only the declared, changed outputs.
// Neither its Codex home nor its conversation can be used as a continuation package.
import {join,resolve} from 'node:path';
import {realpath,mkdir,lstat} from 'node:fs/promises';
import {randomUUID,createHash} from 'node:crypto';
import {isUtf8} from 'node:buffer';
import {contents,put} from './team-work.mjs';

const digest=b=>createHash('sha256').update(b).digest('hex');
const ensure=(condition,message)=>{if(!condition)throw Object.assign(Error(message),{public:message})};
const message='Рабочая копия изменилась. Проверьте сохранённые файлы.';
async function safeDir(path){
  ensure((await lstat(path)).isDirectory()&&(await realpath(path)).toLowerCase()===resolve(path).toLowerCase(),message);
}
function location(root,id){
  ensure(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id),message);
  return join(root,'teams',id,'draft');
}
export async function readDraft(root,draft,file){
  const dir=location(root,draft.id);
  await safeDir(dir);
  const bytes=await contents(dir,file.path);
  ensure(bytes&&digest(bytes)===file.hash,message);
  return bytes;
}
export async function captureDraft(root,j){
  if(!j.originals?.length||!j.write.length)return j.checkpoint;
  const source=join(root,'teams',j.id,'copy');
  await safeDir(source);
  const files=[],buffers=[];
  let bytes=0,transferable=true;
  for(const path of j.write){
    const original=j.originals.find(o=>o.path===path);
    ensure(original,message);
    const data=await contents(source,path);
    if(data===null){
      ensure(original.expected===null&&!j.checkpoint?.files.some(f=>f.path===path),message);
      continue;
    }
    const hash=digest(data);
    if(hash===original.expected)continue;
    bytes+=data.length;
    ensure(bytes<=16*1024*1024,'Слишком большой объём незавершённых изменений.');
    if(!isUtf8(data)||data.includes(0)||/(?:-----BEGIN [\w ]*PRIVATE KEY-----|\bBearer\s+\S{8,}|\bsk-[\w-]{12,}|\beyJ[\w-]+\.[\w.-]+)/i.test(data.toString('utf8')))transferable=false;
    files.push({path,hash,size:data.length});
    buffers.push(data);
  }
  if(!files.length)return null;
  const previous=j.checkpoint;
  const advanced=files.some(f=>f.size>0&&previous?.files.find(b=>b.path===f.path)?.hash!==f.hash);
  if(!advanced&&previous&&JSON.stringify(files)===JSON.stringify(previous.files))return previous;
  const id=randomUUID(),dir=location(root,id);
  await mkdir(dir,{recursive:true});
  await safeDir(dir);
  for(const [i,file] of files.entries())await put(dir,file.path,buffers[i]);
  const inspected=files.filter(f=>previous?.inspected?.includes(f.path)&&
    previous.files.some(old=>old.path===f.path&&old.hash===f.hash)).map(f=>f.path);
  return {id,files,inspected,transferable:transferable&&advanced,at:Date.now(),author:j.worker};
}
