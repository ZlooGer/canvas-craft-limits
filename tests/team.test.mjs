import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {join,resolve} from 'node:path';
import {readFile,writeFile,mkdir,mkdtemp} from 'node:fs/promises';
import {createTasks} from '../service/tasks.mjs';
import {teamManager} from '../service/team.mjs';
import {grants} from '../service/team-work.mjs';

async function fixture(limit=2){
  const root=await mkdtemp(resolve('.artifacts/team-'));
  const cwd=join(root,'project');
  await mkdir(cwd);
  await writeFile(join(cwd,'main.txt'),'before');
  const [owner,...workers]=Array.from({length:8},(_,n)=>({id:randomUUID(),accountIds:['fixture-'+n],allowNewTasks:true}));
  const groups={get:async()=>({groups:[owner,...workers]})};
  const tasks=createTasks({groups,file:join(root,'tasks.json')});
  const sessionId=randomUUID();
  const grant=await grants(groups,owner.id,cwd,workers.slice(0,6).map(w=>w.id),limit);
  await tasks.register({sessionId,groupId:owner.id,cwd,grant});
  const started=[],results=new Map();
  async function complete(task,pass=true,reply) {
    results.set(task.childId,{replyReady:true,text:reply??(pass?'TEAM_PASS verified':'TEAM_BLOCKED'),session:{status:'idle'}});
  }
  const bridge=id=>({call:async(name,args)=>{
    if(name==='get_agent_result')return results.get(args.sessionId)||{replyReady:false};
    if(name==='cancel_agent')return {};
    assert.equal(name,'spawn_agent');
    const childId=randomUUID();
    const options=args.launchOptions['local.agent-limits'];
    await tasks.authorizeLaunch({provider:'hermes',role:'subagent',profile:'normal',parentSessionId:id,sessionId:childId,options},
      async()=>({home:join(root,childId)}));
    started.push({cwd:args.cwd,childId,groupId:options.groupId,prompt:args.prompt});
    return {sessionId:childId};
  }});
  const team=teamManager({root,groups,tasks,bridge,alive:async()=>true});
  const job=(index,name,write=[])=>({groupId:workers[index].id,name,role:'engineer',instruction:'Do '+name,write});
  const plan=jobs=>team.call(sessionId,'team_plan',{jobs,goal:'fixture',reviewGroup:workers[0].id});
  const tick=()=>team.tick(sessionId);
  const status=()=>team.call(sessionId,'team_status',{});
  const apply=async()=>team.call(sessionId,'team_apply',{id:(await status()).id});
  return {root,cwd,tasks,workers,owner,sessionId,job,plan,tick,status,apply,complete,started,team};
}
test('six parallel groups, dependency, independent review, apply only reviewed files',async()=>{
  const f=await fixture(6);
  const jobs=Array.from({length:6},(_,n)=>f.job(n,'part'+n,[n?'p'+n+'.txt':'main.txt']));
  jobs.push({...f.job(2,'integration',['sub/new.txt']),after:['part0','part1'],read:['main.txt','p1.txt']});
  await f.plan(jobs);await f.tick();
  assert.equal(f.started.length,6);
  assert.equal(new Set(f.started.map(t=>t.cwd)).size,6);
  await assert.rejects(f.apply());
  for(const t of f.started){
    const i=f.workers.findIndex(g=>g.id===t.groupId);
    await writeFile(join(t.cwd,jobs[i].write[0]),'output'+i);
    await f.complete(t);
  }
  await f.tick();
  const next=f.started[6];
  assert.equal(await readFile(join(next.cwd,'main.txt'),'utf8'),'output0');
  await mkdir(join(next.cwd,'sub'));
  await writeFile(join(next.cwd,'sub/new.txt'),'joined');
  await f.complete(next);await f.tick();
  const review=f.started[7];
  assert.match(review.prompt,/reviewer/);
  assert.equal(await readFile(join(review.cwd,'sub/new.txt'),'utf8'),'joined');
  assert.equal(await readFile(join(f.cwd,'main.txt'),'utf8'),'before');
  await f.complete(review);await f.tick();
  assert.equal((await f.status()).state,'REVIEWED');
  assert.equal((await f.apply()).state,'APPLIED');
  assert.equal(await readFile(join(f.cwd,'sub/new.txt'),'utf8'),'joined');
  await assert.rejects(f.apply());
});
test('grant belongs to a single window and freezes membership, cross-group is opt-in',async()=>{
  const f=await fixture(),other=randomUUID();
  await f.tasks.register({sessionId:other,groupId:f.owner.id,cwd:f.cwd});
  const args={sessionId:f.sessionId,taskId:'a',groupId:f.workers[0].id,prompt:'fixture',cwd:f.cwd};
  await assert.rejects(f.tasks.owner('task.approve',{...args,sessionId:other}));
  await assert.rejects(f.tasks.owner('task.approve',{...args,cwd:f.root}));
  await assert.rejects(f.tasks.owner('task.approve',{...args,groupId:f.workers[6].id}));
  await f.tasks.owner('task.approve',args);
  f.workers[0].accountIds=['different'];
  await assert.rejects(f.tasks.model(f.sessionId,'task.dispatch',{taskId:'a',revision:1},{}));
  await assert.rejects(f.plan([f.job(0,'first')]));
});
test('no traversal, no overlapping writers, no forbidden role or unselected group',async()=>{
  const f=await fixture();
  for(const file of ['../leak','C:/abs','dir/../x','.env','CON','file:stream','auth.json']){
    await assert.rejects(f.plan([f.job(0,'one',[file])]));
  }
  await assert.rejects(f.plan([f.job(0,'first',['foo']),f.job(1,'second',['FOO'])]));
  await assert.rejects(f.plan([f.job(6,'outside')]));
  await assert.rejects(f.plan([{...f.job(0,'test',['a']),role:'tester'}]));
  await assert.rejects(f.plan([{...f.job(0,'test'),after:['missing']}]));
  assert.equal(f.started.length,0);
});
test('concurrency limit and cancellation leave dependent jobs pending',async()=>{
  const f=await fixture(1);
  await f.plan([f.job(1,'a'),f.job(2,'b')]);await f.tick();
  assert.equal(f.started.length,1);
  await f.team.call(f.sessionId,'team_cancel',{id:(await f.status()).id});
  await f.tick();
  assert.equal((await f.status()).state,'CANCELED');
  assert.equal(f.started.length,1);
});
test('review rejection prevents merge and concurrent edits are preserved',async()=>{
  for(const pass of [false,true]){
    const f=await fixture();
    await f.plan([f.job(0,'work',['main.txt'])]);await f.tick();
    const task=f.started[0];
    await writeFile(join(task.cwd,'main.txt'),'replacement');
    await f.complete(task);await f.tick();
    await f.complete(f.started[1],pass);await f.tick();
    if(pass){
      await writeFile(join(f.cwd,'main.txt'),'owner edit');
      assert.equal((await f.apply()).state,'BLOCKED');
    }else await assert.rejects(f.apply());
    assert.equal(await readFile(join(f.cwd,'main.txt'),'utf8'),pass?'owner edit':'before');
  }
});
test('quota pauses only its own job and resumes on same session once',async()=>{
  const f=await fixture(2);
  await f.plan([f.job(0,'first'),f.job(1,'second'),f.job(0,'third')]);await f.tick();
  const task=(await f.tasks.get()).tasks.find(t=>t.groupId===f.workers[0].id);
  await mkdir(task.home,{recursive:true});
  const event={version:1,eventId:randomUUID(),revision:1,groupId:task.groupId,taskId:task.taskId,resetAt:Date.now()+50000};
  await writeFile(join(task.home,'quota.json'),JSON.stringify(event));
  const sent=[];
  const bridge={call:async(name,args)=>{sent.push({name,...args});}};
  await f.tasks.tick(f.sessionId,bridge);
  await f.complete(f.started[1]);await f.tick();
  const states=(await f.status()).jobs;
  assert.deepEqual(states.map(j=>j.state),['WAIT','DONE','PENDING','PENDING']);
  assert.equal(states[0].resetAt,event.resetAt);
  assert.equal(f.started.length,2);
  assert.equal(sent.length,0);
  const resumed=createTasks({file:f.tasks.file,groups:{get:async()=>({groups:[f.owner,...f.workers]})},now:()=>event.resetAt+1});
  await resumed.tick(f.sessionId,bridge);await resumed.tick(f.sessionId,bridge);
  assert.equal(sent.length,1);assert.equal(sent[0].sessionId,task.childId);
  assert.equal(sent[0].name,'send_to_agent');
  await f.complete(f.started[0]);await f.tick();
  assert.equal(f.started[2].groupId,task.groupId);
});
test('unlisted file, changed input, or unsupported claim blocks the plan',async()=>{
  for(const mode of ['unlisted','input','claim']){
    const f=await fixture();
    await f.plan([{...f.job(0,'read'),read:['main.txt'],role:'analyst'}]);await f.tick();
    const t=f.started[0];
    if(mode!=='claim')await writeFile(join(t.cwd,mode==='input'?'main.txt':'extra.txt'),'unexpected');
    await f.complete(t,true,mode==='claim'?'TEAM_PASS':undefined);
    await f.tick();
    assert.equal((await f.status()).state,'BLOCKED');
    await assert.rejects(f.apply());
    assert.equal(await readFile(join(f.cwd,'main.txt'),'utf8'),'before');
  }
});
test('cancelled plan is archived on replacement and cannot authorize old work',async()=>{
  const f=await fixture();
  await f.plan([f.job(0,'first')]);await f.tick();
  const id=(await f.status()).id;
  await f.team.call(f.sessionId,'team_cancel',{id});
  await f.plan([f.job(1,'second')]);await f.tick();
  assert.notEqual((await f.status()).id,id);
  const archive=JSON.parse(await readFile(join(f.root,'teams',id,'completed.json'),'utf8'));
  assert.equal(archive.plan.state,'CANCELED');
  assert.equal(archive.tasks[0].state,'CANCELED');
  assert.equal((await f.tasks.get()).tasks.length,1);
});

test('one bounded repair keeps scope and group and requires fresh review of combined files',async()=>{
  const f=await fixture();
  await f.plan([f.job(0,'edit',['main.txt']),f.job(1,'other',['keep.txt'])]);await f.tick();
  for(const t of f.started){
    await writeFile(join(t.cwd,t.groupId===f.workers[0].id?'main.txt':'keep.txt'),'old');
    await f.complete(t);
  }
  await f.tick();
  await f.complete(f.started[2],false,'TEAM_BLOCKED main.txt needs repair');await f.tick();
  const {id,repairable}=await f.status();
  assert.ok(repairable.includes('edit'));
  const repair=job=>f.team.call(f.sessionId,'team_repair',{id,job});
  await assert.rejects(repair('review'));
  await repair('edit');await f.tick();
  const fix=f.started[3];assert.equal(fix.groupId,f.workers[0].id);
  assert.equal(await readFile(join(fix.cwd,'main.txt'),'utf8'),'old');
  assert.match(fix.prompt,/main.txt needs repair/);
  await writeFile(join(fix.cwd,'main.txt'),'corrected');
  await f.complete(fix);await f.tick();
  await assert.rejects(f.apply());
  const review=f.started[4];
  assert.equal(await readFile(join(review.cwd,'main.txt'),'utf8'),'corrected');
  assert.equal(await readFile(join(review.cwd,'keep.txt'),'utf8'),'old');
  await f.complete(review);await f.tick();
  await assert.rejects(repair('other'));
  assert.equal((await f.apply()).state,'APPLIED');
  assert.equal(await readFile(join(f.cwd,'main.txt'),'utf8'),'corrected');
  assert.equal(f.started.length,5);
});
