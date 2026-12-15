const test=require('node:test');
const assert=require('node:assert/strict');
const {open,visible,card,groupA,groupB}=require('./region-harness.cjs');
const groups=[
 {id:groupA,name:'Разработка',color:'mint',accountIds:['demo-1','demo-2','demo-3','demo-4','demo-5'],active:null},
 {id:groupB,name:'Группа 1',color:'sand',accountIds:['demo-1','demo-2'],active:null}
];
const cells=Object.fromEntries(groups.flatMap(g=>g.accountIds.map((id,i)=>[g.id+'/'+id,(g.id===groupA?0:5)+i])));
for(const scale of [.72,1])test('stable headings during repeated clicks, drag, cancel and drop at scale '+scale,async()=>{
 const o=await open({selected:groupA,groups,board:{cells}},{count:5,width:1200,height:840,scale,home:true,realistic:true});
 try {
   const f=o.frame,m=o.page.mouse;
   o.page.setDefaultTimeout(5000);
   const read=()=>visible(f).evaluate(p=>[...p.querySelectorAll('.account-group[data-region]')].map(c=>{
     const h=c.querySelector('h2');
     const buttons=[...c.querySelectorAll('.group-launch-actions button')];
     return {width:c.offsetWidth,left:c.offsetLeft,top:c.offsetTop,title:h.offsetWidth,full:h.scrollWidth<=h.clientWidth+1,
       buttons:buttons.map(b=>[b.offsetLeft,b.offsetWidth,b.querySelector('svg').getBoundingClientRect().width,!!b.title,!!b.ariaLabel]),
       path:p.querySelector('[data-region-group-id="'+c.dataset.groupId+'"]').getAttribute('d')};
   }));
   const source=card(f,'demo-3',groupA);
   const first=await read();
   assert.equal(first.length,2);
   const rect=await source.boundingBox(),x=rect.x+rect.width/2,y=rect.y+rect.height/2;
   const lower=await card(f,'demo-1',groupB).boundingBox();
   const pitch=lower.y-rect.y;
   const samples=[];
   for(let i=0;i<10;i++){
     await m.click(x,y);
     samples.push((await read()).map(h=>h.width));
   }
   console.log('group widths after clicks',samples);
   assert.deepEqual(await read(),first);
   assert.ok(first.every(g=>g.full&&g.buttons.length===2&&g.buttons.every(b=>b[1]===22&&b[2]>0&&b[3]&&b[4])));
   await m.move(x,y);await m.down();
   for(const direction of [1,-.28,1,-.25,1]){
     await m.move(x,y+direction*pitch,{steps:10});
     assert.deepEqual(await read(),first);
   }
   await o.page.keyboard.press('Escape');await m.up();
   assert.deepEqual(await read(),first);
   const store=o.stores.get('hermes-usage');
   assert.deepEqual((await store.get()).board.cells,cells);
   await o.page.mouse.move(2,2);
   if(scale===.72)await o.page.screenshot({path:'.artifacts/clicks.png',clip:{x:8,y:8,width:864,height:571}});
   await m.move(x,y);await m.down();await m.move(x,y+pitch,{steps:12});await m.up();
   await card(f,'demo-3').waitFor();
   const after=await store.get();
   assert.equal(after.board.cells['_/demo-3'],7);
   assert.deepEqual(after.groups[1].accountIds,groups[1].accountIds);
   for(const [key,value] of Object.entries(cells))if(!key.endsWith('/demo-3'))assert.equal(after.board.cells[key],value);
   assert.deepEqual(o.errors,[]);
 }finally{await o.browser.close();}
});
