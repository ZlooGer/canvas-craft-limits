const {test}=require('node:test');
const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const {readFileSync}=require('node:fs');
const {resolve}=require('node:path');
test('CanvasTTY sandbox: checked proxy starts login once',async()=>{
 const root=process.env.PROXY_TEST_PLUGIN||resolve(__dirname,'..');
 const b=await chromium.launch({channel:process.env.TEST_BROWSER||'chrome',headless:true});
 try{
  const page=await b.newPage();page.setDefaultTimeout(4000);
  await page.route('**/*',r=>{
   const path=new URL(r.request().url()).pathname;
   if(!['/login.html','/login.js','/login.css'].includes(path))return r.abort();
   return r.fulfill({body:readFileSync(resolve(root,'widget',path.slice(1))),contentType:path.endsWith('html')?'text/html; charset=utf-8':path.endsWith('js')?'application/javascript; charset=utf-8':'text/css'});
  });
  await page.addInitScript(()=>{window.calls=[];window.CanvasTTYPlugin={service:{request:async(s,m,p)=>{calls.push([s,m,p.route?.scheme]);return m==='login.test'?{ok:true}:{state:'busy'};}}};});
  await page.setContent('<iframe sandbox="allow-scripts" width="650" height="650" src="https://fixture.invalid/login.html"></iframe>');
  const f=page.frames()[1];await f.fill('#server','127.0.0.1');await f.fill('#port','8123');await f.selectOption('#scheme','socks5');
  await f.click('#test');await f.getByText('Прокси отвечает.',{exact:false}).waitFor();
  await f.getByRole('button',{name:'Войти через Chrome'}).click();
  assert.deepEqual(await f.evaluate(()=>window.calls),[['hermes-usage','login.test','socks5'],['hermes-usage','login.start','socks5']]);
 }finally{await b.close();}
});
