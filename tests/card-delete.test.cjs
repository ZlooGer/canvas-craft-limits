const {test}=require('node:test');const assert=require('node:assert/strict');
const {open,visible,groupA,groupB}=require('./region-harness.cjs');
const seed={selected:groupA,groups:[{id:groupA,name:'Group A',color:'mint',accountIds:['demo-1','demo-2'],active:null},{id:groupB,name:'Group B',color:'rose',accountIds:['demo-1'],active:null}]};test('journal clear persists',async()=>{
 const o=await open(seed,{count:3});try{const f=o.frame;o.page.setDefaultTimeout(4000);
 await f.evaluate(()=>localStorage.setItem('design-error-journal-v1',JSON.stringify([{source:'Codex',account:'demo',code:'DEAD',at:10}])));
 await f.evaluate(()=>location.reload());await f.waitForFunction(()=>document.querySelector('#error-count')?.textContent==='1');
 await f.locator('#error-journal summary').click();await f.locator('#error-clear').click();
 await f.waitForFunction(()=>document.querySelector('#error-count')?.textContent==='0');
 assert.equal(await f.evaluate(()=>localStorage.getItem('design-error-journal-v1')),'[]');
 }finally{await o.browser.close()}
});
test('remove only one grouped instance',async()=>{
 const o=await open(seed,{count:3});try{const f=o.frame;o.page.setDefaultTimeout(6000);await f.locator('[data-tab="hermes"]').click();
 await visible(f).locator(`[data-source-group-id="${groupB}"] .account-more > summary`).click();
 await f.locator('dialog .delete-account').click();await f.locator('dialog .remove-confirmation button').first().click();
 await f.locator('dialog').waitFor({state:'detached'});
 assert.equal(await f.evaluate(()=>window.designCalls.some(c=>c.method==='profile.remove')),false);
 await visible(f).locator(`[data-source-group-id="${groupB}"]`).waitFor({state:'detached'});
 await f.evaluate(()=>location.reload());
 await f.locator('[data-tab="hermes"]').click();
 await visible(f).locator(`[data-source-group-id="${groupA}"][data-account-id="demo-1"]`).waitFor();
 assert.equal(await visible(f).locator('.account[data-account-id="demo-1"]').count(),1);
 }finally{await o.browser.close()}
});
