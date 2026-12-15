import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createCodexPool} from '../service/codex.mjs';
test('Craft removes local listing without touching sign-in',async t=>{
 const {spawnSync}=await import('node:child_process');const fs=await import('node:fs/promises');
 const dir=await mkdtemp(join(tmpdir(),'craft-card-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const root=join(dir,'CanvasTTY-CraftCodex');await mkdir(root);const file=join(root,'profiles.json');
 await writeFile(file,JSON.stringify({active:'a',next:3,profiles:[{id:'a',number:1},{id:'b',number:2}]}));
 const input=[{method:'canvastty.initialize',params:{apiVersion:2,serviceId:'craft-usage'}},{id:1,method:'profile.remove',params:{accountId:'a',confirmed:true}}].map(q=>JSON.stringify({...q,jsonrpc:'2.0'})).join('\n')+'\n';
 const result=spawnSync(process.execPath,['service/usage.mjs'],{input,encoding:'utf8',env:{...process.env,LOCALAPPDATA:dir}});
 assert.equal(JSON.parse(result.stdout).result?.ok,true);
 assert.deepEqual(JSON.parse(await fs.readFile(file)),{active:null,next:3,profiles:[{id:'b',number:2}]});
});
for(const count of [1,2]) test(`Codex: ${count} instances`, async t=>{
 const root=await mkdtemp(join(tmpdir(),'card-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const defaultHome=join(root,'home');await mkdir(defaultHome);let logouts=0;
 const pool=createCodexPool({root,defaultHome,logout:async()=>{logouts++},probe:async()=>({status:'SIGNED_OUT'})});
 const groups=Array.from({length:count},(_,i)=>({id:`${i}1111111-1111-4111-8111-111111111111`,name:`Team ${i}`,color:'mint',accountIds:['default'],active:'default'}));
 await writeFile(join(root,'groups.json'),JSON.stringify({selected:null,groups}));
 const remove=pool.dispatch('profile.remove',{accountId:'default',confirmed:true});
 if(count===2){await assert.rejects(remove);assert.equal(logouts,0);return;}
 await remove;assert.equal(logouts,1);
 const fresh=createCodexPool({root,defaultHome});assert.deepEqual((await fresh.get()).accounts,[]);
 assert.deepEqual((await fresh.dispatch('group.get')).groups[0].accountIds,[]);
});
