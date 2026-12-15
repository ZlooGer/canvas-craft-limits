'use strict';
(()=>{
 const host=window.CanvasTTYPlugin;
 const markup=`<header hidden><span>Вход через браузер</span><button id="outside" hidden>Отдельное окно</button></header>
<main>
<form autocomplete="off">
<h1>Добавить аккаунт Hermes</h1>
<p>Без прокси откроется браузер по умолчанию. Для входа через прокси нужен Chrome. Введите данные аккаунта только на странице OpenAI.</p>
<fieldset>
<label>Подключение<select id="mode"><option value="proxy">Добавить прокси</option><option value="direct">Без прокси</option></select></label>
<section>
<div class="address">
<label>Тип<select id="scheme"><option value="http">HTTP</option><option value="https">HTTPS</option><option value="socks5">SOCKS5</option></select></label>
<label>Сервер<input id="server" required placeholder="proxy.example.com" maxlength="253" spellcheck="false"></label>
<label>Порт<input id="port" required type="number" min="1" max="65535" placeholder="8080"></label>
</div>
<div class="auth">
<label>Логин прокси<input id="user" maxlength="255" spellcheck="false"></label>
<label>Пароль прокси<input type="password" id="secret" autocomplete="new-password" maxlength="255"></label>
</div>
<p id="note">Если прокси разрешает доступ по IP, оставьте логин и пароль пустыми.</p>
<p>Hermes сохранит прокси для нового аккаунта. При ошибке вход остановится.</p>
</section>
<div class="actions"><button type="button" id="test">Проверить прокси</button><button type="submit">Войти через браузер</button></div>
</fieldset>
</form>
<output aria-live="polite"></output>
</main>`;
 function mount(root,inline){
 const $=s=>root.querySelector(s);
 const frame=document.createElement('div');
 frame.innerHTML=markup;
 root.append(frame);
 const form=$('form'),fields=$('fieldset'),mode=$('#mode'),scheme=$('#scheme');
 const rpc=(method,params)=>host.service.request('hermes-usage','login.'+method,params);
 const output=(msg,error=false)=>{$('output').textContent=msg;$('output').classList.toggle('error',error);};
 const errors={
   busy:'Вход уже открыт. Завершите его в первом окне.',
   chrome:'Для входа через прокси нужен Chrome. Проверьте установку браузера.',
   invalid:'Проверьте сервер, порт и данные прокси.',
   unreachable:'Прокси не прошёл проверку. Проверьте адрес и авторизацию.',
   store:'Не удалось прочитать или сохранить привязку. Проверьте хранилище плагина.',
   expired:'Эта попытка входа завершена. Обновите список аккаунтов.',
   failed:'Вход не подтверждён. Проверьте окно браузера и доступ к Hermes.'
 };
 function update(){
   const direct=mode.value==='direct';
   $('button[type=submit]').textContent=direct?'Войти через браузер по умолчанию':'Войти через Chrome';
   $('section').hidden=$('#test').hidden=direct;
   for(const input of $('section').querySelectorAll('input'))input.disabled=direct;
   if(direct)$('#user').value=$('#secret').value='';
   output('');
 }
 mode.onchange=scheme.onchange=update;
 form.oninput=()=>output('');
 update();
 let attached=false;
 async function detach(){
   if(attached)await host.desktopWindows.detach();
   attached=false;
   $('#outside').hidden=true;
 }
 $('#outside').onclick=async()=>{
   try{await detach();output('Завершите вход в отдельном окне браузера.');}
   catch{$('header span').textContent='Не удалось отделить окно';}
 };
 async function track({state,tag}){
   let started=0,search=!inline && mode.value!=='direct';
   if(!tag)return state;
   $('header').hidden=false;form.hidden=true;
   if(!search)output('Завершите вход в отдельном окне браузера. На вход есть 5 минут.');
   while(['starting','opened'].includes(state)&&root.isConnected){
     if(state==='opened'&&search){
       started||=Date.now();
       output('Завершите вход в окне браузера. На вход есть 5 минут.');
       try{
         const wins=await host.desktopWindows.list();
         const matches=wins.filter(w=>/^chrome(?:\.exe)?$/i.test(w.process)&&
           (w.title===tag||w.title.startsWith(tag+' ')));
         if(matches.length===1){
           search=false;
           await host.desktopWindows.attach(matches[0].id,64);
           attached=true;
           $('#outside').hidden=false;
         }
       }catch{search=false;}
       if(Date.now()-started>10000)search=false;
     }
     await new Promise(resolve=>setTimeout(resolve,500));
     state=(await rpc('status',{tag})).state;
   }
   return state;
 }
 async function start(test){
   if(fields.disabled||!form.reportValidity())return;
   const direct=mode.value==='direct';
   if(test&&direct)return;
   const route=direct?null:{scheme:scheme.value,host:$('#server').value.trim(),port:Number($('#port').value),
      username:$('#user').value,password:$('#secret').value};
   if(route&&!!route.username!==!!route.password)return output('Укажите логин и пароль вместе или оставьте оба поля пустыми.',true);
   fields.disabled=true;
   output(direct?'Открываем браузер по умолчанию…':'Проверяем прокси…');
   try{
     if(test){
       const result=await rpc('test',{route});
       return result.ok?output('Прокси отвечает. Можно войти.'):output(errors[result.error]||errors.unreachable,true);
     }
     const result=await rpc('start',{route,direct});
     $('#user').value=$('#secret').value='';
     const state=await track(result);
     if(state==='complete'){
       form.reset();update();
       output('Аккаунт добавлен'+(direct?'.':', прокси закреплён.')+' Аккаунт появится и во вкладке Codex. Карточку можно закрыть.');
     }else output(errors[state]||errors.failed,true);
   }catch{output('Сервис входа недоступен. Полностью перезапустите CanvasTTY и проверьте разрешение нативного сервиса Hermes.',true);}
   finally{
     await detach().catch(()=>{});
     $('header').hidden=true;
     fields.disabled=false;form.hidden=false;
   }
 }
 $('#test').onclick=()=>void start(true);
 // CanvasTTY allows scripts but not native form submission in plugin frames.
 $('button[type=submit]').onclick=form.onsubmit=event=>{event.preventDefault();void start(false);};
 }
 if(document.body.hasAttribute('data-hermes-login')){
   mount(document.body,false);
   return;
 }
 let popup=null;
 async function open(){
   if(popup?.isConnected)return;
   // A running CanvasTTY may have loaded a previous manifest before the UI files changed.
   const context=await host.request('host.getContext').catch(()=>null);
   const plugin=context?.plugin;
   const [major,minor]=String(plugin?.version||'').split('.').map(Number);
   if((major>2||major===2&&minor>=4)&&plugin.permissions?.includes('desktop:embed')&&host.canvas?.open){
     try{await host.canvas.open('hermes-login');return;}catch{/* stale renderer registry */}
   }
   const wrapper=document.createElement('div');
   wrapper.id='hermes-login-host';
   const shadow=wrapper.attachShadow({mode:'open'});
   const css=document.createElement('link');
   css.rel='stylesheet';css.href='./login.css?v=2.7.0';
   const dialog=document.createElement('dialog');
   dialog.setAttribute('aria-label','Вход в Hermes');
   const close=document.createElement('button');
   close.className='close';close.type='button';close.textContent='×';close.setAttribute('aria-label','Закрыть');
   close.onclick=()=>dialog.close();
   dialog.addEventListener('close',()=>{wrapper.remove();popup=null;},{once:true});
   dialog.append(close);
   shadow.append(css,dialog);
   document.body.append(wrapper);
   popup=wrapper;
   mount(dialog,true);
   dialog.showModal();
 }
 window.AgentLimitsLogin={open};
})();
