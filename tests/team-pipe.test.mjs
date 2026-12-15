import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {join,resolve} from 'node:path';
import {readFile,writeFile,mkdir,mkdtemp} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {setTimeout as delay} from 'node:timers/promises';
import {createTasks} from '../service/tasks.mjs';
import {createCoordinator} from '../service/coordinator.mjs';
import {createHermesLaunch} from '../service/hermes-launch.mjs';
test('MCP stdio + named pipe, two service instances, tickets, worker, review and apply', {timeout:20000},async()=>{
 const root=await mkdtemp(resolve('.artifacts/pipe-'));
 const cwd=join(root,'work');await mkdir(cwd);
 const [owner,allowed,other]=[1,2,3].map(n=>({id:randomUUID(),accountIds:['fake-'+n],name:'group'+n,allowNewTasks:true}));
 const groups={get:async()=>({groups:[owner,allowed,other]})};
 const file=join(root,'tasks.json');
 const tasks=createTasks({file,groups});
 const rows=[],homes=new Map(),folders=new Map(),prompts=[];
 const host=async(method,p)=>{
  if(method==='sessions.list')return {sessions:rows};
  if(method==='sessions.create'){
   const sessionId=randomUUID(),launchId=randomUUID(),home=join(root,'runs',launchId);
   const groupId=p.environment.options.groupId;
   const path=join(home,'plugins/model-providers/agent-limits');
   await mkdir(path,{recursive:true});
   await mkdir(join(root,'sessions'),{recursive:true});
   await writeFile(join(path,'binding.json'),'{}');
   await writeFile(join(root,'sessions',sessionId+'.json'),JSON.stringify({launchId}));
   await writeFile(join(home,'launch.json'),JSON.stringify({sessionId,groupId,home,cwd:p.cwd}));
   const context={sessionId,options:p.launchOptions['local.agent-limits'],environment:p.environment,provider:'hermes',role:'agent',profile:'normal'};
   await contributor.contribute(context);
   await assert.rejects(contributor.contribute(context));
   homes.set(sessionId,home);folders.set(sessionId,p.cwd);
   rows.push({id:sessionId,status:'idle',owned:true,exitCode:null});
   return {sessionId};
  }
  assert.equal(method,'sessions.send');
  const folder=folders.get(p.sessionId);assert.notEqual(folder,cwd);
  prompts.push(p.text);
  if(p.text.includes('Роль: engineer'))await writeFile(join(folder,'result.txt'),'done');
  else assert.equal(await readFile(join(folder,'result.txt'),'utf8'),'done');
  return {sent:true};
 };
 const config={root,authority:join(root,'fake'),groups,tasks,host,executable:process.execPath};
 const launcher=createHermesLaunch(config);
 const contributor=createHermesLaunch({...config,tasks:createTasks({file,groups})});
 launcher.readTaskResult=async()=>({resultAvailable:true,text:'TEAM_PASS checked contents'});
 const server=createCoordinator({root,tasks,groups,launcher,host});
 let client;
 try{
  await server.start();
  const {sessionId}=await launcher.launchCoordinator({groupId:owner.id,cwd,groupIds:[allowed.id],parallelism:1});
  assert.match(await readFile(join(homes.get(sessionId),'SOUL.md'),'utf8'),/team_plan/);
  client=spawn(process.execPath,['service/coordinator-client.mjs','--home',homes.get(sessionId)],{windowsHide:true,stdio:['pipe','pipe','inherit']});
  const lines=createInterface({input:client.stdout})[Symbol.asyncIterator]();
  let id=0;
  async function rpc(method,params){
   client.stdin.write(JSON.stringify({jsonrpc:'2.0',id:++id,method,params})+'\n');
   const {value}=await lines.next();const reply=JSON.parse(value);
   assert.equal(reply.id,id);assert.ok(reply.result);
   return reply.result;
  }
  async function call(name,args={}){
    const res=await rpc('tools/call',{name,arguments:args});
    assert.equal(res.isError,false,res.content[0].text);
    return JSON.parse(res.content[0].text);
  }
  assert.ok((await rpc('tools/list',{})).tools.some(t=>t.name==='team_plan'));
  assert.deepEqual((await call('task_list')).groups.map(g=>g.id),[owner.id,allowed.id]);
  let plan=await call('team_plan',{goal:'write result',jobs:[{groupId:allowed.id,name:'code',role:'engineer',instruction:'write done',read:[],write:['result.txt'],after:[]}],reviewGroup:allowed.id});
  for(let n=0;n<60&&plan.state==='ACTIVE';n++){await server.tick();await delay(80);plan=await call('team_status');}
  assert.equal(plan.state,'REVIEWED',plan.reason);
  assert.equal(prompts.length,2);
  await assert.rejects(readFile(join(cwd,'result.txt')),e=>e.code==='ENOENT');
  const outcome=await call('team_apply',{id:plan.id});
  assert.equal(outcome.state,'APPLIED');
  assert.equal(await readFile(join(cwd,'result.txt'),'utf8'),'done');
 }finally{client?.stdin.end();client?.kill();server.close();}
});
