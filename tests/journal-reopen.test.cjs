const {test}=require('node:test');
const assert=require('node:assert/strict');
const {open}=require('./region-harness.cjs');

test('cleared errors stay gone after reopening, a newer error still appears',async t=>{
  const {frame:f,page,browser}=await open(undefined,{count:2});
  t.after(()=>browser.close());
  page.setDefaultTimeout(6000);
  const emit=at=>f.evaluate(time=>{
    Object.assign(window.designAccounts[0],{status:'DEAD',checkedAt:time});
    document.dispatchEvent(new Event('visibilitychange'));
  },at);
  const count=n=>f.waitForFunction(value=>document.querySelector('#error-count')?.textContent===String(value),n);
  await emit(10);
  await count(1);
  await f.locator('#error-journal summary').click();
  await f.locator('#error-clear').click();
  await count(0);
  await f.evaluate(()=>location.reload());
  await f.locator('.account').first().waitFor();
  await f.waitForFunction(()=>window.designCalls.some(c=>c.method==='usage.get'));
  await emit(10);
  await f.waitForFunction(()=>document.querySelector('.account-state[data-status="DEAD"]'));
  await count(0);
  const key='design-error-journal-v1';
  assert.equal(await f.evaluate(k=>localStorage.getItem(k),key),'[]');
  const next=Date.now()+1000;
  await emit(next);
  await count(1);
  await f.waitForFunction(k=>JSON.parse(localStorage.getItem(k)).length===1,key);
  const entries=await f.evaluate(k=>JSON.parse(localStorage.getItem(k)),key);
  assert.deepEqual(entries.map(row=>row.at),[next]);
});
