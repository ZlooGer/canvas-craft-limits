const test=require('node:test');
const assert=require('node:assert/strict');
const {open,visible,groupA,groupB}=require('./region-harness.cjs');
test('Codex reserves space for the relay before measuring group outlines',async()=>{
 const groups=[{id:groupA,name:'First',accountIds:['demo-1','demo-2'],color:'mint',active:null},
   {id:groupB,name:'Second',accountIds:['demo-3'],color:'sand',active:null}];
 const o=await open({selected:groupA,groups},{count:4,width:980,height:850,home:true});
 try {
   const f=o.frame;o.page.setDefaultTimeout(5000);
   await f.locator('#more-tools').click();await f.locator('[data-tab=codex]').click();
   await visible(f).locator('.account-group[data-region] .task-relay').first().waitFor();
   const check=async()=>{
     const rects=await visible(f).evaluate(section=>[...section.querySelectorAll('.region-contour')].map(path=>{
       const bounds=path.getBoundingClientRect();
       const cards=[...section.querySelectorAll('.account[data-source-group-id="'+path.dataset.regionGroupId+'"]')].map(el=>el.getBoundingClientRect());
       return [Math.min(...cards.map(r=>r.left))-bounds.left,bounds.right-Math.max(...cards.map(r=>r.right)),bounds.bottom-Math.max(...cards.map(r=>r.bottom))];
     }));
     assert.equal(rects.length,2);
     for(const side of rects.flat())assert.ok(Math.abs(side-9)<1,JSON.stringify(rects));
   };
   await check();
   await visible(f).locator('.account-group[data-region] .task-relay > summary').first().click();
   await f.locator('dialog[open]').waitFor();
   await o.page.keyboard.press('Escape');
   await f.locator('dialog[open]').waitFor({state:'detached'});
   await check();
   assert.deepEqual(o.errors,[]);
 }finally{await o.browser.close();}
});
