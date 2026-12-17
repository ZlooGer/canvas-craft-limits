import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {resolve,join} from 'node:path';
import {createCodexPool} from '../service/codex.mjs';
import {command} from '../service/background-cli.mjs';
import {open,visible,groupA,groupB} from './region-harness.cjs';

test('model settings stay in their group and new sessions pin the original choice',async t=>{
  const folder=await mkdtemp(resolve('.artifacts/group-model-'));
  t.after(()=>rm(folder,{recursive:true,force:true}));
  const pool=createCodexPool({root:join(folder,'profiles'),defaultHome:folder,
    probe:async()=>({status:'READY',email:'one@example.invalid',fiveHour:1,weekly:3,
      models:['gpt-6.1-sol','bad choice','gpt-6.1-sol','--param']})});
  const snapshot=await pool.refresh();
  assert.deepEqual(snapshot.accounts[0].models,['gpt-6.1-sol']);
  const a=await pool.dispatch('group.add',{name:'A'}),b=await pool.dispatch('group.add',{name:'B'});
  const set=(groupId,codexModel)=>pool.dispatch('group.update',{groupId,accountIds:['default'],codexModel});
  await set(a.id,'gpt-6.1-sol');await set(b.id,'other');
  for(const name of ['--model','a b','a\n','a'.repeat(97)])await assert.rejects(set(a.id,name));
  const params={sessionId:randomUUID(),provider:'codex',cwd:folder,kind:'codex-account',
    options:{accountId:'default',groupId:a.id},env:{CODEX_HOME:folder},command:join(folder,'codex.exe'),args:['resume']};
  const call=method=>pool.dispatch('canvastty.environment.'+method,params);
  params.ref=(await call('prepare')).ref;
  await set(a.id,'');
  assert.deepEqual((await call('wrap')).args,['--model','gpt-6.1-sol','resume']);
  const groups=(await pool.dispatch('group.get')).groups;
  assert.equal(groups[0].codexModel,undefined);assert.equal(groups[1].codexModel,'other');
  params.args=['--model','other'];assert.ok((await call('wrap')).refuse);
  assert.deepEqual(command('claude','claude',false,'sonnet').slice(0,4),['claude','-p','--model','sonnet']);
});
const groups=[{id:groupA,name:'First',accountIds:['demo-1','demo-2'],color:'mint',active:null},
  {id:groupB,name:'Second',accountIds:['demo-3'],color:'sand',active:null}];
test('group UI, shared Hermes cards, one rename entry, model delegation and manual override',async t=>{
  const o=await open({selected:groupA,groups},{count:4,width:980,height:850,home:true});
  t.after(()=>o.browser.close());
  const f=o.frame;o.page.setDefaultTimeout(5000);
  assert.equal(await f.locator('.name-action,.group-rename').count(),0);
  const title=visible(f).locator('.account-header h2').first();
  const original=await title.innerText();
  await title.dblclick();await f.locator('.account-name-input').fill('Edited');await o.page.keyboard.press('Enter');
  assert.equal(await title.innerText(),'Edited');
  await title.dblclick();await f.locator('.account-name-input').fill('');await o.page.keyboard.press('Enter');
  assert.equal(await title.innerText(),original);
  await f.evaluate(()=>{
    const service=window.CanvasTTYPlugin.service,base=service.request;
    window.shared=[{id:'xxxxxx',email:window.designAccounts[0].email.toUpperCase()},{id:'yyyyyy',email:'shared@example.invalid',routeTag:'abc123ef'}];
    service.request=async(s,m,p)=>{
      if(m==='accounts.shared')return {accounts:window.shared};
      if(m==='background.get')return {history:[]};
      if(m==='background.start'){window.plan=p;return {id:'demo'}}
      const v=await base(s,m,p);
      if(s==='codex-usage'&&m.startsWith('usage.'))v.accounts.forEach(a=>Object.assign(a,{models:['sol-test','small-test'],routeTag:'abc123ef'}));
      return v;
    };
  });
  await f.locator('#more-tools').click();await f.locator('[data-tab=codex]').click();
  await f.locator('.shared-match').first().waitFor();
  assert.equal(await f.locator('.shared-grid article').count(),1);
  assert.match(await f.locator('.shared-grid').innerText(),/shared@example.invalid/);
  const settings=visible(f).locator('.group-settings').first();
  await settings.click();
  const field=f.getByLabel('Модель группы Codex');
  await field.fill('gpt-6.1-sol');
  await f.getByLabel('Модель группы Claude Code').fill('sonnet');
  await f.getByText('Сохранить модели',{exact:true}).click();
  await f.locator('.group-models [role=status]').filter({hasText:'Сохранено'}).waitFor();
  await o.page.keyboard.press('Escape');await f.locator('dialog[open]').waitFor({state:'detached'});
  await settings.click();assert.equal(await field.inputValue(),'gpt-6.1-sol');
  await o.page.keyboard.press('Escape');await f.locator('dialog[open]').waitFor({state:'detached'});
  await f.locator('.background-task summary').click();
  const panel=f.locator('.background-task');
  const lead=panel.getByLabel('Модель этапа 1');
  await lead.waitFor();assert.match(await lead.getAttribute('placeholder'),/gpt-6.1-sol/);
  await panel.getByLabel('Исполнитель 2').selectOption('claude');
  assert.match(await panel.getByLabel('Модель этапа 2').getAttribute('placeholder'),/sonnet/);
  await lead.fill('sol-test');
  await panel.getByLabel('Оркестратор моделей').selectOption('0');
  assert.equal(await panel.getByLabel('Модель этапа 2').isVisible(),false);
  await panel.getByLabel('Корневая папка Git').fill('C:\\fixture');
  await panel.getByLabel('Общая задача').fill('Task');
  for(let n=1;n<3;n++)await panel.getByLabel('Что сделать на этапе '+n).fill('Goal '+n);
  await panel.getByLabel('Разрешаю выбранным').check();
  await panel.getByRole('button',{name:'Запустить в фоне',exact:true}).click();
  const plan=await f.evaluate(()=>window.plan);
  assert.equal(plan.planner,0);assert.equal(plan.stages[0].model,'sol-test');
  assert.equal(plan.stages[1].auto,true);assert.equal(plan.stages[1].model,'');
  assert.deepEqual(o.errors,[]);
});
test('Hermes account inventory distinguishes OAuth and does not expose auth data',async()=>{
  const {parseOrder}=await import('../service/hermes.mjs');
  const list=parseOrder('openai-codex (2 credentials):\n #1 Test oauth id=aaa111 priority=0 active\n #2 Other api-key id=bbb222 priority=1 active');
  assert.equal(list.get('aaa111').oauth,true);
  assert.equal(list.get('bbb222').oauth,false);
  assert.deepEqual(Object.keys(list.get('aaa111')),['id','label','position','status']);
});
