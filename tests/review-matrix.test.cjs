const {test}=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs');const path=require('node:path');
const {open,visible,groupA,groupB}=require('./region-harness.cjs');
const base={selected:groupA,groups:[{id:groupA,name:'A long descriptive group name for review',color:'mint',accountIds:['demo-1','demo-2'],active:null},{id:groupB,name:'Empty group',color:'rose',accountIds:[],active:null}]};
const reports=[];
// Each browser.newPage call creates an isolated context. Reuse the process across sizes.
async function matrixBrowser(t){
 const browser=await require('playwright').chromium.launch({headless:true,channel:process.env.TEST_BROWSER||'chrome'});
 t.after(()=>browser.close());
 return browser;
}
async function bounds(frame){return frame.evaluate(()=>({overflow:document.documentElement.scrollWidth>innerWidth+1,dialogs:[...document.querySelectorAll('dialog[open]')].map(e=>{const r=e.getBoundingClientRect(),s=getComputedStyle(e);return {left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:innerWidth,height:innerHeight,bg:s.backgroundColor,scroll:e.scrollHeight>e.clientHeight};})}));}
function valid(b,label){assert.equal(b.overflow,false,label+' horizontal overflow');for(const d of b.dialogs){assert.ok(d.left>=-1&&d.right<=d.width+1&&d.top>=-1&&d.bottom<=d.height+1,label+' dialog viewport bounds');assert.ok(!d.bg.endsWith(', 0)'),label+' opaque dialog');}}
test('review acceptance: 5 widths x 3 scales x 2 languages, modal groups and relay, no horizontal overflow', {timeout:180000}, async t=>{
 const browser=await matrixBrowser(t);
 for(const width of [280,360,560,880,1100])for(const scale of [.8,1,1.25])for(const locale of ['ru','en']){
  const o=await open(base,{browser,count:3,home:true,width,height:760,scale,locale,realistic:true});try{
   const f=o.frame;valid(await bounds(f),`${width}/${scale}/${locale}/main`);
   assert.equal(await visible(f).locator('.quota-caption').first().innerText(),locale==='ru'?'Осталось':'Remaining');
   await visible(f).locator(`[data-group-id="${groupA}"] .group-settings`).click();await f.locator('dialog[open]').waitFor();valid(await bounds(f),'settings');
   assert.equal(await f.locator('dialog[open] select').count(),3,'group route, task coordinator and color controls');
   await o.page.keyboard.press('Escape');await f.locator('dialog[open]').waitFor({state:'detached'});
   await f.locator('#more-tools').click();await f.locator('[data-tab="codex"]').click();await visible(f).locator('.task-relay summary').first().waitFor();
   await visible(f).locator(`[data-group-id="${groupA}"] .task-relay summary`).click();await f.locator('dialog[open]').waitFor();valid(await bounds(f),'relay');
   assert.equal(await f.locator('dialog[open] textarea').count(),2);await o.page.keyboard.press('Escape');await f.locator('dialog[open]').waitFor({state:'detached'});
   assert.deepEqual(o.errors,[]);reports.push({width,scale,locale,passed:true});
  }finally{await o.page.close();}
 }
 fs.mkdirSync(path.join(__dirname,'../.artifacts/github-review-ui'),{recursive:true});fs.writeFileSync(path.join(__dirname,'../.artifacts/github-review-ui/matrix-result.json'),JSON.stringify(reports,null,2));
});
test('review acceptance: empty, one, multiple accounts; loading/error and long names remain readable',{timeout:90000},async t=>{
 const browser=await matrixBrowser(t);
 for(const count of [0,1,3])for(const status of ['ok','loading','failed']){const seed={selected:null,groups:[]};const o=await open(seed,{browser,count,status,home:true,width:360,locale:'en',realistic:true});try{const f=o.frame;assert.equal(await visible(f).locator('.account').count(),count);valid(await bounds(f),'edge state');assert.deepEqual(o.errors,[]);if(!count)assert.ok(await visible(f).locator('.empty-state').isVisible());}finally{await o.page.close();}}
});
test('review acceptance: group color/name/membership/priority survives reload; modal draft preserves focus and destructive action cancels',{timeout:30000},async()=>{
 const o=await open(base,{count:3});try{const f=o.frame;await visible(f).locator(`[data-group-id="${groupA}"] .group-settings`).click();const d=f.locator('dialog[open]');const name=d.getByLabel('Новое название группы',{exact:true});await name.fill('Reviewed group');await f.evaluate(async()=>{window.designAccounts[0].name='Updated synthetic name';document.dispatchEvent(new Event('visibilitychange'));});await o.page.keyboard.type(' draft');assert.equal(await name.inputValue(),'Reviewed group draft');
 await d.getByLabel('Цвет группы',{exact:true}).selectOption('sand');await d.getByRole('button',{name:'Сохранить оформление',exact:true}).click();await f.waitForFunction(()=>document.querySelector('[data-field="accounts"]')?.getAttribute('aria-busy')!=='true');
 await d.locator('ol li').nth(1).getByRole('button',{name:'Выше в группе',exact:true}).click();await f.waitForFunction(()=>document.querySelector('[data-field="accounts"]')?.getAttribute('aria-busy')!=='true');
 await d.locator('fieldset input[value="demo-3"]').check();await d.getByRole('button',{name:'Сохранить состав',exact:true}).click();await f.waitForFunction(()=>document.querySelector('[data-field="accounts"]')?.getAttribute('aria-busy')!=='true');
 await o.page.keyboard.press('Escape');await f.locator('dialog').waitFor({state:'detached'});let s=await o.stores.get('hermes-usage').get();assert.equal(s.groups[0].name,'Reviewed group draft');assert.equal(s.groups[0].color,'sand');assert.deepEqual(s.groups[0].accountIds,['demo-2','demo-1','demo-3']);
 const pointerCard=visible(f).locator(`.account[data-account-id="demo-2"][data-source-group-id="${groupA}"]`),rect=await pointerCard.boundingBox(),beforeCells={...s.board.cells};
 await o.page.mouse.move(rect.x+rect.width/2,rect.y+rect.height/2);await o.page.mouse.down();await o.page.mouse.move(rect.x+rect.width/2,rect.y+rect.height*1.6+24,{steps:8});await o.page.keyboard.press('Escape');await o.page.mouse.up();assert.deepEqual((await o.stores.get('hermes-usage').get()).board.cells,beforeCells,'Escape cancels the real pointer gesture');
 await o.page.mouse.move(rect.x+rect.width/2,rect.y+rect.height/2);await o.page.mouse.down();await o.page.mouse.move(rect.x+rect.width/2,rect.y+rect.height*1.6+24,{steps:8});await o.page.mouse.up();await visible(f).locator('.account[data-account-id="demo-2"][data-source-group-id=""]').waitFor();
 assert.deepEqual((await o.stores.get('hermes-usage').get()).groups[0].accountIds,['demo-1','demo-3'],'a separate completed gesture detaches only the source');
 await f.goto(f.url());await visible(f).locator('.account').first().waitFor();await visible(f).locator(`[data-group-id="${groupA}"] .group-settings`).waitFor();s=await o.stores.get('hermes-usage').get();assert.equal(s.groups[0].color,'sand');
 await visible(f).locator('.account').first().locator('.account-more > summary').click();await f.locator('dialog[open]').getByRole('button',{name:'Удалить аккаунт',exact:true}).click();assert.ok(await f.getByRole('button',{name:'Подтвердить удаление',exact:true}).isVisible());await f.getByRole('button',{name:'Отмена',exact:true}).click();assert.equal(await f.getByRole('button',{name:'Подтвердить удаление',exact:true}).count(),0);assert.deepEqual(o.errors,[]);
 }finally{await o.browser.close();}
});
