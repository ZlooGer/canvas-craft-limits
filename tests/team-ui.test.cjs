const {test}=require('node:test');
const assert=require('node:assert/strict');
const {open,visible,groupA,groupB}=require('./region-harness.cjs');
const groupC='33333333-3333-4333-8333-333333333333';
const seed={selected:groupB,groups:[groupA,groupB,groupC].map((id,i)=>({
  id,name:['Разработка','Оркестратор','Telegram'][i],color:'mint',accountIds:['demo-'+(1+i)],active:null,allowNewTasks:i===0
}))};
test('Hermes UI sends only permitted groups and the selected project to this launch',async()=>{
 const o=await open(seed,{count:3,home:true,width:560,height:830});
 try{
  const f=o.frame;
  o.page.setDefaultTimeout(4500);
  await f.evaluate(()=>{
   const base=window.CanvasTTYPlugin.service.request;
   window.CanvasTTYPlugin.service.request=async(...args)=>{
    if(args[1]==='coordinator.launch'){window.launch=args[2];return {created:true};}
    return base(...args);
   };
  });
  await f.locator('[data-tab="hermes"]').click();
  await visible(f).locator('[data-group-id="'+groupB+'"] .open-team').click();
  const d=f.locator('dialog[open]');
  assert.equal(await d.locator('.group-orchestration').count(),0);
  assert.match(await d.locator('h2').textContent(),/Оркестратор плагина/);
  const panel=d.locator('.team-picker');
  assert.equal(await panel.locator('input[type=checkbox]').count(),2);
  assert.ok(await panel.getByLabel(/Telegram/).isDisabled());
  await panel.getByLabel(/Разработка/).check();
  assert.ok(await panel.locator('button').isDisabled());
  await panel.getByLabel('Папка командного проекта').fill('D:\\Projects\\Studio');
  assert.equal(await panel.getByLabel('Одновременных исполнителей').inputValue(),'1');
  await o.page.screenshot({path:'.artifacts/team-preview.png',clip:{x:8,y:8,width:560,height:830}});
  await panel.locator('button').click();
  assert.deepEqual(await f.evaluate(()=>window.launch),{groupId:groupB,groupIds:[groupA],parallelism:1,cwd:'D:\\Projects\\Studio'});
  assert.deepEqual(o.errors,[]);
 }finally{await o.browser.close();}
});
