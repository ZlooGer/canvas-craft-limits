const {test}=require('node:test');const assert=require('node:assert/strict');
const {open,visible,groupA,groupB}=require('./region-harness.cjs');
const seed={selected:groupA,groups:[{id:groupA,name:'Group A',color:'mint',accountIds:['demo-1','demo-2'],active:null},{id:groupB,name:'Group B',color:'rose',accountIds:['demo-1'],active:null}]};
const close=async o=>{await o.page.keyboard.press('Escape');await o.frame.locator('dialog').waitFor({state:'detached'});await o.frame.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));};
test('review lifecycle: account settings return focus to the exact duplicate instance and group keyboard rename returns to heading',{timeout:20000},async()=>{
 const o=await open(seed,{count:3});try{const f=o.frame;await visible(f).locator(`.account[data-source-group-id="${groupB}"] .account-more > summary`).click();await close(o);
 assert.equal(await f.evaluate(()=>document.activeElement?.closest('.account')?.dataset.sourceGroupId),groupB,'return to the same group instance, not the first matching account');
 const heading=visible(f).locator(`[data-group-id="${groupB}"] .group-heading h2`);await heading.focus();await o.page.keyboard.press('Enter');await f.locator('dialog[open]').waitFor();await close(o);assert.equal(await f.evaluate(()=>document.activeElement?.matches('.group-heading h2')),true);
 }finally{await o.browser.close();}
});
test('review lifecycle: late account removal cannot close a different settings sheet',{timeout:20000},async()=>{
 const o=await open(seed,{count:3});try{const f=o.frame;await f.evaluate(()=>{const base=window.CanvasTTYPlugin.service.request;window.CanvasTTYPlugin.service.request=(service,method,params)=>method==='profile.remove'?new Promise(resolve=>{window.finishSyntheticRemoval=()=>resolve({ok:true});}):base(service,method,params);});
 await visible(f).locator('.account[data-account-id="demo-2"] .account-more > summary').click();await f.locator('dialog[open]').getByRole('button',{name:'Удалить аккаунт',exact:true}).click();await f.locator('dialog[open]').getByRole('button',{name:'Подтвердить удаление',exact:true}).click();await close(o);
 await visible(f).locator(`[data-group-id="${groupB}"] .group-settings`).click();await f.locator('dialog[open]').waitFor();await f.evaluate(()=>window.finishSyntheticRemoval());await f.waitForFunction(()=>document.querySelector('[data-field="action"]')?.textContent.includes('удалён'));await f.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));assert.equal(await f.locator('dialog[open]').count(),1,'late completion must leave the new sheet open');
 }finally{await o.browser.close();}
});
test('review lifecycle: independent terminal stays disabled during pending launch and after readiness is lost',{timeout:20000},async()=>{
 const o=await open(seed,{count:3});try{const f=o.frame;await f.locator('#more-tools').click();await f.locator('[data-tab="codex"]').click();await visible(f).locator('.independent-terminal > summary').click();const d=f.locator('dialog[open]');await d.getByLabel('Рабочая папка нового терминала',{exact:true}).fill('C:/synthetic/review');
 await f.evaluate(()=>{const base=window.CanvasTTYPlugin.service.request;window.CanvasTTYPlugin.service.request=(service,method,params)=>method==='terminal.launch'?new Promise(resolve=>{window.finishSyntheticLaunch=()=>resolve({created:true,sessionId:'synthetic-only'});}):base(service,method,params);});const submit=d.getByRole('button',{name:'Открыть терминал Codex',exact:true});await submit.click();await d.getByLabel('Название нового терминала',{exact:true}).fill('New synthetic title');assert.equal(await submit.isDisabled(),true,'editing fields must not re-enable a pending launch');
 await f.evaluate(()=>{window.designAccounts.forEach(row=>row.active=false);document.dispatchEvent(new Event('visibilitychange'));});await f.waitForFunction(()=>window.designCalls.filter(c=>c.method==='usage.get').length>0);await f.evaluate(()=>window.finishSyntheticLaunch());await f.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));assert.equal(await submit.isDisabled(),true,'completion must re-evaluate current account readiness');assert.deepEqual(o.errors,[]);
 }finally{await o.browser.close();}
});
