import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm,rename} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {join,resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {background} from '../service/background.mjs';
import {runCLI,streamParser} from '../service/background-cli.mjs';
import {open,groupA,groupB} from './region-harness.cjs';
async function temp(t){
  const dir=await mkdtemp(resolve('.artifacts/bg-'));
  t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:3}));
  return dir;
}
const groups=[{id:groupA,name:'First',accountIds:['demo-1','demo-2'],color:'mint',active:null},
  {id:groupB,name:'Second',accountIds:['demo-3'],color:'sand',active:null}];
async function setup(t,run){
  const data=await temp(t),cwd=await temp(t);
  const git=(...args)=>execFileSync('git',['-C',cwd,...args],{windowsHide:true});
  git('init','-q');
  git('-c','user.name=Demo','-c','user.email=test@example.invalid','-c','commit.gpgsign=false','-c','core.hooksPath=NUL','commit','--allow-empty','-qm','Initial');
  const ids=groups[0].accountIds;
  const params={groupId:groupA,ids,task:'Локальный тест',cwd,protected:true,confirm:true,
    stages:ids.map((id,i)=>({id,provider:i?'claude':'codex',goal:'Этап '+i,write:!i}))};
  const pool={dispatch:async()=>({groups}),background:async s=>({pin:s.id})};
  const options={data,pool,relay:{get:async()=>[]},run};
  const api=background(options);
  const get=()=>api.dispatch('background.get');
  const wait=async()=>{
    for(let i=0;i<300;i++){const state=await get();if(!state.busy)return state;await delay(60)}
    throw Error('timeout');
  };
  return {api,options,params,wait,get,cwd,data};
}
const done=p=>'Проверено\n'+p.match(/DONE [a-f0-9-]{36}/)[0];
test('background streams while running, passes reports and reloads local history',async t=>{
  let calls=0;
  const ctx=await setup(t,async({emit,prompt,cwd})=>{
    if(++calls===1){
      emit('answer','Начал проверку');
      await delay(350);await writeFile(join(cwd,'new.txt'),'данные');
    }else{
      assert.match(prompt,/Проверено/);
      assert.equal(await readFile(join(cwd,'new.txt'),'utf8'),'данные');
    }
    emit('answer',done(prompt));return done(prompt);
  });
  await ctx.api.dispatch('background.start',ctx.params);
  await assert.rejects(ctx.api.dispatch('background.start',ctx.params),/BUSY/);
  let live;
  for(let i=0;i<100;i++){live=await ctx.get();if(live.text.includes('Начал'))break;await delay(50)}
  assert.match(live.text,/Начал/);assert.ok(live.busy);
  const end=await ctx.wait();assert.equal(end.state,'done',end.reason);assert.equal(calls,2);
  assert.equal((await background(ctx.options).dispatch('background.get')).done,2);
});
for(const mode of ['PROXY','INCOMPLETE','CHANGED','STOP']){
  test('background stops on '+mode,async t=>{
    let calls=0;
    const ctx=await setup(t,async({prompt,cwd,signal})=>{
      calls++;
      if(mode==='INCOMPLETE')return 'Нет отчёта';
      if(mode==='CHANGED')await writeFile(join(cwd,'unexpected'),'x');
      return done(prompt);
    });
    ctx.params.stages[0].write=false;
    let count=0;
    if(mode==='PROXY')ctx.options.pool.background=async()=>({pin:String(count++)});
    const {id}=await ctx.api.dispatch('background.start',ctx.params);
    if(mode==='STOP')await ctx.api.dispatch('background.stop',{id});
    const result=await ctx.wait();
    assert.equal(result.reason,mode);
    assert.equal(result.done,0);assert.ok(calls<2);
  });
}
test('Claude deltas never render private thinking or tool payloads',()=>{
  let out='';const parser=streamParser('claude',(_,s)=>out+=s);
  for(const delta of [{type:'thinking_delta',thinking:'hidden'},{type:'text_delta',text:'видно'}])
    parser.line(JSON.stringify({type:'stream_event',event:{delta}}));
  parser.line(JSON.stringify({type:'assistant',message:{content:[{type:'text',text:'видно'}]}}));
  parser.line(JSON.stringify({type:'result',subtype:'success',result:'видно'}));
  assert.equal(parser.finish(),'видно');assert.equal(out,'видно');
});
test('Windows job cancels child before handoff',{skip:!process.env.PROXY_TEST_PYTHON},async t=>{
  const cwd=await temp(t),controller=new AbortController();
  const cmd=[process.execPath,'-e','console.log(JSON.stringify({type:"item.completed",item:{type:"agent_message",text:"start"}}));setTimeout(()=>{},30000)'];
  const timer=setTimeout(()=>controller.abort(),6000);let saw=false;
  try{
    await assert.rejects(runCLI({cmd,home:cwd,cwd,python:process.env.PROXY_TEST_PYTHON,prompt:'fixture',signal:controller.signal,
      provider:'codex',emit:()=>{saw=true;controller.abort()}}),/STOP/);
    assert.ok(saw);
  }finally{clearTimeout(timer)}
});
test('panel stays live after closing and reopening, narrow and wide layouts',async t=>{
  const ctx=await setup(t,async()=>{throw Error()});
  const o=await open({selected:groupA,groups},{count:4,width:980,height:850,home:true});
  t.after(()=>o.browser.close());
  const f=o.frame;o.page.setDefaultTimeout(9000);
  await o.page.exposeBinding('bg',(_,method,p)=>ctx.api.dispatch(method,p));
  await f.evaluate(()=>{
    const service=window.CanvasTTYPlugin.service,base=service.request;
    service.request=(s,m,p)=>m.startsWith('background.')?window.bg(m,p):base(s,m,p);
  });
  await f.locator('#more-tools').click();await f.locator('[data-tab=codex]').click();
  const openPanel=()=>f.locator('.background-task summary').click();
  await openPanel();
  await f.locator('.background-task fieldset').first().waitFor();
  assert.equal(await f.locator('.background-task fieldset').count(),2);
  await f.getByText('Пример без аккаунтов',{exact:true}).first().click();
  await f.locator('.background-task pre').filter({hasText:'Пункты'}).waitFor();
  assert.equal((await ctx.get()).state,'running');
  await o.page.keyboard.press('Escape');
  await o.page.locator('iframe').evaluate(i=>i.style.width='360px');
  await openPanel();
  await f.locator('.background-task pre').filter({hasText:'7–10'}).waitFor();
  assert.ok(await f.locator('dialog[open]').evaluate(d=>d.scrollWidth<=d.clientWidth+1));
  assert.deepEqual(o.errors,[]);
});
test('paused job resumes on same stage only after review, includes user note',async t=>{
  let count=0;
  const ctx=await setup(t,async({prompt})=>{
    count++;
    if(count===1){await delay(200);return done(prompt)}
    assert.match(prompt,/учти тест/);
    if(count===2)throw Error('PROCESS');
    return done(prompt);
  });
  const {id}=await ctx.api.dispatch('background.start',ctx.params);
  await ctx.api.dispatch('background.note',{id,index:0,text:'учти тест'});
  const first=await ctx.wait();
  assert.equal(first.done,1);assert.equal(first.state,'paused');
  await assert.rejects(ctx.api.dispatch('background.resume',{id,done:1}),/BUSY/);
  await ctx.api.dispatch('background.resume',{id,done:1,reviewed:true});
  assert.equal((await ctx.wait()).done,2);assert.equal(count,3);
});
test('native profile checks group membership, full proxy revision and protected route',{skip:!process.env.BG_TEST_CODEX},async t=>{
  const {createCodexPool}=await import('../service/codex.mjs');
  const root=await temp(t),home=await temp(t),email='test@example.invalid';
  let revision='aaaabbbb-1234-1234-1234-123456789012';
  const routes={active:()=>true,runtime:async()=>process.env.PROXY_TEST_PYTHON,route:async()=>revision?{
    revision,tag:revision.slice(0,8),bridge:{root,id:'abcdef',revision}}:null};
  const pool=createCodexPool({root,defaultHome:home,routes,identify:async()=>email,
    probe:async()=>({status:'READY',email,fiveHour:7,weekly:16})});
  await pool.refresh();
  const group=await pool.dispatch('group.add',{name:'Fixture'});
  await pool.dispatch('group.update',{groupId:group.id,accountIds:['default']});
  const stage={id:'default',provider:'codex',tag:'aaaabbbb',write:false};
  const plan=await pool.background(stage,group.id,true);
  assert.equal(plan.route.revision,revision);
  assert.ok(plan.cmd.includes('read-only'));
  revision=revision.slice(0,-1)+'3';
  await assert.rejects(pool.background(stage,group.id,true),/PROXY/);
  revision=null;await pool.refresh();
  await assert.rejects(pool.background({...stage,tag:null},group.id,true),/PROXY/);
  await assert.rejects(pool.background({...stage,tag:null,id:'other'},group.id,false),/PROFILE/);
});
test('service protocol works without any real profiles',async t=>{
  const {spawn}=await import('node:child_process');
  const {mkdir}=await import('node:fs/promises');
  const {createInterface}=await import('node:readline');
  const dataDir=await temp(t);
  await mkdir(join(dataDir,'codex-pool'));
  await writeFile(join(dataDir,'codex-pool/profiles.json'),JSON.stringify({active:null,profiles:[],next:2,defaultRemoved:true}));
  const child=spawn(process.execPath,[process.env.BG_TEST_SERVICE||resolve('service/codex.mjs')],{
    windowsHide:true,env:{...process.env,CODEX_HOME:dataDir,HERMES_HOME:dataDir},stdio:['pipe','pipe','inherit']});
  t.after(()=>{child.stdin.end();if(child.exitCode===null)child.kill()});
  const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]();
  const send=(method,params,id)=>child.stdin.write(JSON.stringify({jsonrpc:'2.0',method,params,id})+'\n');
  send('canvastty.initialize',{serviceId:'codex-usage',apiVersion:2,dataDir});
  send('background.start',{demo:true},1);
  const a=JSON.parse((await lines.next()).value);assert.ok(a.result.id);
  await delay(1100);
  send('background.get',{},2);
  const b=JSON.parse((await lines.next()).value);
  assert.match(b.result.text,/Пункты/);
  send('background.stop',{id:a.result.id},3);
  assert.equal(JSON.parse((await lines.next()).value).result.ok,true);
  await delay(300);
  send('background.get',{},4);
  assert.equal(JSON.parse((await lines.next()).value).result.reason,'STOP');
});
for(const mode of ['assign','bad','absent','manual','conflict']){
  test('model planner '+mode,async t=>{
    const calls=[];
    const ctx=await setup(t,async({prompt,selected,write})=>{
      calls.push({selected,write});
      if(prompt.startsWith('Подбери')){
        const input=JSON.parse(prompt.split('\n').at(-1));
        assert.deepEqual(input.requests,[{stage:2,provider:'codex',goal:'Этап 1',models:['sol-test','small-test']}]);
        return JSON.stringify([{stage:2,model:mode==='bad'?'other':'small-test'}]);
      }
      return done(prompt);
    });
    ctx.options.pool.dispatch=async()=>({groups:[{...groups[0],claudeModel:'sonnet',codexModel:'group-test'}]});
    ctx.options.pool.background=async s=>({pin:s.id,models:mode==='absent'?[]:['sol-test','small-test'],selected:s.model,write:s.write});
    const p=ctx.params;
    p.stages[0].provider='claude';p.planner=0;
    p.stages[1].provider='codex';
    if(mode==='manual')p.stages[1].model='manual-test';
    else p.stages[1].auto=true;
    if(mode==='conflict'){
      p.stages[1].model='pinned';
      await assert.rejects(ctx.api.dispatch('background.start',p),/MODEL/);return;
    }
    await ctx.api.dispatch('background.start',p);
    const end=await ctx.wait();
    if(mode==='absent'){assert.equal(end.reason,'CATALOG');assert.equal(calls.length,0);return}
    if(mode==='bad'){assert.equal(end.reason,'MODEL');assert.equal(calls.length,1);return}
    assert.equal(end.state,'done',end.reason);
    if(mode==='assign')assert.deepEqual(calls.shift(),{selected:'sonnet',write:false});
    assert.deepEqual(calls,[{selected:'sonnet',write:true},{selected:mode==='assign'?'small-test':'manual-test',write:false}]);
    assert.match(end.plan,/sonnet/);
  });
}
