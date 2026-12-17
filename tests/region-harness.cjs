const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const {chromium}=require('playwright');
async function open(seed={selected:null,groups:[]},options={}) {
 const {createGroups}=await import('../service/groups.mjs');
 const count=options.count??6;
 const dir=await fs.mkdtemp(join(__dirname,'../.artifacts/region-fixture-')); const stores=new Map(),files=new Map(),inventory=Array.from({length:count},(_,i)=>'demo-'+(i+1));let fail=false;
 const browser=options.browser||await chromium.launch({headless:true,channel:process.env.TEST_BROWSER||'chrome'});
 const page=await browser.newPage({viewport:{width:1700,height:1500},hasTouch:true,deviceScaleFactor:options.dpr||1}); const errors=[],network=[];page.on('pageerror',e=>errors.push(e.message));
 await page.exposeBinding('regionRpc',async(_,{service,method,params})=>{
  if(!stores.has(service)){const file=join(dir,service+'.json');await fs.writeFile(file,JSON.stringify(seed));files.set(service,file);stores.set(service,createGroups(file,()=>inventory));}
  if(fail&&method!=='group.get')throw Error('Synthetic save refusal');
  return stores.get(service).dispatch(method,params);
 });
 await page.addInitScript({path:join(__dirname,'design-fixture.js')});
 await page.addInitScript(({locale,status})=>{
  const request=window.CanvasTTYPlugin.request;
  if(locale)window.CanvasTTYPlugin.request=async(method,...args)=>method==='host.getContext'?{appearance:{locale},contribution:{kind:'home-widget'}}:request(method,...args);
  if(status){const base=window.CanvasTTYPlugin.service.request;window.CanvasTTYPlugin.service.request=async(...args)=>{const result=await base(...args);return args[1].startsWith('usage.')?{...result,status}:result;};}
 },{locale:options.locale,status:options.status});
 await page.addInitScript(({count,realistic,home})=>{
  window.designAccounts.splice(count);
  if(realistic)window.designAccounts.forEach(row=>Object.assign(row,{name:row.email,status:'active',reset:'сб 15:46'}));
  const request=window.CanvasTTYPlugin.service.request;
  window.CanvasTTYPlugin.service.request=async(...args)=>{const value=await request(...args);return realistic&&args[1].startsWith('usage.')?{...value,model:'gpt-6.1-sol'}:value;};
  if(home){const getContext=window.CanvasTTYPlugin.request;window.CanvasTTYPlugin.request=async method=>{if(method==='host.getContext'){const context=await getContext(method);return {...context,contribution:{kind:'home-widget'}};}throw Error('Synthetic host boundary');};}
 },{count,realistic:options.realistic,home:options.home});
 await page.addInitScript(()=>{const base=window.CanvasTTYPlugin.service.request;window.CanvasTTYPlugin.service.request=async(service,method,params={})=>{if(method.startsWith('group.')){window.designCalls.push({service,method,params});const value=await window.regionRpc({service,method,params});if(method==='group.get')window.regionGroupReadResponses=(window.regionGroupReadResponses||0)+1;return value;}return base(service,method,params);};});
 await page.route('**/*',route=>{
  const url=route.request().url();if(url==='canvastty-plugin://host/sdk.js')return route.fulfill({contentType:'text/javascript',body:''});if(!url.startsWith('https://region.test/')){network.push(url);return route.abort();}
  const name=new URL(url).pathname.split('/').pop();
  if(name==='outer.html')return route.fulfill({contentType:'text/html',body:`<iframe style="width:${options.width||1580}px;height:${options.height||1200}px;transform:scale(${options.scale||1});transform-origin:top left;border:0" src="index.html"></iframe>`});
  if(!/^[\w.-]+$/.test(name))return route.abort();
  try{return route.fulfill({contentType:name.endsWith('.html')?'text/html':name.endsWith('.css')?'text/css':'text/javascript',body:readFileSync(join(__dirname,'../widget',name))});}catch{return route.fulfill({body:''});}
 });
 await page.goto('https://region.test/outer.html');const frame=page.frames().find(f=>f.url().endsWith('/index.html'));
 if(count)await frame.locator('.account').first().waitFor();
 await frame.waitForFunction(expected=>{
  const panel=document.querySelector('#panels > section:not([hidden])'),board=panel?.querySelector('[data-field="accounts"]');
  return board&&(window.regionGroupReadResponses||0)>=2&&board.getAttribute('aria-busy')!=='true'&&
    expected.every(([groupId,accountId])=>[...board.querySelectorAll('.account')].some(card=>card.dataset.sourceGroupId===groupId&&card.dataset.accountId===accountId&&card.getClientRects().length));
 },seed.groups.flatMap(group=>group.accountIds.map(accountId=>[group.id,accountId])));
 return {browser,page,frame,errors,network,stores,files,inventory,fail:()=>{fail=true;}};
}
const visible=f=>f.locator('#panels > section:visible');
const card=(f,id,group='')=>visible(f).locator(`.account[data-account-id="${id}"][data-source-group-id="${group}"]`);
async function drag(page,source,target,axis='horizontal',side='after') {
 await source.locator('.group-drag').waitFor({state:'visible'});const a=await source.locator('.group-drag').boundingBox();assert.ok(a);
 const b=await target.boundingBox();const end=axis==='horizontal'?{x:side==='after'?b.x+b.width-3:b.x+3,y:b.y+b.height/2}:{x:b.x+b.width/2,y:side==='after'?b.y+b.height-3:b.y+3};
 await page.mouse.move(a.x+a.width/2,a.y+a.height/2);await page.mouse.down();await page.mouse.move(end.x,end.y,{steps:10});return end;
}
const groupA='11111111-1111-4111-8111-111111111111';
const groupB='22222222-2222-4222-8222-222222222222';
module.exports={open,visible,card,drag,groupA,groupB};
