const {test}=require('node:test');
const assert=require('node:assert/strict');
const {open,visible,groupA,groupB}=require('./region-harness.cjs');
const seed={selected:groupA,groups:[{id:groupA,name:'Разработка',color:'mint',accountIds:['demo-1','demo-2'],active:null,allowNewTasks:true},{id:groupB,name:'Telegram',color:'lavender',accountIds:['demo-3'],active:null}]};
test('square cards, readable dates and separate team launch across widths',async()=>{
 const o=await open(seed,{width:950,height:900,count:4,home:true,realistic:true});
 try {
  o.page.setDefaultTimeout(5000);
  const f=o.frame;
  const a=visible(f).locator('.account[data-account-id="demo-1"]');
  await a.locator('.subscription-line').click();
  const dialog=f.locator('dialog[open]');
  await dialog.locator('input[type=date]').fill('2027-01-21');
  await o.page.keyboard.press('Escape');
  await dialog.waitFor({state:'detached'});
  assert.match(await a.locator('.subscription-line').textContent(),/21.01/);
  await f.evaluate(()=>{
    for(const [i,row] of window.designAccounts.entries()){
      row.fiveHourReset=Date.now()+1000*60*60*3;row.weeklyReset=Date.now()+1000*60*60*60;
      row.status=i===2?'LIMITED':'active';row.active=false;
    }
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await a.locator('.metric-reset').first().waitFor();
  await o.page.mouse.move(2,2);await f.evaluate(()=>document.activeElement?.blur());
  for(const width of [950,280,360,560,780,1100,1500]){
    await o.page.locator('iframe').evaluate((e,w)=>e.style.width=w+'px',width);
    await f.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
    const dims=await visible(f).locator('.account[data-cell]').evaluateAll(nodes=>nodes.map(el=>{
      const r=el.getBoundingClientRect();
      return [r.width,r.height,el.clientHeight,el.scrollHeight,el.scrollWidth-el.clientWidth];
    }));
    if([950,280,780].includes(width))await o.page.screenshot({path:'.artifacts/cards-'+width+'.png',clip:{x:8,y:8,width,height:width===950?518:790}});
    for(const [w,h,c,s,d] of dims){
      assert.ok(Math.abs(w-h)<1&&s-c<=2&&d<=2,JSON.stringify({width,dims}));
    }
    assert.ok(await visible(f).locator('.group-heading').first().evaluate(h=>[...h.querySelectorAll('button:not(.group-rename)')].every(b=>b.getBoundingClientRect().bottom<=h.getBoundingClientRect().bottom)));
  }
  await visible(f).locator('.group-settings').first().click();
  assert.equal(await dialog.locator('.team-picker').count(),0);
  assert.equal(await dialog.getByLabel('ID согласованной задачи').isVisible(),false);
  await o.page.screenshot({path:'.artifacts/settings.png',clip:{x:414,y:8,width:690,height:900}});
  await o.page.keyboard.press('Escape');await dialog.waitFor({state:'detached'});
  assert.deepEqual(o.errors,[]);
 }finally{await o.browser.close();}
});
