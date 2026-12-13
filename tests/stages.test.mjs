import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, writeFile, readFile, rm} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {randomUUID, createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {createRelay} from '../service/relay.mjs';
import {createCodexPool} from '../service/codex.mjs';

async function temp(t){
  const folder=await mkdtemp(resolve('.artifacts/chain-'));
  t.after(()=>rm(folder,{recursive:true,force:true}));
  return folder;
}
test('Codex usage and managed terminal share a revision. Changed identities and routes refuse launch',async t=>{
  const folder=await temp(t);
  let revision=randomUUID(), email='one@fixture.invalid', failed=false, probes=0;
  const routes={active:()=>true,route:async address=>{
    if(failed||email!==address)throw Error();
    return {revision,tag:revision.slice(0,8),command:process.execPath,args:['wrapper',revision]};
  }};
  const pool=createCodexPool({root:join(folder,'profiles'),defaultHome:folder,routes,identify:async()=>email,
    probe:async (id,home,opts)=>{
      assert.equal(opts.route.revision,revision);
      probes++;
      return {status:'READY',email,fiveHour:7,weekly:16};
    }});
  const result=await pool.refresh();
  assert.equal(result.accounts[0].routeTag,revision.slice(0,8));
  assert.ok((await pool.prepare({provider:'codex',chosen:true})).refuse);
  const params={sessionId:randomUUID(),provider:'codex',cwd:folder,kind:'codex-account',
    env:{CODEX_HOME:folder},command:join(folder,'codex.exe'),args:['resume']};
  const call=method=>pool.dispatch('canvastty.environment.'+method,params);
  params.ref=(await call('prepare')).ref;
  assert.deepEqual((await call('wrap')).args,['wrapper',revision,params.command,'resume']);
  email='other@fixture.invalid';
  assert.ok((await call('wrap')).refuse);
  email='one@fixture.invalid';
  revision=randomUUID();
  assert.ok((await call('wrap')).refuse);
  failed=true;
  assert.equal((await pool.refresh()).accounts[0].errorCode,'ROUTE_UNCONFIRMED');
  assert.equal(probes,1);
});

test('keyring profile requests an email once and checks it against Codex before use',async t=>{
  const folder=await temp(t);
  const email='one@fixture.invalid', revision=randomUUID();
  let actual=email, requests=0;
  const routes={active:()=>true,emailFor:async digest=>{
    assert.equal(digest,hash(email));return email;
  }, route:async address=>address===email?{revision,tag:revision.slice(0,8)}:null};
  const pool=createCodexPool({root:join(folder,'profiles'),defaultHome:folder,routes,
    probe:async (id,home,opts)=>{
      requests++;
      assert.equal(opts.route.revision,revision);
      return {status:'READY',email:actual,fiveHour:7,weekly:16};
    }});
  assert.equal((await pool.refresh()).accounts[0].errorCode,'ROUTE_UNCONFIRMED');
  assert.equal(requests,0);
  await assert.rejects(pool.dispatch('profile.route',{accountId:'default',email:'unknown@example.invalid'}));
  await pool.dispatch('profile.route',{accountId:'default',email});
  assert.equal((await pool.refresh()).accounts[0].status,'READY');
  actual='changed@example.invalid';
  assert.equal((await pool.refresh()).accounts[0].errorCode,'ROUTE_UNCONFIRMED');
});

const hash=b=>createHash('sha256').update(b).digest('hex');
async function fixture(t){
  const folder=await temp(t),cwd=join(folder,'work');
  const git=(...args)=>execFileSync('git',args,{cwd:folder,windowsHide:true,encoding:'utf8'}).trim();
  git('init','-q',cwd);
  git('-C',cwd,'-c','user.name=Test','-c','user.email=test@example.invalid','commit','-qm','base','--allow-empty');
  const gitHead=git('-C',cwd,'rev-parse','HEAD');
  const groupId=randomUUID(), sessions=[], launches=[], sent=[];
  const accounts=[1,2,3,4].map(number=>({number,id:randomUUID(),routeTag:'p'+number,fiveHour:96,weekly:0,status:'READY'}));
  const accountIds=accounts.slice(0,3).map(a=>a.id);
  let now=0;
  const host=async(method,p)=>{
    if(method==='sessions.list')return {sessions};
    if(method==='sessions.reserveProject')return {reserved:true};
    if(method==='sessions.releaseProject')return {released:true};
    if(method==='sessions.create'){
      assert.ok(sessions.every(s=>s.exitCode===0));
      launches.push(p.launchOptions['local.agent-limits'].accountId);
      const id=randomUUID();
      sessions.push({id,cwd,owned:true,provider:'codex',exitCode:null});
      return {sessionId:id};
    }
    if(method==='sessions.send'){sent.push(p.text);return {sent:true};}
    if(method==='sessions.pause'){sessions.find(s=>s.id===p.sessionId).exitCode=0;return {stopped:true};}
    throw Error(method);
  };
  const relay=createRelay({root:join(folder,'state'),host,now:()=>now,
    inventory:async()=>({accounts,freshForMs:2000}),groups:async()=>({groups:[{id:groupId,accountIds}]})});
  const stages=accountIds.map((accountId,i)=>({accountId,goal:'step '+i}));
  let task=await relay.start({cwd,title:'demo',task:'test',requirements:'local',stages,groupId});
  const file=(kind,nonce=task.nonce)=>join(cwd,'.agent-limits',task.id,kind+'-'+nonce+'.json');
  const tick=async()=>{await relay.tick();[task]=await relay.get();return task;};
  async function ack(wrong=false){
    assert.equal(task.phase,'reading');
    const previousSha256=task.previous?hash(await readFile(file('checkpoint',task.previous.nonce))):null;
    await writeFile(file('ack'),JSON.stringify({briefSha256:wrong?'bad':hash(await readFile(file('brief'))),previousSha256}));
    return tick();
  }
  async function checkpoint(outcome='done',steps=5){
    assert.equal(task.phase,'running');
    await writeFile(file('checkpoint'),JSON.stringify({taskId:task.id,sessionId:task.sessionId,nonce:task.nonce,gitHead,
      alignment:'matches goal',steps,outcome,summary:'done',unfinished:'none',next:'check',files:[],checks:[]}));
    return tick();
  }
  return {ack,checkpoint,tick,launches,sent,accountIds,accounts,cwd,expire:()=>now+=120001};
}
test('three stages, repeated five-step review on same profile, verified stop and ordered delivery',async t=>{
  const f=await fixture(t);
  await f.tick();
  assert.equal(f.sent.length,1);
  await f.ack();
  await f.checkpoint('continue');
  assert.equal(f.launches.length,1);
  let task;
  for(let i=0;i<3;i++){
    assert.equal((await f.ack()).number,i+1);
    task=await f.checkpoint();
  }
  assert.equal(task.phase,'completed');
  assert.deepEqual(f.launches,f.accountIds);
  assert.deepEqual(task.history.filter(e=>e.code==='STAGE_RUNNING').map(e=>e.routeTag),['p1','p1','p2','p3']);
});
for(const scenario of ['bad-ack','timeout','six-steps','changed-files','changed-group','unavailable','route-change']){
  test('stage gate refuses '+scenario,async t=>{
    const f=await fixture(t);
    if(scenario==='bad-ack')await f.ack(true);
    if(scenario==='timeout')f.expire();
    if(scenario==='changed-group')f.accountIds.reverse();
    if(scenario==='route-change')f.accounts[0].routeTag='other';
    if(['six-steps','changed-files','unavailable'].includes(scenario)){
      await f.ack();
      if(scenario==='changed-files')await writeFile(join(f.cwd,'extra.txt'),'extra');
      if(scenario==='unavailable')f.accounts[1].status='LIMITED';
      await f.checkpoint('done',scenario==='six-steps'?6:5);
    }
    assert.equal((await f.tick()).phase,'blocked');
    assert.equal(f.launches.length,1);
  });
}
