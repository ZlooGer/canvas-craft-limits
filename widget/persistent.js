'use strict';
window.AgentLimitsPersistent=({panel,groups,accounts,displayName,refresh})=>{
  const host=window.CanvasTTYPlugin;
  const el=(tag,parent,label,cls)=>{
    const node=document.createElement(tag);if(label)node.textContent=label;
    if(cls)node.className=cls;parent?.append(node);return node;
  };
  const button=(parent,label,action)=>{
    const b=el('button',parent,label);b.type='button';
    b.onclick=async()=>{b.disabled=true;try{await action()}catch(e){issue.textContent=e.public||'Операция недоступна. Проверьте разрешение нативного сервиса.'}finally{b.disabled=false}};
    return b;
  };
  const rpc=async(op,params={})=>{
    const out=await host.service.request('codex-usage','fleet.'+op,params);
    if(out?.problem)throw Object.assign(Error(),{public:out.problem});
    return out;
  };
  const box=el('div',null,'','persistent');panel.prepend(box);
  const bar=el('div',box,'','pc-bar');
  el('strong',bar,'Оркестратор');
  const group=el('select',bar),lead=el('select',bar);
  group.setAttribute('aria-label','Рабочая группа');lead.setAttribute('aria-label','Главный Codex');
  const launch=button(bar,'Открыть Codex CLI',()=>show('cli'));launch.className='pc-accent';
  const track=button(bar,'Ход работы CLI',()=>show('track'));track.hidden=true;
  const open=button(bar,'Чат в плагине',()=>show('chat'));
  button(bar,'Codex Desktop',()=>show('desktop'));
  const sheet=el('details',box,'','pc-sheet');
  const title=el('summary',sheet,'Чат Codex');window.AgentLimitsPanels.bind(sheet);
  const top=el('div',sheet,'','pc-bar');
  el('span',top,'История');
  const history=el('select',top);history.setAttribute('aria-label','История чатов');
  const issue=el('p',sheet,'','pc-issue');issue.setAttribute('role','alert');
  const setup=el('div',sheet,'','pc-setup');
  const caption=el('strong',setup);
  const hint=el('p',setup);
  el('span',setup,'Папка проекта','pc-label');
  const cwd=el('input',setup);cwd.placeholder='Полный путь к папке проекта';cwd.maxLength=2048;cwd.setAttribute('aria-label','Папка проекта');
  const extras=el('details',setup);
  const additional=el('summary',extras,'Дополнительные группы');
  const permissions=el('div',setup);
  el('p',permissions,'Разрешить текущему Codex Desktop передавать выбранным участникам задания и файлы этой папки, проверять и применять правки. Доступ сохраняется до отключения.');
  const access=el('div',permissions,'','pc-bar');
  const connection=el('p',permissions,'','pc-status');connection.setAttribute('role','status');
  const choices=()=>[group.value,...[...extras.querySelectorAll('input:checked')].map(i=>i.value)];
  button(access,'Подключить',async()=>{
    if(!folder())return;
    await rpc('grant',{cwd:cwd.value.trim(),groups:choices()});
    await save();await monitor();
  });
  button(access,'Отключить',async()=>{if(!folder())return;await rpc('grant',{cwd:cwd.value.trim(),revoke:true});await monitor()});
  const start=button(setup,'Запустить терминал',async()=>{
    if(!folder()||!leader()||starting)return;
    starting=true;cwd.disabled=true;extras.inert=true;issue.textContent='Создаю карточку Codex в CanvasTTY…';
    try{
      const result=await rpc('terminal',{lead:lead.value,cwd:cwd.value.trim(),groups:choices()});
      if(!result.created)throw Error();
      await save();terminalId=result.sessionId;
      lastTerminal={sessionId:terminalId,cwd:cwd.value.trim(),caption:caption.textContent};track.hidden=false;
      await host.storage.set('persistent-terminal',lastTerminal).catch(()=>{});
      start.hidden=true;
      issue.textContent='Карточка «Codex · Оркестратор» создана. Введите задачу в терминале после запуска Codex.';
      await monitor();
    }catch(e){issue.textContent=e.public||'Запуск не подтверждён. Перед повтором проверьте карточки CanvasTTY.'}
    finally{starting=false;cwd.disabled=!!terminalId;extras.inert=!!terminalId}
  });start.className='pc-accent';
  const transcript=el('div',sheet,'','pc-log');transcript.setAttribute('role','log');
  const jobs=el('div',sheet,'','pc-jobs'),status=el('p',sheet,'','pc-status');
  // CanvasTTY embeds the widget in an allow-scripts frame without allow-forms.
  const form=el('div',sheet,'','pc-compose');
  const guide=el('p',form,'','pc-guide');
  const prompt=el('textarea',form);prompt.maxLength=11000;prompt.placeholder='Напишите задачу для Codex…';prompt.setAttribute('aria-label','Написать оркестратору');
  const send=el('button',form,'Отправить','pc-accent');send.type='button';
  status.setAttribute('role','status');
  const stop=button(form,'Стоп',async()=>{await rpc('stop',{id});await poll()});stop.hidden=true;
  const labels={QUEUED:'В очереди',RUNNING:'Работает',STAGED:'На проверке',WAIT:'Ожидание лимита',APPLIED:'Применено',FAILED:'Ошибка',DONE:'Проверено',PAUSED:'Приостановлено',COMPLETE:'Цель достигнута',CANCELED:'Отменено',SUPERSEDED:'Заменено',IDLE:'Ждёт сообщения',commandExecution:'Выполняет команду',fileChange:'Меняет файлы',collabAgentToolCall:'Консультируется с субагентом'};
  let id='',polling=false,selected='',owner='',signature='',last='',savedPath='';
  let mode='chat',starting=false,sending=false,terminalId='',view=0,monitorSeq=0,lastTerminal=null;
  void host.storage.get('persistent-terminal').then(saved=>{
    if(saved?.sessionId&&saved?.cwd&&!lastTerminal){lastTerminal=saved;track.hidden=false}
  }).catch(()=>{});
  const folder=()=>{
    issue.textContent='';
    if(cwd.value.trim())return true;
    issue.textContent='Укажите полный путь к папке проекта.';cwd.focus();return false;
  };
  const leader=()=>{
    if(lead.value)return true;
    issue.textContent='Сначала выберите доступный аккаунт Codex в строке «Оркестратор».';return false;
  };
  function compose(){
    send.disabled=sending||!prompt.value.trim();
    send.textContent=sending?'Отправка…':'Отправить';
    guide.textContent=id?'Enter — отправить · Shift + Enter — новая строка':'Введите первую задачу. Ответ появится здесь, в чате.';
  }
  prompt.oninput=compose;
  const get=id=>groups.all().find(g=>g.id===id);
  const problems={
    AUTH:'Codex не подтвердил вход. Обновите программу и повторно войдите в аккаунт.',
    REAUTH:'Обновите вход в прежний аккаунт.',
    LIMITS:'Не удалось подтвердить остаток лимита.',
    ROUTE:'Прокси изменился. Проверьте подключение и создайте новый чат.',
    SESSION:'Не удалось восстановить историю. Проверьте исходную сессию.',
    TIMEOUT:'Истекло время ожидания. Проверьте результаты перед продолжением.',
    CLOSED:'Процесс Codex закрыл канал связи до получения результата.',
    MESSAGE_TOO_LARGE:'Ответ Codex превысил 8 МиБ. Проверьте размер данных и сохранённые результаты.',
    INTERRUPTED:'Работа остановлена. Для продолжения напишите сообщение.',
    HERMES:'Hermes не подтвердил результат. Проверьте вход и журнал.',
    SIZE:'Задание слишком большое. Передайте меньше файлов за один шаг.',
    TURN:'Codex не завершил ответ. Проверьте состояние проекта.',
    WAIT:'Лимит исчерпан. Перед продолжением проверим доступность аккаунта.'
  };
  const explain=code=>Object.hasOwn(problems,code)?problems[code]:code;
  const reset=at=>at?'Сброс '+new Date(at).toLocaleString():'';
  let requestId,requestKey;
  function leaders(){
    const g=get(group.value);
    const options=(g?.accountIds||[]).flatMap(id=>{
      const row=accounts().find(a=>a.id===id),settings=g.workers?.[id];
      if(!row||settings?.mode==='hermes'||settings?.enabled===false)return [];
      const o=new Option('Codex · '+displayName(row),id);
      o.disabled=!['READY','active'].includes(row.status)||![row.fiveHour,row.weekly].every(v=>Number.isFinite(v)&&v>=0&&v<100);return [o];
    });
    lead.replaceChildren(...options);
    const pinned=options.find(o=>o.value===owner);
    lead.value=pinned?.value||options.find(o=>!o.disabled)?.value||'';
    if(pinned?.disabled){lead.selectedIndex=-1;lead.prepend(new Option('Выбранный Codex недоступен','',true,true))}
    if(!lead.value&&!pinned)lead.replaceChildren(new Option('Нет доступных Codex',''));
    open.disabled=false;
  }
  function update(){
    if(sheet.open)return;
    const available=groups.all().filter(g=>g.accountIds.length);
    const next=JSON.stringify([available,accounts().map(a=>[a.id,a.status,a.fiveHour,a.weekly,displayName(a)])]);
    if(next===signature)return;signature=next;
    group.replaceChildren(...available.map(g=>new Option(g.name,g.id)));
    group.value=available.find(g=>g.id===selected)?.id||groups.selected()?.id||available[0]?.id||'';
    if(!group.value&&available.length)group.value=available[0].id;
    if(!available.length)group.add(new Option('Создайте группу',''));
    leaders();
  }
  group.onchange=()=>{selected=group.value;owner='';leaders()};
  lead.onchange=()=>{owner=lead.value};
  async function save(){
    savedPath=cwd.value.trim();owner=lead.value;selected=group.value;
    await host.storage.set('persistent-project',[savedPath,selected,owner]).catch(()=>{});
  }
  void host.storage.get('persistent-project').then(saved=>{
    if(Array.isArray(saved)){[savedPath,selected,owner]=saved;signature='';update()}
  }).catch(()=>{});
  async function list(){
    const data=await rpc('list');
    history.replaceChildren(new Option('Новый чат',''),...data.history.map(h=>new Option(h.title,h.id)));
    top.hidden=mode!=='chat'||!data.history.length;
    history.value=id;
    return data.active;
  }
  function choose(value){
    id=value||'';history.value=id;last='';issue.textContent='';setup.hidden=!!id;
    transcript.replaceChildren();jobs.replaceChildren();status.textContent='';stop.hidden=true;
    compose();
    if(id)void poll();else if(cwd.value)prompt.focus();else cwd.focus();
  }
  history.onchange=()=>choose(history.value);
  async function show(target){
    if(starting||sending)return;
    mode=target==='track'?'cli':target;view++;terminalId='';cwd.disabled=false;extras.inert=false;
    title.textContent={chat:'Чат в плагине',cli:'Codex CLI · Оркестратор',desktop:'Подключить Codex Desktop'}[mode];
    hint.textContent={chat:'Задачу можно отправить прямо отсюда. Терминал не откроется.',cli:'Откроется терминал на холсте CanvasTTY. Напишите задачу там. Выбранный Codex сам распределит работу в группе.',desktop:'Откройте новый чат в этой же папке в приложении Codex Desktop. Ведущим будет аккаунт приложения.'}[mode];
    connection.textContent='';status.textContent='';jobs.replaceChildren();transcript.replaceChildren();
    form.hidden=mode!=='chat';top.hidden=true;start.hidden=mode!=='cli';permissions.hidden=mode!=='desktop';setup.hidden=false;
    issue.textContent='';cwd.value=savedPath;extras.replaceChildren(additional);
    caption.textContent=[group.selectedOptions[0]?.text,mode==='desktop'?'Codex Desktop':lead.selectedOptions[0]?.text].join(' · ');
    const others=groups.all().filter(g=>g.id!==group.value&&g.accountIds.length);
    extras.hidden=!others.length;
    for(const g of others){
      const label=el('label',extras),input=el('input',label);input.type='checkbox';input.value=g.id;
      input.disabled=g.allowNewTasks===false;label.append(' '+g.name+(input.disabled?' · приём задач выключен':''));
    }
    if(target==='track'&&lastTerminal){
      terminalId=lastTerminal.sessionId;cwd.value=lastTerminal.cwd;cwd.disabled=true;extras.hidden=true;
      caption.textContent=lastTerminal.caption;title.textContent='Ход работы CLI';start.hidden=true;
      hint.textContent='Последний терминал оркестратора. Задания появятся здесь после распределения.';
    }
    window.AgentLimitsPanels.open(sheet,document.activeElement);
    if(terminalId){await monitor();return}
    if(mode!=='chat'){if(!cwd.value)cwd.focus();else if(mode==='desktop')await monitor();else start.focus();return}
    const current=await list();
    const candidate=id||current;
    choose(candidate&&[...history.options].some(o=>o.value===candidate)?candidate:'');
    if(!cwd.value&&!id)cwd.focus();
  }
  async function monitor(){
    const seq=++monitorSeq,dir=cwd.value.trim(),v=view;
    if(!sheet.open||!dir||mode==='chat'||(mode==='cli'&&!terminalId))return;
    try{
      const data=await rpc('monitor',{cwd:dir,sessionId:terminalId||undefined});
      if(seq!==monitorSeq||v!==view||dir!==cwd.value.trim())return;
      connection.textContent=data.connected?'Подключено участников: '+data.count+'. Пишите задачу в новом чате этой папки.':'Команда не подключена к этой папке.';
      const message={starting:'Подключаю ведущего…',ready:'Ведущий подключён. Пишите задачу в терминале.',closed:'Терминал закрыт.',failed:'Терминал не запустился. Проверьте карточку Codex и вход ведущего.'};
      const progress=data.state==='COMPLETE'?'Цель достигнута':data.state==='ACTIVE'?'Работа команды':'Распределённых задач пока нет.';
      status.textContent=mode==='desktop'?(data.connected?progress:''):[message[data.terminal]||'Проверяю состояние карточки…',data.connected?'Участников без ведущего: '+data.count+' · '+progress:''].filter(Boolean).join(' ');
      renderJobs(data.jobs||[]);
    }catch(e){if(v===view&&seq===monitorSeq)status.textContent=e.public||'Не удалось проверить подключение.'}
  }
  cwd.oninput=()=>{connection.textContent='';jobs.replaceChildren();status.textContent='';issue.textContent=''};
  cwd.onchange=()=>void monitor();
  function renderJobs(rows){
    const expanded=new Set([...jobs.querySelectorAll('details[open]')].map(d=>d.dataset.name));
    jobs.replaceChildren();
    for(const j of rows){
      const item=el('details',jobs);
      item.dataset.name=j.name;item.open=expanded.has(j.name);
      const owner=j.previousWorker?j.previousWorker+' → '+j.worker:j.worker;
      const when=j.state==='WAIT'?(j.checkAt?'Проверка '+new Date(j.checkAt).toLocaleString():reset(j.resetAt)):'';
      el('summary',item,[j.mode==='hermes'?'Hermes':'Codex',owner,j.name,labels[j.state]||j.state,when].filter(Boolean).join(' · '));
      el('div',item,[j.saved?'Сохранено файлов в черновике: '+j.saved:'',explain(j.reason)||j.summary||labels[j.progress]||j.progress||''].filter(Boolean).join(' · '));
    }
  }
  async function poll(){
    if(!sheet.open||!id||polling||mode!=='chat')return;polling=true;
    const v=view;
    try{
      const data=await rpc('get',{id});if(data.id!==id||v!==view)return;
      const snapshot=JSON.stringify(data);
      if(last===snapshot)return;last=snapshot;
      const stick=transcript.scrollHeight-transcript.scrollTop-transcript.clientHeight<45;
      transcript.replaceChildren();
      for(const entry of data.chat){
        const row=el('article',transcript,'','pc-'+entry.who);
        el('strong',row,entry.who==='user'?'Вы':'Codex');el('div',row,entry.text);
      }
      if(stick)transcript.scrollTop=transcript.scrollHeight;
      renderJobs(data.jobs);
      const state=data.state==='COMPLETE'?'COMPLETE':data.leadState;
      status.textContent=[labels[state],explain(data.reason)||labels[data.progress]||data.progress,reset(data.resetAt),data.cwd].filter(Boolean).join(' · ');
      stop.hidden=!data.busy;
    }catch(e){issue.textContent=e.public||'Не удалось получить состояние чата.'}
    finally{polling=false}
  }
  setInterval(()=>{if(!document.hidden&&sheet.open)void (mode==='chat'?poll():monitor())},2100);
  async function sendMessage(){
    const text=prompt.value.trim();if(sending||mode!=='chat')return;
    if(!text){issue.textContent='Введите задачу для Codex.';prompt.focus();return}
    if(!id&&(!folder()||!leader()))return;
    sending=true;prompt.readOnly=true;history.disabled=true;cwd.disabled=true;extras.inert=true;compose();issue.textContent='Отправляю задачу…';
    try{
      const key=JSON.stringify([id,lead.value,cwd.value,choices(),text]);
      if(requestKey!==key){
        const hex=Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,'0')).join('');
        requestId=[hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join('-');
        requestKey=key;
      }
      if(!id){
        const out=await rpc('new',{lead:lead.value,cwd:cwd.value.trim(),groups:choices(),text,requestId});
        id=out.id;setup.hidden=true;await save();await list().catch(()=>{});
      }else await rpc('send',{id,text,requestId});
      prompt.value='';requestKey=null;issue.textContent='';status.textContent='Задача принята. Запускаю Codex…';last='';await poll();
    }catch(e){issue.textContent=e.public||'Отправка не подтверждена. Проверьте историю.'}
    finally{sending=false;prompt.readOnly=false;history.disabled=false;cwd.disabled=false;extras.inert=false;compose();prompt.focus()}
  }
  send.onclick=sendMessage;
  prompt.onkeydown=e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();void sendMessage()}};
  function card(row,g,settings,root){
    if(!g)return;
    const value=g.workers?.[row.id]??{mode:'codex',role:'',enabled:true};
    const chip=el('button',null,(value.enabled?(value.mode==='codex'?'Codex':'Hermes'):'Пауза')+(value.role?' · '+value.role:''),'pc-mode');
    chip.type='button';chip.title='Режим и роль · '+chip.textContent;
    const line=el('fieldset',null,'','pc-settings');el('legend',line,'Участник · '+g.name);
    const mode=el('select',line);mode.setAttribute('aria-label','Режим работы');
    mode.add(new Option('Codex','codex'));mode.add(new Option('Hermes','hermes'));mode.value=value.mode;
    const role=el('input',line);role.placeholder='Роль, например тестирование';role.maxLength=160;role.value=value.role;
    const label=el('label',line),enabled=el('input',label);enabled.type='checkbox';enabled.checked=value.enabled;label.append(' Участвует в работе');
    const feedback=el('p',line);
    button(line,'Сохранить',async()=>{
      try{
        await host.service.request('hermes-usage','group.assign',{groupId:g.id,accountId:row.id,mode:mode.value,role:role.value.trim(),enabled:enabled.checked});
        window.AgentLimitsPanels.close();await refresh();
      }catch{feedback.textContent='Не удалось сохранить режим. Обновите группу.'}
    });
    settings.prepend(line);
    chip.onclick=()=>window.AgentLimitsPanels.open(settings,chip);
    root.querySelector('.bank-row')?.prepend(chip);
  }
  return {update,card};
};


