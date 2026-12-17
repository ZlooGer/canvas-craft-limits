import {test} from 'node:test';
import assert from 'node:assert/strict';
import {join,resolve} from 'node:path';
import {mkdtemp,mkdir,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {setTimeout as delay} from 'node:timers/promises';
import {randomUUID} from 'node:crypto';
import {engine,atomic,read} from '../service/persistent.mjs';
import {fleet} from '../service/fleet.mjs';
import {createGroups} from '../service/groups.mjs';
import {orchestrator} from '../service/orchestrator.mjs';

async function temp(t){
  const root=await mkdtemp(join(tmpdir(),'limits-spec-'));
  t.after(async()=>{await t.shutdown?.();await rm(root,{recursive:true,force:true})});
  return root;
}
async function until(fn){
  for(let n=0;n<400;n++){if(await fn())return;await delay(20)}
  throw Error('timeout');
}
async function setup(t,run){
  const root=await temp(t),cwd=join(root,'src'),file=join(root,'state.json');
  await mkdir(cwd);
  const state={cwd,state:'ACTIVE',goal:'test',chat:[],members:['a','b'].map(handle=>({handle,mode:'codex'})),jobs:[]};
  const e=engine({root,state,run,verify:async()=>{},save:s=>atomic(file,s)});
  t.shutdown=()=>e.stop();
  return {root,e,cwd,state,file,call:(name,args)=>e.call('persistent_'+name,args)};
}
const spec=(name,worker,over={})=>({name,worker,instruction:name,read:[],write:[],...over});
const success={final:'READY tested'};
test('parallel batch, idempotency, same session, dependency, reviewed apply and separate goal',async t=>{
  let active=0,peak=0,calls=0;
  const {call,e,cwd,state}=await setup(t,async({member,cwd,thread,event,prompt})=>{
    calls++;peak=Math.max(peak,++active);
    event({thread:member.handle});
    if(prompt.includes('Assignment: review')){
      assert.equal(thread,'a');
      assert.equal(await readFile(join(cwd,'a.txt'),'utf8'),'a');
      assert.equal(await readFile(join(cwd,'b.txt'),'utf8'),'b');
    }else{
      await delay(80);
      await writeFile(join(cwd,member.handle+'.txt'),member.handle);
    }
    active--;return success;
  });
  const jobs=[spec('first','a',{write:['a.txt']}),spec('second','b',{write:['b.txt']}),
    spec('review','a',{after:['first','second'],read:['a.txt','b.txt']})];
  await Promise.all([call('delegate',{jobs}),call('delegate',{jobs})]);
  await until(()=>!e.busy()&&state.jobs[2]?.state==='DONE');
  assert.equal(peak,2);assert.equal(calls,3);
  assert.equal(state.state,'ACTIVE');
  await assert.rejects(call('finish',{verification:'early'}));
  const names=['first','second','review'];
  await assert.rejects(call('apply',{names}));
  for(const [name,path] of [['first','a.txt'],['second','b.txt']])await call('inspect',{name,path});
  assert.equal((await call('apply',{names})).changed.length,2);
  assert.equal(await readFile(join(cwd,'a.txt'),'utf8'),'a');
  await call('finish',{verification:'passed'});assert.equal(state.state,'COMPLETE');
});
test('reject traversal, case collisions, unordered edges, foreign worker and double writer before dispatch',async t=>{
  const {call,state}=await setup(t,()=>assert.fail());
  const first=spec('first','a',{write:['foo']});
  for(const jobs of [[spec('bad','a',{read:['../auth.json']})],[first,spec('second','b',{write:['Foo']})],
    [first,spec('second','b',{write:['foo']})],[spec('wrong','a',{after:['unknown']})],[spec('unknown','c')]]){
    await assert.rejects(call('delegate',{jobs}));assert.equal(state.jobs.length,0);
  }
});
test('keep project edits and reject changed stage',async t=>{
  const {call,state,cwd,e}=await setup(t,async o=>{await writeFile(join(o.cwd,'a'),'new');return success});
  await writeFile(join(cwd,'a'),'base');
  await call('delegate',{jobs:[spec('edit','a',{write:['a']})]});await until(()=>!e.busy());
  await call('inspect',{name:'edit',path:'a'});await writeFile(join(cwd,'a'),'user');
  await assert.rejects(call('apply',{names:['edit']}),/Project changed/);
  assert.equal(await readFile(join(cwd,'a'),'utf8'),'user');assert.equal(state.jobs[0].state,'STAGED');
  await writeFile(join(cwd,'a'),'base');
  await writeFile(resolve(cwd,'../teams',state.jobs[0].id,'changes/a'),'tampered');
  await assert.rejects(call('apply',{names:['edit']}),/changed/);
});
test('only assigned files are accepted and a failed dependency does not launch',async t=>{
  const {call,state,e}=await setup(t,async o=>{await writeFile(join(o.cwd,'unauthorized'),'x');return success});
  await call('delegate',{jobs:[spec('write','a'),spec('check','b',{after:['write']})]});await until(()=>!e.busy());
  assert.deepEqual(state.jobs.map(j=>j.state),['FAILED','QUEUED']);
});
test('steer with acknowledgment, cancel and recover without blind replay',async t=>{
  const {call,state,e,file}=await setup(t,async o=>{
    o.control(msg=>o.event({note:msg.key,accepted:true}));o.event({started:true});o.event({thread:'original'});
    await delay(5000,undefined,{signal:o.signal});return success;
  });
  await call('delegate',{jobs:[spec('live','a')]});await until(()=>state.members[0].thread);
  assert.equal((await call('note',{name:'live',text:'revise'})).accepted,true);
  const before=await read(file);assert.equal(before.members[0].thread,'original');
  await call('close',{name:'live'});await until(()=>!e.busy());assert.equal(state.jobs[0].state,'CANCELED');
  const restarted=engine({state:before,save:async()=>{}});await restarted.recover();
  assert.equal(before.jobs[0].state,'PAUSED');assert.equal(before.members[0].thread,'original');
});
test('wait is pinned and cannot be retried before reset',async t=>{
  const ids=[];
  const {call,state,e}=await setup(t,async o=>{ids.push(o.member.handle);return {wait:Date.now()+10000}});
  await call('delegate',{jobs:[spec('limited','a')]});await until(()=>!e.busy());
  assert.equal(state.jobs[0].state,'WAIT');
  await assert.rejects(call('retry',{name:'limited'}));
  await assert.rejects(call('delegate',{jobs:[spec('limited','b')]}));
  assert.deepEqual(ids,['a']);
});
test('targeted revision uses previous staged file and original base',async t=>{
  const {call,state,cwd,e}=await setup(t,async o=>{
    const f=join(o.cwd,'a');
    await writeFile(f,(await readFile(f,'utf8'))+'1');return success;
  });
  await writeFile(join(cwd,'a'),'0');
  await call('delegate',{jobs:[spec('edit','a',{write:['a']})]});await until(()=>!e.busy());
  await call('delegate',{jobs:[spec('fix','a',{write:['a'],after:['edit']})]});await until(()=>!e.busy());
  assert.equal(state.jobs[0].state,'SUPERSEDED');
  await call('inspect',{name:'fix',path:'a'});await call('apply',{names:['fix']});
  assert.equal(await readFile(join(cwd,'a'),'utf8'),'011');
});
test('mixed roles and desktop project grant, identity pin, revocation and no credential exposure',async t=>{
  const tmp=await temp(t),data=join(tmp,'data'),cwd=join(tmp,'project'),install=join(tmp,'home');
  await mkdir(data);await mkdir(cwd);
  const ids=['123abc','bbb777','afef44'];
  const g=createGroups(join(data,'hermes-groups.json'),async()=>ids);
  const {id}=await g.dispatch('group.add',{name:'team'});
  await g.dispatch('group.update',{groupId:id,accountIds:ids,allowNewTasks:true});
  await g.dispatch('group.assign',{groupId:id,accountId:ids[1],mode:'hermes',role:'QA',enabled:true});
  const accounts=ids.map(id=>({id,email:id+'@example.test',available:true,principal:randomUUID(),revision:null}));
  const routes={members:async()=>accounts,usage:async()=>ids.map(id=>({id,Session:[0],Weekly:[0]}))};
  const opt={data,install,routes,desktopEmail:async()=>accounts[0].email,deviceRun:async()=>assert.fail()};
  const ui=fleet(opt),server=fleet(opt);
  t.shutdown=()=>server.shutdown();
  const status=()=>server.desktop(cwd,'persistent_status',{});
  assert.equal((await status()).state,'DISABLED');
  await ui.dispatch('fleet.grant',{cwd,groups:[id]});
  const info=await status();assert.deepEqual(info.workers.map(w=>w.mode),['hermes','codex']);
  assert.ok(!JSON.stringify(info).includes('example.test'));
  await server.desktop(cwd,'persistent_open',{goal:'work'});
  assert.equal((await ui.dispatch('fleet.monitor',{cwd})).state,'ACTIVE');
  await ui.dispatch('fleet.grant',{cwd,groups:[id]});
  assert.equal((await status()).state,'ACTIVE');
  accounts[1].principal=randomUUID();
  await server.desktop(cwd,'persistent_delegate',{jobs:[spec('review','w1')]});
  await until(()=>!server.busy());assert.equal((await status()).jobs[0].state,'FAILED');
  await ui.dispatch('fleet.grant',{cwd,revoke:true});assert.equal((await status()).state,'DISABLED');
  assert.equal((await ui.dispatch('fleet.monitor',{cwd})).connected,false);
});

test('native CLI card consumes its ticket once and pins project, selected lead and worker roster separately from Desktop',async t=>{
  const tmp=await temp(t),data=join(tmp,'data'),cwd=join(tmp,'пример проекта'),install=join(tmp,'home');
  await mkdir(data);await mkdir(cwd);
  const id=randomUUID(),sessionId=randomUUID(),ids=['123abc','bbb777','afef44'];
  await atomic(join(data,'hermes-groups.json'),{selected:id,groups:[{id,name:'group',accountIds:ids,active:null}]});
  const accounts=ids.map(id=>({id,principal:randomUUID(),available:true}));
  const routes={runtime:async()=>'python.exe',members:async()=>accounts};
  const executable=async()=>'codex.exe';
  const host=async(method,p)=>{
    if(method==='sessions.list')return {sessions:[{id:sessionId,owned:true,provider:'codex',cwd}]};
    assert.equal(method,'sessions.create');
    const args={sessionId,...p.environment,cwd,provider:'codex'};
    const prepare=opts=>launcher.handle('canvastty.environment.prepare',opts);
    assert.ok((await prepare({...args,cwd:tmp})).refuse);
    const {ref}=await prepare(args);
    assert.ok(ref);
    assert.ok((await prepare(args)).refuse);
    const wrap=v=>launcher.handle('canvastty.environment.wrap',{...args,ref,...v});
    assert.ok((await wrap({cwd:tmp})).refuse);
    assert.ok((await wrap({ref:{sessionId:randomUUID()}})).refuse);
    const result=await wrap({});
    assert.equal(result.command,'python.exe');
    const home=result.env.CODEX_HOME;
    const saved=await read(join(home,'..','binding.json'));
    assert.equal(saved.lead.id,ids[1]);assert.deepEqual(saved.members.map(w=>w.id),[ids[0],ids[2]]);
    const config=await readFile(join(home,'config.toml'),'utf8');
    assert.ok(config.includes('mcp_servers.AgentLimits')&&config.includes(sessionId));
    assert.ok(!config.includes(accounts[1].principal));
    return {sessionId};
  };
  const launcher=orchestrator({data,authority:join(install,'auth.json'),host,routes,executable});
  const ui=fleet({data,install,routes,launcher,executable});
  const created=await ui.dispatch('fleet.terminal',{cwd,groups:[id],lead:ids[1]});
  assert.equal(created.count,2);
  assert.equal((await ui.dispatch('fleet.monitor',{cwd,sessionId})).count,2);
  assert.equal((await ui.dispatch('fleet.monitor',{cwd})).connected,false);
  assert.equal((await ui.dispatch('fleet.monitor',{cwd:tmp,sessionId})).connected,false);
  assert.equal((await ui.desktop(cwd,'persistent_status',{})).state,'DISABLED');
  await launcher.handle('canvastty.environment.release',{kind:'codex-orchestrator',sessionId,ref:{sessionId},keepData:false});
  assert.equal((await ui.dispatch('fleet.monitor',{cwd,sessionId})).connected,false);
});


test('known reset wakes the same thread once and unblocks dependent work',async t=>{
  const root=await temp(t),cwd=join(root,'src');await mkdir(cwd);
  const state={cwd,state:'ACTIVE',goal:'test',chat:[],members:['a','b'].map(handle=>({handle,mode:'codex'})),jobs:[]};
  const calls=[];
  const e=engine({root,state,resetGrace:10,save:async()=>{},verify:async()=>{},run:async o=>{
    calls.push([o.member.handle,o.thread]);
    if(calls.length===1){o.event({thread:'retained'});return {wait:Date.now()+140}}
    return success;
  }});
  t.shutdown=()=>e.stop();
  await e.call('persistent_delegate',{jobs:[spec('limit','a'),spec('next','b',{after:['limit']})]});
  await until(()=>e.pending());
  await until(()=>state.jobs[1].state==='DONE');
  assert.deepEqual(calls,[['a',undefined],['a','retained'],['b',undefined]]);
  assert.equal(state.jobs[0].attempts.length,1);assert.equal(e.pending(),false);
});
test('stop cancels the timer, repeated reset cannot start an infinite loop',async t=>{
  const root=await temp(t),cwd=join(root,'src');await mkdir(cwd);
  const state={cwd,state:'ACTIVE',goal:'test',chat:[],members:[{handle:'a',mode:'codex'}],jobs:[]};
  let calls=0,deadline=Date.now()+120;
  const e=engine({root,state,resetGrace:10,save:async()=>{},verify:async()=>{},run:async()=>{calls++;return {wait:deadline}}});
  t.shutdown=()=>e.stop();
  await e.call('persistent_delegate',{jobs:[spec('limit','a')]});
  await until(()=>calls===2&&!e.busy());
  assert.equal(e.pending(),false);
  deadline=Date.now()+180;
  await e.call('persistent_retry',{name:'limit'});await until(()=>e.pending());
  await e.stop();await delay(240);
  assert.equal(calls,3);assert.equal(e.pending(),false);
});
test('lead quota reset retains the goal and avoids duplicate chat messages',async t=>{
  const root=await temp(t),cwd=join(root,'src');await mkdir(cwd);
  const state={cwd,state:'ACTIVE',goal:'build',chat:[],members:[{handle:'lead',mode:'codex'}],jobs:[]};
  let calls=0,checks=0;
  const e=engine({root,state,resetGrace:10,save:async()=>{},verify:async()=>{
    if(++checks===1)throw Object.assign(Error('WAIT'),{wait:true,resetAt:Date.now()+120});
  },run:async o=>{
    assert.equal(o.prompt,'build');calls++;
    await o.call('persistent_finish',{verification:'passed'});return success;
  }});
  t.shutdown=()=>e.stop();
  await e.chat('build');await until(()=>state.state==='COMPLETE'&&!e.busy());
  assert.equal(calls,1);assert.equal(checks,2);assert.equal(state.chat.length,2);
});
test('fleet chat request deduplication survives restart and cannot cross project roots',async t=>{
  const tmp=await temp(t),data=join(tmp,'data'),cwd=join(tmp,'project'),install=join(tmp,'home');
  await mkdir(data);await mkdir(cwd);
  const account='abc123',principal=randomUUID(),id=randomUUID(),requestId=randomUUID();
  await atomic(join(data,'hermes-groups.json'),{selected:id,groups:[{id,name:'group',accountIds:[account],active:null}]});
  const routes={members:async()=>[{id:account,principal,available:true}],usage:async()=>[{id:account,Session:[0],Weekly:[0]}]};
  let calls=0;
  const opts={data,install,routes,deviceRun:async o=>{
    calls++;o.event({thread:'same'});await o.call('persistent_finish',{verification:'checked'});return success;
  }};
  let ui=fleet(opts);
  t.shutdown=()=>ui.shutdown();
  const p={requestId,lead:account,cwd,groups:[id],text:'build'};
  const [a,b]=await Promise.all([ui.dispatch('fleet.new',p),ui.dispatch('fleet.new',p)]);
  assert.equal(a.id,b.id);await until(()=>!ui.busy());assert.equal(calls,1);
  await ui.shutdown();ui=fleet(opts);
  assert.ok((await ui.dispatch('fleet.new',p)).duplicate);
  await assert.rejects(ui.dispatch('fleet.new',{...p,text:'different'}));
  const msg={id:a.id,requestId:randomUUID(),text:'more'};
  await ui.dispatch('fleet.send',msg);await until(()=>!ui.busy());
  assert.ok((await ui.dispatch('fleet.send',msg)).duplicate);assert.equal(calls,2);
  assert.equal((await ui.dispatch('fleet.get',{id:a.id})).chat.length,4);
});

test('verified draft handoff preserves file ownership, dependencies and fresh final review',async t=>{
  const calls=[];
  const {call,e,cwd,state}=await setup(t,async o=>{
    calls.push(o.member.handle);
    if(o.member.handle==='a'){
      o.event({thread:'private-a'});
      await writeFile(join(o.cwd,'part.js'),'const n = 6;');
      await writeFile(join(o.cwd,'extra.tmp'),'private working notes');
      return {wait:Date.now()+650};
    }
    assert.equal(o.thread,undefined);
    assert.ok(o.prompt.includes('review of previous stage')&&o.prompt.includes('Complete exports'));
    assert.ok(!o.prompt.includes('private-a'));
    assert.equal(await readFile(join(o.cwd,'part.js'),'utf8'),'const n = 6;');
    await assert.rejects(readFile(join(o.cwd,'extra.tmp')));
    await writeFile(join(o.cwd,'part.js'),'const n = 6; module.exports=n;');
    await writeFile(join(o.cwd,'test.js'),'ok');return success;
  });
  state.members[1].availability='READY';
  const first=spec('module','a',{write:['part.js','test.js']});
  await call('delegate',{jobs:[first]});await until(()=>!e.busy());
  const j=(await call('status')).jobs[0];
  assert.equal(j.state,'WAIT');assert.deepEqual(j.draft.files,['part.js']);
  assert.ok(e.pending());
  const transfer={name:'module',worker:'b',checkpoint:j.draft.id,review:'Verified n is initialized',remaining:'Complete exports and test'};
  await assert.rejects(call('handoff',transfer),/Inspect/);
  await assert.rejects(call('apply',{names:['module']}));
  const snap=await call('inspect',{name:'module',path:'part.js'});
  assert.equal(snap.checkpoint,j.draft.id);assert.equal(snap.content,'const n = 6;');
  await assert.rejects(call('handoff',{...transfer,remaining:first.instruction}));
  await assert.rejects(call('handoff',{...transfer,worker:'a'}));
  await assert.rejects(call('handoff',{...transfer,checkpoint:randomUUID()}));
  await call('handoff',transfer);
  assert.ok((await call('handoff',transfer)).duplicate);
  await until(()=>!e.busy());
  assert.equal(state.jobs[0].state,'STAGED');assert.equal(state.jobs[0].worker,'b');
  assert.equal(state.jobs[0].attempts[0].worker,'a');assert.ok(!e.pending());
  await assert.rejects(call('apply',{names:['module']}));
  for(const path of first.write)await call('inspect',{name:'module',path});
  await call('apply',{names:['module']});
  assert.equal(await readFile(join(cwd,'part.js'),'utf8'),'const n = 6; module.exports=n;');
  await delay(700);assert.deepEqual(calls,['a','b']);
  await call('finish',{verification:'checked'});
});
test('handoff revalidates the original project and checkpoint, refuses changed data or unavailable worker',async t=>{
  const {call,e,cwd,state,root}=await setup(t,async o=>{
    await writeFile(join(o.cwd,'a'),'part');
    return {wait:Date.now()+30000};
  });
  await call('delegate',{jobs:[spec('edit','a',{write:['a']})]});await until(()=>!e.busy());
  const {checkpoint}=await call('inspect',{name:'edit',path:'a'});
  const args={name:'edit',checkpoint,worker:'b',review:'read',remaining:'verify'};
  state.members[1].availability='LIMITED';
  await assert.rejects(call('handoff',args),/READY/);
  state.members[1].availability='READY';
  await writeFile(join(cwd,'a'),'other');
  await assert.rejects(call('handoff',args),/Project changed/);
  await rm(join(cwd,'a'));
  await writeFile(join(root,'teams',checkpoint,'draft','a'),'different');
  await assert.rejects(call('handoff',args),/изменилась/);
  assert.equal(state.jobs[0].state,'WAIT');
});
test('draft remains with original worker after reset, and downstream job reads completed files',async t=>{
  const root=await temp(t),cwd=join(root,'src');await mkdir(cwd);
  const state={cwd,state:'ACTIVE',goal:'test',chat:[],members:['a','b'].map(handle=>({handle,mode:'codex',availability:'READY'})),jobs:[]};
  const calls=[];
  const e=engine({root,state,resetGrace:10,save:async()=>{},verify:async()=>{},run:async o=>{
    calls.push(o.member.handle);
    const f=join(o.cwd,'part');
    if(calls.length===1){o.event({thread:'abc'});await writeFile(f,'half');return {wait:Date.now()+110}}
    if(calls.length===2){
      assert.equal(o.thread,'abc');assert.equal(await readFile(f,'utf8'),'half');
      await writeFile(f,'finished');
    }else assert.equal(await readFile(f,'utf8'),'finished');
    return success;
  }});
  t.shutdown=()=>e.stop();
  await e.call('persistent_delegate',{jobs:[spec('first','a',{write:['part']}),spec('next','b',{after:['first'],read:['part']})]});
  await until(()=>state.jobs[1].state==='DONE'||state.jobs.some(j=>j.state==='FAILED'));
  assert.equal(state.jobs[1].state,'DONE');assert.deepEqual(calls,['a','a','b']);
});
test('missing reset checks quota again without starting work until confirmed, both windows count',async t=>{
  const root=await temp(t),cwd=join(root,'src');await mkdir(cwd);
  const state={cwd,state:'ACTIVE',goal:'test',chat:[],members:[{handle:'a',mode:'codex'}],jobs:[]};
  let probes=0,calls=0;
  const e=engine({root,state,resetGrace:5,probeDelay:70,save:async()=>{},verify:async()=>{},
    recheck:async()=>{
      assert.equal(calls,1);
      if(++probes===1)throw Object.assign(Error('unknown'),{unconfirmed:true});
      if(probes===2)throw Object.assign(Error('weekly'),{wait:true,resetAt:Date.now()+90});
    },
    run:async()=>++calls===1?{wait:0}:success});
  t.shutdown=()=>e.stop();
  await e.call('persistent_delegate',{jobs:[spec('waiting','a')]});
  await until(()=>state.jobs[0].state==='DONE');
  assert.equal(probes,3);assert.equal(calls,2);assert.equal(e.pending(),false);
});
test('valid handoff wins a race against an already running quota check',async t=>{
  const root=await temp(t),cwd=join(root,'src');await mkdir(cwd);
  const state={cwd,state:'ACTIVE',goal:'test',chat:[],members:['a','b'].map(handle=>({handle,mode:'codex',availability:'READY'})),jobs:[]};
  const calls=[];let release;
  const e=engine({root,state,resetGrace:10,save:async()=>{},verify:async()=>{},recheck:()=>new Promise(r=>{release=r}),run:async o=>{
    calls.push(o.member.handle);
    const f=join(o.cwd,'part');
    if(calls.length===1){await writeFile(f,'partial');return {wait:Date.now()+80}}
    await writeFile(f,'final');return success;
  }});
  t.shutdown=async()=>{release?.();await e.stop()};
  await e.call('persistent_delegate',{jobs:[spec('first','a',{write:['part']})]});
  await until(()=>!!release);
  const {checkpoint}=await e.call('persistent_inspect',{name:'first',path:'part'});
  await e.call('persistent_handoff',{name:'first',worker:'b',checkpoint,review:'initial draft',remaining:'verify and finish'});
  release();await until(()=>!e.busy());await delay(60);
  assert.deepEqual(calls,['a','b']);assert.equal(state.jobs[0].state,'STAGED');
});
test('fleet reports true reset dates, queues a future assignment and drops it on permission revocation',async t=>{
  const tmp=await temp(t),data=join(tmp,'data'),cwd=join(tmp,'project'),install=join(tmp,'home');
  await mkdir(data);await mkdir(cwd);
  const ids=['123abc','bbb777','afef44'];
  const g=createGroups(join(data,'hermes-groups.json'),async()=>ids);
  const {id}=await g.dispatch('group.add',{name:'team'});
  await g.dispatch('group.update',{groupId:id,accountIds:ids,allowNewTasks:true});
  const accounts=ids.map(id=>({id,email:id+'@example.test',available:true,principal:randomUUID(),revision:null}));
  const now=Math.ceil(Date.now()/1000),short=now+800,long=now+40000;
  const routes={members:async()=>accounts,usage:async()=>ids.map((id,i)=>({id,Session:[100,short],Weekly:[i===1?100:10,long]}))};
  const opt={data,install,routes,desktopEmail:async()=>accounts[0].email,deviceRun:async()=>assert.fail()};
  const ui=fleet(opt),server=fleet(opt);
  t.shutdown=()=>server.shutdown();
  const status=()=>server.desktop(cwd,'persistent_status',{});
  await ui.dispatch('fleet.grant',{cwd,groups:[id]});
  const {workers}=await status();
  assert.equal(workers[0].resetAt,long*1000);assert.deepEqual(workers[0].limitedBy,['fiveHour','weekly']);
  assert.equal(workers[1].resetAt,short*1000);assert.ok(workers[1].resetLocal);
  await server.desktop(cwd,'persistent_open',{goal:'work'});
  await server.desktop(cwd,'persistent_delegate',{jobs:[spec('later','w2',{waitForReset:true})]});
  const result=await status();assert.equal(result.jobs[0].state,'WAIT');assert.equal(result.jobs[0].resetAt,short*1000);
  assert.ok(!result.jobs[0].started);
  await ui.dispatch('fleet.grant',{cwd,revoke:true});
  assert.equal((await status()).state,'DISABLED');
});

test('clean shutdown keeps a waiting draft and its entire dependency chain, explicit stop stays paused',async t=>{
  const root=await temp(t),cwd=join(root,'src'),file=join(root,'state.json');await mkdir(cwd);
  const state={cwd,state:'ACTIVE',goal:'resume',chat:[],members:['a','b','c'].map(handle=>({handle,mode:'codex'})),jobs:[]};
  const calls=[];
  const opts={root,state,resetGrace:10,save:s=>atomic(file,s),verify:async()=>{},recheck:async()=>{},run:async o=>{
    calls.push(o.member.handle);
    const f=join(o.cwd,'part');
    if(calls.length===1){await writeFile(f,'half');return {wait:Date.now()+60000}}
    if(calls.length===2){
      assert.equal(await readFile(f,'utf8'),'half');await writeFile(f,'done');
    }else if(calls.length===3)assert.equal(await readFile(f,'utf8'),'done');
    return success;
  }};
  let e=engine(opts);t.shutdown=()=>e.stop();
  await e.call('persistent_delegate',{jobs:[spec('first','a',{write:['part']}),spec('next','b',{after:['first'],read:['part']}),spec('last','c',{after:['next']})]});
  await until(()=>e.pending()&&!e.busy());
  await e.stop({shutdown:true});
  const old=await read(file);
  assert.deepEqual(old.jobs.map(j=>j.state),['WAIT','QUEUED','QUEUED']);
  e=engine({...opts,state:structuredClone(old)});await e.recover();assert.ok(e.pending());
  await e.stop();
  const stopped=await read(file);
  e=engine({...opts,state:stopped});await e.recover();assert.ok(!e.pending());
  assert.deepEqual(stopped.jobs.map(j=>j.state),['PAUSED','PAUSED','PAUSED']);
  await e.stop();
  old.jobs[0].resetAt=Date.now()-1;
  e=engine({...opts,state:old});await e.recover();
  await until(()=>old.jobs.at(-1).state==='DONE'&&!e.busy());
  assert.deepEqual(calls,['a','a','b','c']);
});
test('native exhaustion beats a stale ready quota even after handing off, empty jobs cannot transfer',async t=>{
  const root=await temp(t),data=join(root,'data'),cwd=join(root,'src'),install=join(root,'home');await mkdir(data);await mkdir(cwd);
  const ids=['123abc','bbb777','afef44'],id=randomUUID(),deadline=Date.now()+300000;
  await atomic(join(data,'hermes-groups.json'),{selected:id,groups:[{id,name:'team',accountIds:ids,active:null}]});
  const accounts=ids.map(id=>({id,email:id+'@example.test',available:true,principal:randomUUID()}));
  const routes={members:async()=>accounts,usage:async()=>ids.map(id=>({id,Session:[0],Weekly:[0]}))};
  const calls=[];
  const opt={data,install,routes,desktopEmail:async()=>accounts[0].email,deviceRun:async o=>{
    calls.push(o.member.handle);
    if(o.member.handle==='w1'){await writeFile(join(o.cwd,'part'),'partial');return {wait:deadline}}
    await writeFile(join(o.cwd,'part'),'integrated');return success;
  }};
  const ui=fleet(opt),server=fleet(opt);
  t.shutdown=()=>server.shutdown();
  const call=(name,args={})=>server.desktop(cwd,'persistent_'+name,args);
  await ui.dispatch('fleet.grant',{cwd,groups:[id]});
  const opened=await call('open',{goal:'work'});assert.equal(opened.workers[0].remaining.fiveHour,100);
  await call('delegate',{jobs:[spec('task','w1',{write:['part']})]});
  await until(async()=>(await call('status')).jobs[0].state==='WAIT');
  const {checkpoint}=await call('inspect',{name:'task',path:'part'});
  await call('handoff',{name:'task',checkpoint,worker:'w2',review:'initial draft',remaining:'finish and verify'});
  await until(async()=>(await call('status')).jobs[0].state==='STAGED');
  const {workers}=await call('status');assert.equal(workers[0].availability,'LIMITED');assert.equal(workers[0].resetAt,deadline);
  await call('delegate',{jobs:[spec('later','w1')]});
  await until(async()=>(await call('status')).jobs[1].state==='WAIT');
  const waiting=(await call('status')).jobs[1];assert.equal(waiting.draft,undefined);
  await assert.rejects(call('handoff',{name:'later',checkpoint,worker:'w2',review:'draft',remaining:'finish'}),/checkpoint/);
  assert.deepEqual(calls,['w1','w2']);
});

test('one response per parallel batch including dependent job, no wake for progress or history',async t=>{
  const emit={},finish={},replies=[];
  const {call,e,state}=await setup(t,async o=>{
    const name=o.prompt.match(/Assignment: ([^\n]+)/)[1];
    emit[name]=o.event;
    if(name!=='history')await new Promise(r=>finish[name]=r);
    return {final:'READY checked '+name};
  });
  await call('delegate',{jobs:[spec('history','a')]});await until(()=>!e.busy());
  const run=call('delegate',{wait:true,jobs:[spec('left','a'),spec('right','b'),spec('check','a',{after:['left','right']})]}).then(r=>replies.push(r));
  await until(()=>finish.left&&finish.right);
  for(let n=0;n<12;n++)emit.left({progress:'editing '+n});
  await until(()=>state.jobs[1].progress==='editing 11');
  assert.equal(replies.length,0);
  finish.right();await until(()=>state.jobs[2].state==='DONE');
  assert.equal(replies.length,0);finish.left();await until(()=>finish.check);
  assert.equal(replies.length,0);finish.check();await run;
  assert.equal(replies.length,1);assert.equal(replies[0].event,'settled');
  assert.deepEqual(replies[0].jobs.map(j=>j.summary),['READY checked left','READY checked right','READY checked check']);
  assert.ok(!JSON.stringify(replies[0]).includes('history'));assert.ok(!Object.hasOwn(replies[0],'workers'));
});
test('new limit wakes the lead with a draft, old blocker does not repeatedly wake it, no quota polling',async t=>{
  const root=await temp(t),cwd=join(root,'src');await mkdir(cwd);
  const state={cwd,state:'ACTIVE',goal:'test',chat:[],members:['a','b'].map(handle=>({handle,mode:'codex'})),jobs:[]};
  let finish,quotaReads=0,emit;
  const e=engine({root,state,save:async()=>{},verify:async()=>{},refresh:async()=>{quotaReads++},run:async o=>{
    if(o.member.handle==='a'){await writeFile(join(o.cwd,'part'),'half');return {wait:Date.now()+60000}}
    emit=o.event;await new Promise(r=>finish=r);return success;
  }});
  t.shutdown=()=>e.stop();
  const result=await e.call('persistent_delegate',{wait:true,jobs:[spec('limited','a',{write:['part']}),spec('other','b')]});
  assert.equal(result.event,'blocked');assert.deepEqual(result.jobs[0].draft.files,['part']);assert.deepEqual(result.running,['other']);
  await until(()=>!!finish);
  let done=false;
  const wait=e.call('persistent_status',{wait:true}).then(r=>{done=true;return r});
  await delay(20);emit({activity:'fileChange'});await delay(60);
  assert.equal(done,false);assert.equal(quotaReads,0);
  finish();const end=await wait;
  assert.equal(end.jobs[1].state,'DONE');assert.equal(quotaReads,0);
  await e.call('persistent_status');assert.equal(quotaReads,1);
});
test('cancel an event wait without cancelling the worker, then rejoin via old status API',async t=>{
  let finish;
  const {e,call,state}=await setup(t,async()=>{await new Promise(r=>finish=r);return success});
  const result=await call('delegate',{jobs:[spec('job','a')],wait:false});
  assert.equal(result.event,'submitted');await until(()=>!!finish);
  const abort=new AbortController();
  const wait=e.call('persistent_status',{wait:true},abort.signal);
  await delay(10);abort.abort();await assert.rejects(wait,{name:'AbortError'});
  assert.equal(state.jobs[0].state,'RUNNING');
  const joined=call('status',{wait:true});finish();
  const end=await joined;assert.equal(end.event,'settled');assert.equal(end.jobs[0].state,'DONE');
  assert.equal((await call('status',{wait:true})).jobs.length,0);
});
test('embedded orchestrator receives exactly one tool result and no extra model turn',async t=>{
  const root=await temp(t),cwd=join(root,'src');await mkdir(cwd);
  const state={cwd,state:'ACTIVE',goal:'build',chat:[],members:['lead','a','b'].map(handle=>({handle,mode:'codex'})),jobs:[]};
  let lead=0,workers=0,reports=0;
  const e=engine({root,state,save:async()=>{},verify:async()=>{},run:async o=>{
    if(o.member.handle!=='lead'){
      workers++;for(let n=0;n<10;n++){o.event({progress:'test '+n});await delay(10)}
      return success;
    }
    lead++;
    const batch=await o.call('persistent_delegate',{jobs:[spec('left','a'),spec('right','b')]});
    reports++;
    assert.equal(batch.event,'settled');assert.deepEqual(batch.jobs.map(j=>j.state),['DONE','DONE']);
    await o.call('persistent_finish',{verification:'passed'});return success;
  }});
  t.shutdown=()=>e.stop();
  await e.chat('build');await until(()=>!e.busy());
  assert.equal(state.state,'COMPLETE');assert.deepEqual([lead,workers,reports],[1,2,1]);
});
test('stopping an active service wakes pending status subscribers and cancels blocked work',async t=>{
  const {call,e,state}=await setup(t,async o=>{await delay(5000,undefined,{signal:o.signal});return success});
  await call('delegate',{jobs:[spec('work','a')]});
  const result=call('status',{wait:true});await delay(30);
  await e.stop();assert.equal((await result).event,'stopped');assert.equal(state.jobs[0].state,'PAUSED');
});
test('a planned reset is not an interrupt, wait returns after available work, no extra dispatch',async t=>{
  const ran=[];
  const {call,state}=await setup(t,async o=>{ran.push(o.member.handle);await delay(60);return success});
  Object.assign(state.members[1],{availability:'LIMITED',resetAt:Date.now()+60000});
  const result=await call('delegate',{jobs:[spec('now','a'),spec('later','b',{waitForReset:true})],wait:true});
  assert.equal(result.event,'blocked');
  assert.deepEqual(result.jobs.map(j=>j.state),['DONE','WAIT']);assert.deepEqual(ran,['a']);
});
test('embedded lead is notified at completion after a reset, never at worker restart',async t=>{
  const root=await temp(t),cwd=join(root,'src');await mkdir(cwd);
  const state={cwd,state:'ACTIVE',goal:'test',chat:[],members:['lead','a'].map(handle=>({handle,mode:'codex'})),jobs:[]};
  const events=[];
  let finish;
  const e=engine({root,state,save:async()=>{},resetGrace:10,verify:async()=>{},run:async o=>{
    if(o.member.handle==='lead'){
      events.push('review');
      await o.call('persistent_finish',{verification:'passed'});return success;
    }
    if(!events.length){events.push('wait');return {wait:Date.now()+80}}
    events.push('resume');await new Promise(r=>finish=r);events.push('result');return success;
  }});
  t.shutdown=()=>e.stop();
  await e.call('persistent_delegate',{jobs:[spec('limit','a')]});
  await until(()=>!!finish);await delay(60);
  const mid=events.slice();finish();
  await until(()=>!e.busy()&&state.state==='COMPLETE');
  assert.deepEqual(mid,['wait','resume']);assert.deepEqual(events,['wait','resume','result','review']);
});
test('PNG inspection returns paths and hash only, never the image bytes',async t=>{
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');
  const {call,cwd}=await setup(t,async o=>{await writeFile(join(o.cwd,'sprite.png'),png);return success});
  const jobs=[spec('sprite','a',{write:['sprite.png']})];
  assert.equal((await call('delegate',{jobs,wait:true})).jobs[0].state,'STAGED');
  await assert.rejects(call('apply',{names:['sprite']}),/Inspect/);
  const info=await call('inspect',{name:'sprite',path:'sprite.png'});
  assert.equal(info.mimeType,'image/png');assert.equal(info.width,1);assert.equal(info.height,1);
  assert.equal(info.content,undefined);assert.equal(info.next,null);
  assert.equal(info.png,undefined);assert.ok(png.equals(await readFile(info.filePath)));
  assert.equal(info.target,join(cwd,'sprite.png'));
  await call('apply',{names:['sprite']});assert.ok(png.equals(await readFile(join(cwd,'sprite.png'))));
});
test('reject invalid PNGs and retain explicit per-file limits for oversized results',async t=>{
  const {call}=await setup(t,async o=>{
    const [path]=o.prompt.match(/(text.txt|fake.png|big.png)/);
    await writeFile(join(o.cwd,path),Buffer.alloc((path==='big.png'?5:2)*1024*1024+1));return success;
  });
  for(const [name,path,error] of [['text','text.txt',/exceeds 2 MiB/],['fake','fake.png',/Invalid or oversized PNG/],['big','big.png',/exceeds 5 MiB/]]){
    const report=await call('delegate',{jobs:[spec(name,'a',{write:[path]})],wait:true});
    assert.equal(report.jobs[0].state,'FAILED');assert.match(report.jobs[0].reason,error);
    await assert.rejects(call('inspect',{name,path}),error);
  }
});

test('25%, 50%, 75%: applied paths stay out of subsequent reviews, only affected lines return',async t=>{
  const {call,cwd,file,state}=await setup(t,async o=>{
    if(o.prompt.includes('Assignment: quarter')){
      await writeFile(join(o.cwd,'design.txt'),'final design');
      await writeFile(join(o.cwd,'module.txt'),'head\nold\nstable part\nold2\ntail\n');
    }
    if(o.prompt.includes('Assignment: half')){
      await writeFile(join(o.cwd,'module.txt'),'head\nnew\nstable part\nnew2\ntail\n');
      await writeFile(join(o.cwd,'next.txt'),'next feature');
    }
    return success;
  });
  const stage=(name,write)=>call('delegate',{jobs:[spec(name,'a',{write})],wait:true}).then(r=>r.jobs[0]);
  const first=await stage('quarter',['design.txt','module.txt']);
  assert.deepEqual(first.files,['design.txt','module.txt']);
  assert.equal(await readFile(join(first.stageRoot,'design.txt'),'utf8'),'final design');
  await assert.rejects(call('apply',{names:[first.name],reviews:[{name:first.name,reviewId:'stale'}]}),/version/);
  const applied=await call('apply',{names:[first.name],reviews:[{name:first.name,reviewId:first.reviewId}]});
  assert.equal(applied.changed.length,2);
  const half=await stage('half',['design.txt','module.txt','next.txt']);
  assert.deepEqual(half.files,['module.txt','next.txt']);assert.equal(half.skipped,1);
  const changes=await call('inspect',{name:'half',path:'module.txt'});
  assert.equal(changes.format,'diff');
  assert.match(changes.content,/\+new2/);assert.match(changes.content,/-old/);
  assert.doesNotMatch(changes.content,/head|tail|stable part/);
  assert.ok((await call('inspect',{name:'half',path:'module.txt'})).alreadyChecked);
  const pending=await call('inspect',{name:'half'});
  assert.deepEqual(pending.outputs.map(o=>o.path),['next.txt']);
  assert.equal((await read(file)).jobs[1].inspected.length,2);
  await call('inspect',{name:'half',path:'next.txt'});
  assert.deepEqual((await call('apply',{names:['half']})).changed,['module.txt','next.txt']);
  assert.equal(await readFile(join(cwd,'design.txt'),'utf8'),'final design');
  const last=await stage('same',['design.txt','module.txt','next.txt']);
  assert.equal(last.state,'DONE');assert.equal(last.files,undefined);assert.equal(last.reviewId,undefined);
  assert.equal(state.jobs.length,3);await call('finish',{verification:'integration verified'});
});

test('unmerged revised outputs reuse exact checked paths, but never inherit unchecked changes',async t=>{
  const {call}=await setup(t,async o=>{
    if(o.prompt.includes('Assignment: part')){
      for(const path of ['one','two'])await writeFile(join(o.cwd,path),path);
    }else await writeFile(join(o.cwd,'three'),'new');
    return success;
  });
  await call('delegate',{jobs:[spec('part','a',{write:['one','two']})],wait:true});
  await call('inspect',{name:'part',path:'one'});
  const {jobs:[result]}=await call('delegate',{jobs:[spec('revision','a',{write:['one','two','three'],after:['part']})],wait:true});
  assert.deepEqual(result.files,['two','three']);
  await writeFile(join(result.stageRoot,'one'),'tampered');
  await assert.rejects(call('apply',{names:['revision'],reviews:[{name:'revision',reviewId:result.reviewId}]}),/Staged content changed/);
});
test('handoff skips the exact reviewed draft and still includes its bytes in final integration',async t=>{
  const {call,state,cwd}=await setup(t,async o=>{
    if(o.member.handle==='a'){
      await writeFile(join(o.cwd,'first'),'saved');
      return {wait:Date.now()+60000};
    }
    await writeFile(join(o.cwd,'last'),'remaining');return success;
  });
  state.members[1].availability='READY';
  await call('delegate',{jobs:[spec('art','a',{write:['first','last']})],wait:true});
  const {checkpoint}=await call('inspect',{name:'art',path:'first'});
  const {jobs:[end]}=await call('handoff',{name:'art',checkpoint,worker:'b',review:'saved file OK',remaining:'finish last',wait:true});
  assert.deepEqual(end.files,['last']);assert.equal(end.skipped,1);
  await call('inspect',{name:'art',path:'last'});
  assert.equal((await call('apply',{names:['art']})).changed.length,2);
  assert.equal(await readFile(join(cwd,'first'),'utf8'),'saved');
});
