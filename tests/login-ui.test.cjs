const test=require('node:test');
const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const {resolve,join}=require('node:path');
const {pathToFileURL}=require('node:url');
const root=process.env.PROXY_TEST_PLUGIN||resolve('.');
test('login view selects exact Chrome window, checks proxy, isolates direct selection',async()=>{
 const b=await chromium.launch({channel:process.env.TEST_BROWSER||'chrome',headless:true});
 try {
  const page=await b.newPage({viewport:{width:720,height:670}});
  page.setDefaultTimeout(5000);
  await page.addInitScript(()=>{
    const tag='Hermes-123';
    window.calls=[];
    window.CanvasTTYPlugin={
      service:{request:async(s,m,p)=>{
        window.calls.push([s,m,p]);
        if(m==='login.test')return {ok:true};
        if(m==='login.start')return {state:'opened',tag};
        return {state:'complete',tag};
      }},
      desktopWindows:{
        list:async()=>[{id:'other',process:'chrome',title:'Work'},{id:'invalid',process:'notchrome',title:tag},{id:'wanted',process:'chrome',title:tag+' - Google Chrome'}],
        attach:async id=>window.calls.push(['attach',id]),detach:async()=>window.calls.push(['detach'])
      }
    };
  });
  await page.goto(pathToFileURL(join(root,'widget/login.html')).href);
  await page.screenshot({path:'.artifacts/login.png'});
  await page.setViewportSize({width:380,height:600});
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),380);
  await page.fill('#server','127.0.0.1');await page.fill('#port','8123');
  await page.selectOption('#scheme','socks5');
  await page.fill('#user','demo');await page.fill('#secret','mock');
  await page.click('#test');
  await page.getByText('Прокси отвечает.',{exact:false}).waitFor();
  await page.click('button[type=submit]');
  await page.getByText('прокси закреплён',{exact:false}).waitFor();
  assert.equal(await page.inputValue('#secret'),'');
  const calls=await page.evaluate(()=>window.calls);
  assert.deepEqual(calls.map(x=>x[1]),['login.test','login.start','wanted','login.status',undefined]);
  assert.equal(calls[1][2].route.scheme,'socks5');
  assert.equal(calls[1][2].route.password,'mock');
  assert.equal(calls[1][2].route.port,8123);
  assert.equal(calls[1][2].direct,false);
  await page.selectOption('#mode','direct');
  assert.equal(await page.locator('button[type=submit]').innerText(),'Войти через браузер по умолчанию');
  await page.click('button[type=submit]');
  await page.getByText('Аккаунт добавлен.',{exact:false}).waitFor();
  assert.equal(await page.evaluate(()=>calls.filter(c=>c[1]==='wanted').length),1);
  assert.deepEqual(await page.evaluate(()=>calls[5][2]),{direct:true,route:null});
 }finally{await b.close();}
});
