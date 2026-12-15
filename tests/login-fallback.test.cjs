const test=require('node:test');
const assert=require('node:assert/strict');
const {open}=require('./region-harness.cjs');
test('old manifest avoids unknown canvas request and stale renderer opens the same proxy form', async()=>{
 const o=await open(undefined,{count:2,width:880,height:720,home:true});
 try {
   const f=o.frame;
   o.page.setDefaultTimeout(5000);
   await f.evaluate(()=>{
     const host=window.CanvasTTYPlugin;
     window.openCount=0;window.routeTests=[];
     host.request=async()=>({plugin:{version:window.registered?'2.4.2':'2.3.0',permissions:['desktop:embed']}});
     host.canvas={open:async()=>{window.openCount++;throw Error('Plugin requested an unknown canvas contribution.')}};
     const orig=host.service.request;
     host.service.request=async(s,m,p)=>{
       if(m==='login.test'){window.routeTests.push(p.route.scheme);return {ok:true};}
       return orig(s,m,p);
     };
   });
   for(const count of [0,1]){
     await f.getByText('Войти / добавить аккаунт',{exact:true}).first().click();
     const d=f.locator('#hermes-login-host dialog[open]');
     await d.waitFor();
     assert.equal(await f.evaluate(()=>window.openCount),count);
     await d.locator('#scheme').selectOption('socks5');
     await d.locator('#server').fill('proxy.example.com');
     await d.locator('#port').fill('1234');
     await d.locator('#user').fill('sample');
     await d.locator('#secret').fill('fixture');
     await d.locator('#test').click();
     await d.getByText('Прокси отвечает.',{exact:false}).waitFor();
     await d.locator('.close').click();
     await d.waitFor({state:'detached'});
     await f.evaluate(()=>window.registered=true);
   }
   assert.deepEqual(await f.evaluate(()=>window.routeTests),['socks5','socks5']);
   assert.deepEqual(o.errors,[]);
 }finally{await o.browser.close();}
});
