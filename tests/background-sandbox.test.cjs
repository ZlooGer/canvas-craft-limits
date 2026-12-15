const {test}=require('node:test');
const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const {readFileSync}=require('node:fs');
const {resolve}=require('node:path');

test('CanvasTTY sandbox: background launch validates consent and starts once without forms',async()=>{
 const root=process.env.PROXY_TEST_PLUGIN||resolve(__dirname,'..');
 const b=await chromium.launch({channel:process.env.TEST_BROWSER||'chrome',headless:true});
 try{
  const page=await b.newPage();page.setDefaultTimeout(4000);
  await page.route('**/*',r=>{
   const path=new URL(r.request().url()).pathname;
   if(path==='/background.js')return r.fulfill({body:readFileSync(resolve(root,'widget/background.js')),contentType:'application/javascript; charset=utf-8'});
   if(path==='/background.html')return r.fulfill({contentType:'text/html; charset=utf-8',body:`<!doctype html><meta charset="utf-8"><div id="panel"></div>
<script src="/background.js"></script><script>
window.calls=[];
window.AgentLimitsPanels={bind(){}};
const account={id:'fixture-account',name:'Fixture',status:'READY',routeTag:'fixture-proxy'};
const group={id:'fixture-group',name:'Fixture',accountIds:[account.id]};
let running=false;
window.AgentLimitsBackground({panel:document.querySelector('#panel'),groups:{selected:()=>group},accounts:()=>[account],displayName:a=>a.name,
 rpc:async(method,params)=>{
  if(method==='background.get')return {history:[],busy:running,id:running?'fixture-job':undefined,state:running?'running':undefined,done:0,total:1,index:0,length:0,start:0,end:0};
  if(method!=='background.start')throw Error('Unexpected mock RPC');
  window.calls.push({method,params});
  await new Promise(resolve=>{window.finishStart=()=>{running=true;resolve()}});
  return {id:'fixture-job'};
 }});
document.querySelector('details').open=true;
</script>`});
   return r.abort();
  });
  await page.setContent('<iframe sandbox="allow-scripts" width="850" height="1600" src="https://fixture.invalid/background.html"></iframe>');
  const f=page.frameLocator('iframe');
  const launch=f.getByRole('button',{name:'Запустить в фоне',exact:true});
  await launch.waitFor();
  const frame=await page.locator('iframe').elementHandle().then(el=>el.contentFrame());
  await frame.waitForFunction(()=>!document.querySelector('form button').disabled);
  assert.equal(await page.locator('iframe').getAttribute('sandbox'),'allow-scripts');
  const cwd=f.getByLabel('Корневая папка Git с первым коммитом');
  const task=f.getByLabel('Общая задача',{exact:true});
  const goal=f.getByLabel('Что сделать на этапе 1');
  const model=f.getByLabel('Модель этапа 1',{exact:true});
  const consent=f.getByLabel('Разрешаю выбранным исполнителям читать проект, задачу и отчёты предыдущих этапов. Журнал хранится локально.');
  await cwd.fill('C:/fixture/project');await task.fill('Fixture task');await goal.fill('Fixture stage');
  await launch.click();
  assert.equal(await frame.evaluate(()=>window.calls.length),0,'no consent: no background.start');
  await consent.check();
  for(const field of [cwd,task,goal]){
   const value=await field.inputValue();await field.fill('');
   await launch.click();
   assert.equal(await frame.evaluate(()=>window.calls.length),0,'required field: no background.start');
   assert.equal(await field.evaluate(el=>el.validity.valueMissing),true);
   await field.fill(value);
  }
  await model.fill('invalid model');await consent.check();await launch.click();
  assert.equal(await frame.evaluate(()=>window.calls.length),0,'invalid model: no background.start');
  assert.equal(await model.evaluate(el=>el.validity.patternMismatch),true);
  await model.fill('');await consent.check();
  await launch.dblclick();
  assert.equal(await frame.evaluate(()=>window.calls.length),1,'confirmed real double click: exactly one background.start');
  assert.equal(await launch.isDisabled(),true,'launch stays disabled while RPC is pending');
  assert.deepEqual(await frame.evaluate(()=>window.calls[0]),{method:'background.start',params:{
   cwd:'C:/fixture/project',task:'Fixture task',protected:true,confirm:true,groupId:'fixture-group',ids:['fixture-account'],planner:null,
   stages:[{id:'fixture-account',tag:'fixture-proxy',goal:'Fixture stage',provider:'codex',auto:false,model:'',expected:'',write:false}]
  }});
  await frame.evaluate(()=>window.finishStart());
  await f.getByRole('status').getByText('Работает · этап 1',{exact:false}).waitFor();
  assert.equal(await frame.evaluate(()=>window.calls.length),1,'completion does not repeat background.start');
 }finally{await b.close();}
});
