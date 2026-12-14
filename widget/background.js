'use strict';
window.AgentLimitsBackground=function({panel,rpc,groups,accounts,displayName}){
  function el(tag,text,parent){
    const node=document.createElement(tag);
    if(text)node.textContent=text;
    parent?.append(node);return node;
  }
  const box=el('details',null,panel);box.className='task-relay background-task';
  const heading=el('summary','Фоновая задача',box);
  window.AgentLimitsPanels.bind(box);
  const bar=el('div',null,box);bar.className='bg-bar';
  const demo=el('button','Пример без аккаунтов',bar);
  const fresh=el('button','Новая задача',bar);
  const history=el('select',null,box);history.setAttribute('aria-label','История фоновых задач');
  const status=el('strong',null,box);status.setAttribute('role','status');
  const output=el('pre',null,box);output.tabIndex=0;
  const pages=el('div',null,box);pages.className='bg-bar';pages.hidden=true;
  const earlier=el('button','Раньше',pages),later=el('button','Дальше',pages),live=el('button','К последнему ответу',pages);
  let end;
  const stop=el('button','Остановить задачу',box);
  const message=el('div',null,box);
  const noteText=el('textarea',null,message);noteText.maxLength=1200;
  noteText.placeholder='Уточнение для следующих этапов';
  const send=el('button','Передать со следующего этапа',message);
  const retry=el('div',null,box);
  const checked=toggle(retry,'Я сверил файлы, план и остановку прошлого процесса. Разрешаю повторить незавершённый этап.');
  const resume=el('button','Продолжить с этого этапа',retry);resume.disabled=true;
  checked.onchange=()=>{resume.disabled=!checked.checked};
  let current;
  message.hidden=retry.hidden=true;
  const warning=el('p',null,box);warning.setAttribute('role','alert');
  const form=el('form',null,box);
  const name=el('strong',null,form);
  function input(parent,title,tag,limit){
    const label=el('label',title,parent);
    const field=el(tag,null,label);field.required=true;field.maxLength=limit;return field;
  }
  function toggle(parent,title,checked=false){
    const label=el('label',null,parent);label.className='bg-check';
    const field=el('input',null,label);field.type='checkbox';field.checked=checked;
    label.append(document.createTextNode(title));return field;
  }
  const cwd=input(form,'Корневая папка Git с первым коммитом','input',2048);
  const task=input(form,'Общая задача','textarea',3000);
  const planner=el('select',null,el('label','Оркестратор моделей',form));
  planner.setAttribute('aria-label','Оркестратор моделей');
  const plannerHelp=el('p',null,form);
  const stages=el('div',null,form);
  const protect=toggle(form,'Требовать назначенный прокси для каждого этапа',true);
  const note=el('p','Codex использует указанный профиль. Claude использует текущий вход Claude Code и прокси указанной строки. Без обязательного прокси возможен прямой доступ для строк без назначения. Не запускайте другие задачи в этой папке.',form);
  const confirm=toggle(form,'Разрешаю выбранным исполнителям читать проект, задачу и отчёты предыдущих этапов. Журнал хранится локально.');
  confirm.required=true;
  const submit=el('button','Запустить в фоне',form);submit.type='button';
  let rows=[],group,signature,id,interval,reading=false,sending=false,editing=false,historyKey='',busy=false;
  stop.hidden=history.hidden=output.hidden=true;
  function updateModels(){
    const enabled=planner.value!=='';
    const lead=Number(planner.value);
    plannerHelp.textContent=enabled?'Оркестратор сделает отдельный запрос перед первым этапом. Он назначит модели только для отмеченных этапов. Для Claude доступны варианты sonnet, opus и haiku.':'Оставьте поле модели пустым, чтобы использовать настройку группы.';
    rows.forEach((r,i)=>{
      const provider=r.provider.value;
      const fallback=group[provider+'Model']||'как в CLI';
      r.model.placeholder='Группа · '+fallback;
      r.auto.parentElement.hidden=!enabled||i===lead;
      r.auto.disabled=!enabled||i===lead;
      r.model.disabled=!r.auto.disabled&&r.auto.checked;
      r.model.parentElement.hidden=r.model.disabled;
      r.hint.textContent=r.model.disabled?(provider==='claude'?'Выбор из трёх вариантов Claude':
        r.account.models?.length?'Моделей в списке профиля · '+r.account.models.length:'Нет списка моделей. Обновите лимиты Codex.'):'';
      r.hint.hidden=!r.hint.textContent;
    });
  }
  planner.onchange=()=>{
    confirm.checked=false;
    rows.forEach(r=>{r.auto.checked=!r.model.value.trim()});
    updateModels();
  };
  function configure(){
    group=groups.selected();
    name.textContent=group?'Группа · '+group.name:'Сначала выберите группу на вкладке Codex';
    const list=group?.accountIds.map(id=>accounts().find(a=>a.id===id))||[];
    const key=JSON.stringify([group?.id,group?.codexModel,group?.claudeModel,list.map(a=>[a?.id,a?.routeTag,a?.status,a?.name,a?.email,a?.models])]);
    if(key!==signature){
      signature=key;confirm.checked=false;
      const sameGroup=planner.dataset.group===group?.id;
      const previous=new Map(sameGroup?rows.map(r=>[r.account.id,r]):[]);
      const selected=sameGroup?planner.selectedOptions[0]?.dataset.account:null;
      planner.dataset.group=group?.id||'';
      planner.replaceChildren(new Option('Без оркестратора',''));
      stages.replaceChildren();rows=[];
      if(list.length>8)name.textContent='Выберите группу до 8 профилей';
      else if(list.some(a=>!a))name.textContent='Обновите список аккаунтов';
      else list.forEach((account,i)=>{
        const old=previous.get(account.id);
        const option=new Option((i+1)+' · '+displayName(account),String(i));
        option.dataset.account=account.id;planner.add(option);
        if(selected===account.id)planner.value=String(i);
        const row=el('fieldset',null,stages);
        el('legend',(i+1)+' · '+displayName(account)+(account.routeTag?' · #'+account.routeTag:' · без прокси'),row);
        const provider=el('select',null,row);provider.setAttribute('aria-label','Исполнитель '+(i+1));
        provider.add(new Option('Codex','codex'));provider.add(new Option('Claude Code · текущий вход','claude'));
        provider.value=old?.provider.value||'codex';
        const model=el('input',null,el('label','Модель этапа',row));
        model.setAttribute('aria-label','Модель этапа '+(i+1));
        model.maxLength=96;model.pattern='[a-zA-Z0-9][a-zA-Z0-9._:\\x2D]{0,95}';
        const choices=el('datalist',null,row);choices.id='stage-model-'+i;model.setAttribute('list',choices.id);
        const auto=toggle(row,'Поручить выбор оркестратору',old?.auto.checked||false);
        const hint=el('small',null,row);
        const saved=old?.saved||{};
        function populate(){
          const codex=provider.value==='codex';
          choices.replaceChildren();
          for(const id of codex?(account.models?.length?account.models:['gpt-6.1-sol']):['sonnet','opus','haiku'])choices.append(new Option(id,id));
          model.value=saved[provider.value]||'';
        }
        populate();
        provider.onchange=()=>{populate();confirm.checked=false;updateModels()};
        model.oninput=()=>{saved[provider.value]=model.value;confirm.checked=false};
        auto.onchange=()=>{confirm.checked=false;updateModels()};
        const goal=input(row,'Что сделать на этапе '+(i+1),'textarea',800);
        goal.value=old?.goal.value||'';
        const write=toggle(row,'Разрешить правки файлов',old?.write.checked);
        rows.push({account,provider,goal,write,model,auto,hint,saved});
      });
      planner.disabled=rows.length<2;
      updateModels();
    }
    const missing=protect.checked&&rows.some(r=>!r.account.routeTag);
    const unavailable=rows.some(r=>r.account.status!=='READY'||r.account.proxyIssue);
    submit.disabled=busy||sending||!rows.length||missing||unavailable;
    submit.textContent=missing?'Есть этап без прокси':unavailable?'Обновите лимиты профилей':'Запустить в фоне';
  }
  protect.onchange=()=>{confirm.checked=false;configure()};
  const messages={MODEL:'Назначение модели не подтверждено. Проверьте список моделей.',CATALOG:'Нет списка моделей Codex. Обновите лимиты или назначьте модель вручную.',PROFILE:'Нужно обновить лимиты или проверить вход.',GROUP:'Изменилась группа.',PROXY:'Проверьте прокси и его метку.',
    CLAUDE:'Не найден Claude Code в ~/.local/bin.',GIT:'Проверьте корневую папку Git, первый коммит и изменённые файлы.',
    CHANGED:'Файлы изменились. Проверьте проект.',INCOMPLETE:'Нет подтверждения завершения этапа.',STOP:'Остановлено пользователем.',
    BUSY:'Папка занята эстафетой.',CHILD:'Обнаружен незавершённый дочерний процесс.',TIMEOUT:'Истекло 30 минут.',
    RECOVERY:'Сервис перезапускался. Сверьте файлы перед повтором.',OUTPUT:'Достигнут предел журнала.',
    PROCESS:'Исполнитель не завершил работу. Проверьте вход, доступность CLI и подключение.',STORAGE:'Не удалось сохранить журнал.'};
  async function poll(){
    if(reading||!box.open)return;
    reading=true;
    const requested=id;
    try{
      const data=await rpc('background.get',{id,end});
      if(requested!==id)return;
      if(!Array.isArray(data?.history))throw Error();
      const key=JSON.stringify(data.history);
      if(key!==historyKey){
        historyKey=key;history.replaceChildren();
        for(const row of data.history)history.add(new Option(new Date(row.at).toLocaleString('ru')+' · '+row.title,row.id));
      }
      id=data.id;busy=!!data.busy;
      if(current?.id!==id||current?.state!==data.state){
        checked.checked=false;resume.disabled=true;noteText.value='';
      }
      current=data;
      pages.hidden=!id||data.length<=12000;
      earlier.disabled=!data.start;later.disabled=live.disabled=data.end===data.length;
      message.hidden=data.demo||data.state!=='running'||data.index+1>=data.total;
      retry.hidden=data.demo||busy||data.state!=='paused'||data.done>=data.total||['OUTPUT','STORAGE'].includes(data.reason);
      history.hidden=!id;output.hidden=!id;stop.hidden=data.state!=='running';
      history.value=id||'';
      fresh.disabled=demo.disabled=busy||sending;
      form.hidden=!!id&&!editing;
      if(!form.hidden)configure();
      heading.textContent=busy?'Фоновая задача · выполняется':'Фоновая задача';
      status.textContent=!id?'':(data.state==='done'?'Готово':data.state==='running'?'Работает · этап '+(data.index+1):
        'Пауза · '+(messages[data.reason]||'Проверьте файлы.'))+' · завершено '+data.done+' из '+data.total;
      const value=[data.task,data.cwd,data.plan,data.text].filter(Boolean).join('\n\n');
      if(output.textContent!==value){
        const follow=output.scrollHeight-output.scrollTop-output.clientHeight<45;
        output.textContent=value;if(end)output.scrollTop=0;else if(follow)output.scrollTop=output.scrollHeight;
      }
      if(warning.dataset.offline){warning.textContent='';delete warning.dataset.offline}
    }catch{warning.dataset.offline='1';warning.textContent='Нет связи с фоновой службой. После обновления перезапустите CanvasTTY.'}
    finally{reading=false}
  }
  async function start(params){
    if(sending||busy)return;
    sending=true;submit.disabled=demo.disabled=true;warning.textContent='';
    try{
      const result=await rpc('background.start',params);
      if(!result?.id)throw Error();
      id=result.id;end=undefined;editing=false;confirm.checked=false;
    }catch{warning.textContent='Запуск не подтверждён. Проверьте журнал и выбранную группу.'}
    finally{sending=false;await poll()}
  }
  demo.onclick=()=>start({demo:true});
  send.onclick=async()=>{
    if(!noteText.value.trim())return;
    send.disabled=true;
    try{
      await rpc('background.note',{id,index:current.index,text:noteText.value});noteText.value='';await poll();
    }catch{warning.textContent='Уточнение не подтверждено. Проверьте текущий этап.'}
    finally{send.disabled=false}
  };
  resume.onclick=async()=>{
    if(!checked.checked||current?.id!==id)return;
    resume.disabled=true;checked.checked=false;
    try{await rpc('background.resume',{id,done:current.done,reviewed:true});await poll()}
    catch{warning.textContent='Продолжение не подтверждено. Проверьте журнал.'}
  };
  fresh.onclick=()=>{editing=true;form.hidden=false;confirm.checked=false;configure();cwd.focus()};
  earlier.onclick=()=>{end=current.start;void poll()};
  later.onclick=()=>{end=current.end+12000>=current.length?undefined:current.end+12000;void poll()};
  live.onclick=()=>{end=undefined;output.scrollTop=output.scrollHeight;void poll()};
  history.onchange=()=>{id=history.value;end=undefined;editing=false;void poll()};
  stop.onclick=async()=>{try{await rpc('background.stop',{id});await poll()}catch{warning.textContent='Остановка не подтверждена.'}};
  submit.onclick=form.onsubmit=event=>{
    event.preventDefault();configure();if(submit.disabled||!form.reportValidity()||!confirm.checked)return;
    void start({cwd:cwd.value.trim(),task:task.value,protected:protect.checked,confirm:true,groupId:group.id,ids:group.accountIds,
      planner:planner.value===''?null:Number(planner.value),
      stages:rows.map(r=>({id:r.account.id,tag:r.account.routeTag||null,goal:r.goal.value,provider:r.provider.value,
        auto:!r.auto.disabled&&r.auto.checked,model:r.model.disabled?'':r.model.value,
        expected:group[r.provider.value+'Model']||'',write:r.write.checked}))});
  };
  box.addEventListener('toggle',()=>{
    clearInterval(interval);
    if(box.open){void poll();interval=setInterval(poll,650)}
    else {confirm.checked=false;heading.textContent='Фоновая задача'}
  });
};
