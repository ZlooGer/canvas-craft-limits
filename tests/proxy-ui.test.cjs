const {test}=require('node:test');
const assert=require('node:assert/strict');
const {open,card}=require('./region-harness.cjs');
const {mkdtemp}=require('node:fs/promises');
const {join,resolve}=require('node:path');
for(const width of [620,360])test('Hermes proxy card → real DPAPI service '+width,async()=>{
 const {createProxyService}=await import('../service/proxy-service.mjs');
 const dataDir=await mkdtemp(resolve('.artifacts/ui-'));
 const service=createProxyService({dataDir,install:join(process.env.LOCALAPPDATA,'hermes'),home:dataDir,known:id=>['aaa111','bbb222'].includes(id)});
 const o=await open(undefined,{count:2,home:true,width,height:800});
 try{
  o.page.setDefaultTimeout(7500);
  const f=o.frame;
  await o.page.exposeBinding('testProxy',async(_,method,params)=>{
    params.accountId=({'demo-1':'aaa111','demo-2':'bbb222'})[params.accountId];
    return service.call(method,params);
  });
  await f.evaluate(()=>{
   const base=window.CanvasTTYPlugin.service.request;
   window.CanvasTTYPlugin.service.request=async(...args)=>args[1].startsWith('proxy.')?
     window.testProxy(args[1],args[2]):base(...args);
  });
  await f.locator('[data-tab="hermes"]').click();
  const dialog=f.locator('dialog[open]');
  const area=dialog.locator('.account-proxy');
  const show=async id=>card(f,'demo-'+id).locator('.account-more summary').click();
  await show(1);
  await area.getByLabel('Тип').selectOption('socks5');
  await area.getByLabel('Адрес сервера').fill('127.0.0.1');
  await area.getByLabel('Порт').fill('99999');
  const save=area.getByText('Сохранить',{exact:true});
  await save.click();
  await area.getByText(/Проверь адрес/).waitFor();
  await area.getByLabel('Порт').fill('1080');
  await area.getByLabel('Логин').fill('fixture');
  await area.getByLabel('Пароль').fill('fakePassword1');
  await f.evaluate(()=>document.activeElement?.blur());
  assert.equal(await area.locator('[role=status]').textContent(),'');
  await o.page.screenshot({path:'.artifacts/proxy-'+width+'.png',clip:{x:8,y:8,width,height:800}});
  assert.equal(await dialog.evaluate(el=>el.scrollWidth>el.clientWidth+1),false);
  await save.click();
  await area.getByText('Назначен').waitFor();
  assert.ok(service.active());
  assert.equal(await area.locator('input').count(),0);
  await o.page.keyboard.press('Escape');
  await show(2);
  await area.getByText('Без прокси').waitFor();
  assert.equal(await area.getByLabel('Адрес сервера').inputValue(),'');
  await o.page.keyboard.press('Escape');
  await show(1);
  await area.getByText('socks5://127.0.0.1:1080').waitFor();
  await area.getByText('Изменить').click();
  assert.equal(await area.getByLabel('Пароль').inputValue(),'');
  await area.getByText('Отмена').click();
  await area.getByText('Отключить',{exact:true}).click();
  await area.getByText('Подтвердить отключение').click();
  await area.getByText('Прокси отключён.').waitFor();
  assert.equal(service.active(),false);
  assert.deepEqual(o.errors,[]);
 }finally{await o.browser.close();}
});
