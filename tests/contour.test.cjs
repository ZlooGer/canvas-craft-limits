const {test}=require('node:test');
const assert=require('node:assert/strict');
const {open,visible,groupA,groupB}=require('./region-harness.cjs');
const groups=[{id:groupA,name:'Разработка',color:'mint',accountIds:['demo-1','demo-2','demo-3','demo-4','demo-5'],active:null,allowNewTasks:true},{id:groupB,name:'Telegram',color:'lavender',accountIds:['demo-6'],active:null}];
const cells=Object.fromEntries(groups.flatMap(g=>g.accountIds.map(id=>[g.id+'/'+id,Number(id.slice(-1))-1])));
cells['_/demo-7']=6;
test('continuous L contour, joined header and equal square pitches',async()=>{
 const o=await open({selected:groupA,groups,board:{cells}},{count:7,width:996,height:800,home:true,realistic:true});
 try {
  const f=o.frame;o.page.setDefaultTimeout(5000);
  await f.evaluate(()=>{
    const names=Array.from({length:7},(_,i)=>'Аккаунт '+(i+1));
    for(const [index,row] of window.designAccounts.entries()){
      if(index<2)row.bank={count:index?0:2,offer:'demo',dates:[]};
      row.email=names[index];row.name=names[index];row.active=false;row.status='active';
      row.fiveHourReset=Date.now()+1000*60*(10+index*12);row.weeklyReset=Date.now()+1000*60*60*(22+index*6);
    }
    document.dispatchEvent(new Event('visibilitychange'));
  });
  const a=visible(f).locator('.account[data-account-id="demo-1"]');
  await a.locator('.metric-reset').first().waitFor();
  await a.locator('.subscription-line').click();
  await f.locator('dialog[open] input[type=date]').fill('2027-01-21');
  await o.page.keyboard.press('Escape');
  await f.locator('dialog[open]').waitFor({state:'detached'});
  await o.page.mouse.move(3,3);await f.evaluate(()=>document.activeElement?.blur());
  await f.locator('.region-contour').first().waitFor();
  await o.page.screenshot({path:'.artifacts/layout.png',clip:{x:8,y:8,width:996,height:723}});
  assert.equal(await a.locator('.bank-row strong').innerText(),'2');
  await a.locator('.bank-row .redeem').click();
  await f.getByText('Использовать 1 сброс',{exact:true}).waitFor();
  await f.locator('dialog[open]').getByText('Отмена',{exact:true}).click();
  await f.locator('dialog[open]').waitFor({state:'detached'});
  assert.equal(await a.locator('.bank-row strong').innerText(),'2');
  await f.evaluate(()=>{window.CanvasTTYPlugin.request=async()=>({plugin:{version:'2.4.2',permissions:['desktop:embed']}});window.CanvasTTYPlugin.canvas={open:async id=>{window.openedCard=id}}});
  await f.getByText('Войти / добавить аккаунт',{exact:true}).first().click();
  assert.equal(await f.evaluate(()=>window.openedCard),'hermes-login');
  const facts=await visible(f).evaluate(section=>{
    const rects=[...section.querySelectorAll('.account[data-cell]')].map(e=>e.getBoundingClientRect());
    const groups=[...section.querySelectorAll('.account-group[data-region]')].map(e=>{
      const path=section.querySelector('.region-contour[data-region-group-id="'+e.dataset.groupId+'"]');
      const heading=e.querySelector('.group-heading'),r=heading.getBoundingClientRect();
      return {fill:getComputedStyle(path).fill,offset:Math.abs(r.top-path.getBoundingClientRect().top),border:getComputedStyle(heading).borderTopWidth,
        loops:path.getAttribute('d').split('Z').length-1,full:heading.querySelector('h2').scrollWidth<=heading.querySelector('h2').clientWidth+1};
    });
    return {gapX:rects[1].left-rects[0].right,gapY:rects[4].top-rects[0].bottom,groups};
  });
  console.log(facts);
  assert.ok(Math.abs(facts.gapX-facts.gapY)<1&&facts.gapX>24);
  for(const g of facts.groups)assert.ok(g.fill==='none'&&g.offset<1&&g.loops===1&&g.full&&g.border==='0px');
 }finally{await o.browser.close();}
});
