const {test}=require('node:test');const assert=require('node:assert/strict');
const {open,visible,groupA}=require('./region-harness.cjs');
const seed={selected:groupA,groups:[{id:groupA,name:'Working group',color:'mint',accountIds:['demo-1','demo-2'],active:null}]};
test('review: relay opens a bounded opaque modal outside card interaction and returns focus on Escape',async()=>{
 const o=await open(seed,{count:3,home:true,width:560,height:760});try{
 const f=o.frame;await f.locator('#more-tools').click();await f.locator('[data-tab="codex"]').click();const g=visible(f).locator(`[data-group-id="${groupA}"]`);await g.locator('.task-relay summary').click();
 assert.equal(await f.locator('dialog[open]').count(),1,'relay must open in the native top layer, not the group absolute layer');
 const d=f.locator('dialog[open]');await d.getByRole('textbox',{name:'Задание эстафеты',exact:true}).fill('Preserved draft');
 await o.page.keyboard.press('Escape');await f.locator('dialog[open]').waitFor({state:'detached'});await f.waitForFunction(()=>document.activeElement?.tagName==='SUMMARY',{},{timeout:2000});
 await visible(f).locator(`[data-group-id="${groupA}"] .task-relay summary`).click();assert.equal(await f.locator('dialog[open]').getByRole('textbox',{name:'Задание эстафеты',exact:true}).inputValue(),'Preserved draft');assert.deepEqual(o.errors,[]);
 }finally{await o.browser.close();}
});
test('review: group settings expose real controls without a nonfunctional orientation selector',async()=>{
 const o=await open(seed,{count:3});try{const f=o.frame;await visible(f).locator(`[data-group-id="${groupA}"] .group-settings`).click();assert.equal(await f.getByLabel('Направление группы',{exact:true}).count(),0,'unsupported orientation must not pretend to rearrange cells');assert.equal(await f.locator('dialog[open]').count(),1);assert.ok(await f.getByText('Очередь запуска и положение карточек на доске изменяются отдельно.',{exact:true}).isVisible());}finally{await o.browser.close();}
});
test('review: quota semantics and secondary account actions have explicit visible labels',async()=>{
 const o=await open(seed,{count:3});try{const f=o.frame,c=visible(f).locator('.account').first();assert.equal(await c.locator('.quota-caption').innerText(),'Осталось');assert.equal(await c.locator('.account-more > summary').innerText(),'Настройки аккаунта');assert.equal(await c.getByRole('button',{name:'Удалить аккаунт',exact:true}).isVisible(),false);await c.locator('.account-more > summary').click();assert.equal(await f.locator('dialog[open]').getByRole('button',{name:'Удалить аккаунт',exact:true}).isVisible(),true);assert.deepEqual(o.errors,[]);}finally{await o.browser.close();}
});
