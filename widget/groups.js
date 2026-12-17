'use strict';
window.AgentLimitsGroups = function ({ panel, commands, rpc, t, codex=false, accounts, changed, redraw, report, launch = null, coordinate = null, inventoryReady = () => true }) {
  const box = document.createElement('details');
  box.className = 'account-groups';
  const summary = document.createElement('summary'); summary.textContent = t('Группы аккаунтов');
  const body = document.createElement('div'); box.append(summary, body); panel.prepend(box);
  window.AgentLimitsPanels.bind(box);
  let state = null, busy = false, rendered = '', signature = '', pendingRefresh = false, draftName = '', editingGroupId = null;
  const memberDrafts = new Map(), metadataDrafts = new Map(), launching = new Set();
  const teamDrafts = new Map(), modelDrafts=new Map();
  let savedModels=null;
  let teamMode=false;
  const taskDrafts = new Map(); let taskState = {sessions:[],tasks:[]};
  let resetRemoval = () => {};
  const palette = { mint: '#91d3bc', lavender: '#c2b6d7', blue: '#91bdf0', sand: '#d8bd8b', rose: '#d3a2be' };
  const create = document.createElement('button'); create.type = 'button'; create.disabled = true; create.textContent = t('Создать группу');
  create.onclick = () => { if (busy) return; teamMode=false; editingGroupId = null; panel.prepend(box); draw(); window.AgentLimitsPanels.open(box, create); };
  if (commands) commands.insertBefore(create, commands.querySelector('[data-field="refresh"]'));
  const node = (tag, text) => { const e = document.createElement(tag); if (text) e.textContent = text; return e; };
  async function mutate(method, params) {
    if (busy) return;
    const removalDialog = method === 'group.remove' ? box.closest('dialog[open]') : null;
    busy = true; surface.setAttribute('aria-busy', 'true');
    for (const control of body.querySelectorAll('input,select,button')) control.disabled = true;
    try {
      await rpc(method, params);
      if (method === 'group.add') draftName = '';
      if(method==='group.update'&&params.codexModel!==undefined){modelDrafts.delete(params.groupId);savedModels=params.groupId}
      if (method === 'group.remove' || (method === 'group.update' && params.accountIds !== undefined)) memberDrafts.delete(params.groupId);
      if (method === 'group.remove' || (method === 'group.update' && params.name !== undefined)) metadataDrafts.delete(params.groupId);
      if (method === 'group.remove' && editingGroupId === params.groupId && box.closest('dialog[open]') === removalDialog) removalDialog?.close();
      await refresh(); await changed();
    }
    catch { report(); }
    finally { busy = false; surface.setAttribute('aria-busy', 'false'); draw(); }
  }
  function button(text, fn) { const b = node('button', text); b.type = 'button'; b.onclick = fn; return b; }
  function draw() {
    if (!state) return;
    resetRemoval();
    queueMicrotask(() => { if (busy) for (const control of body.querySelectorAll('input,select,button')) control.disabled = true; });
    const editing = body.querySelector('input[aria-label]');
    const focused = editing && document.activeElement === editing;
    const selection = focused ? [editing.selectionStart, editing.selectionEnd] : null;
    body.replaceChildren();
    const select = node('select'); select.className = 'group-route'; select.setAttribute('aria-label', t('Активная группа'));
    const all = node('option', t('Все аккаунты')); all.value = ''; select.append(all);
    for (const group of state.groups) { const option = node('option', group.name); option.value = group.id; select.append(option); }
    select.value = state.selected ?? '';
    select.onchange = () => { editingGroupId = select.value || null; void mutate('group.select', { groupId: select.value || null }); };
    body.append(select);
    const name = node('input'); name.maxLength = 60; name.setAttribute('aria-label', t('Название группы'));
    name.value = draftName; name.oninput = () => { draftName = name.value; };
    const creation = node('div'); creation.className = 'group-create';
    name.placeholder = t('Название группы');
    creation.append(name, button(t('Создать группу'), () => void mutate('group.add', { name: name.value }))); body.append(creation);
    if (focused && !busy) { name.focus({ preventScroll: true }); name.setSelectionRange(...selection); }
    const group = state.groups.find(g => g.id === editingGroupId);
    if (!group) { summary.textContent=t('Создать группу');box.classList.remove('team-mode');return; }
    summary.textContent=teamMode?(/^(?:оркестратор|координатор)( плагина)?$/iu.test(group.name.trim())?'Оркестратор плагина':'Оркестратор · '+group.name):t('Настройки группы');
    box.classList.toggle('team-mode',teamMode);
    if(!teamMode){
      const title=node('h3',group.name);
      if(launch)title.append(node('small','Codex · Hermes'));
      body.append(title);
    }
    if (launch) {
      if (coordinate&&teamMode) {
        const draft=teamDrafts.get(group.id) || {ids:new Set(),cwd:'',limit:1};
        teamDrafts.set(group.id,draft);
        const boxTeam=node('fieldset');
        boxTeam.className='team-picker';
        boxTeam.append(node('legend','Кому поручить работу?'));
        const hint=node('p','Отметь группы исполнителей. Без выбора окно работает только со своей группой.');
        boxTeam.append(hint);
        const choices=state.groups.filter(g=>g.id!==group.id);
        const unique=g=>g.accountIds.length>0&&g.accountIds.every(id=>state.groups.filter(other=>other.accountIds.includes(id)).length===1);
        const selected=()=>choices.filter(g=>draft.ids.has(g.id)).map(g=>g.id);
        const folder=node('input'); folder.type='text'; folder.placeholder='Полный путь к папке проекта';
        folder.setAttribute('aria-label','Папка командного проекта');folder.value=draft.cwd;
        const limit=node('input');limit.type='number';limit.min='1';limit.step='1';
        limit.setAttribute('aria-label','Одновременных исполнителей');
        const settings=node('div');settings.className='team-settings';
        const parallel=node('label','Одновременно');parallel.append(limit);parallel.className='parallelism';
        const destination=node('label','Папка проекта');destination.className='project-folder';destination.append(folder);
        settings.append(destination,parallel,node('p','В эту папку попадут проверенные изменения. Проверка выполняется в отдельной сессии.'));
        const status=node('p');status.setAttribute('role','status');
        const start=button('Запустить',async()=>{
          if(launching.has(group.id))return;
          const groupIds=selected();
          launching.add(group.id);start.disabled=true;
          status.textContent='Создаю окно…';
          try {
            await coordinate(group.id,groupIds.length?{groupIds,cwd:draft.cwd.trim(),parallelism:draft.limit}:{});
            draft.ids.clear();draft.cwd='';draft.limit=1;folder.value='';
            for(const input of boxTeam.querySelectorAll('input[type=checkbox]'))input.checked=false;
            status.textContent='Готово. Напиши задачу в новом терминале.';
            start.hidden=true;settings.hidden=true;
            for(const e of boxTeam.querySelectorAll('label,legend,p:not([role])'))e.hidden=true;
          } catch {
            status.textContent='Запуск не подтверждён. Проверь папку и доступ групп перед повтором.';
            report();
          } finally {launching.delete(group.id);syncTeam();}
        });
        function syncTeam() {
          const n=selected().length;
          settings.hidden=!n||start.hidden;
          parallel.hidden=n<2;
          start.textContent=n?'Запустить команду':'Запустить в своей группе';
          limit.max=String(Math.max(1,n));
          draft.limit=Math.max(1,Math.min(n,Math.trunc(draft.limit)||1));
          limit.value=String(draft.limit);
          start.disabled=launching.has(group.id)||!group.accountIds.length||n>12||!!(n&&!draft.cwd.trim());
          if(n>12)status.textContent='Можно выбрать до 12 групп.';
        }
        folder.oninput=()=>{draft.cwd=folder.value;syncTeam();};
        limit.onchange=()=>{draft.limit=Number(limit.value);syncTeam();};
        for(const target of choices) {
          const row=node('label');
          const input=node('input');input.type='checkbox';
          input.disabled=!unique(group)||!unique(target)||target.allowNewTasks!==true;
          if(input.disabled)draft.ids.delete(target.id);
          input.checked=draft.ids.has(target.id);
          input.onchange=()=>{
            const all=draft.limit===Math.max(1,selected().length);
            if(input.checked)draft.ids.add(target.id);else draft.ids.delete(target.id);
            if(all)draft.limit=Math.max(1,selected().length);
            status.textContent='';syncTeam();
          };
          const reason=!unique(group)||!unique(target)?'Нужны отдельные аккаунты':target.allowNewTasks!==true?'Запрещены новые задачи':target.accountIds.length+' акк.';
          row.append(input,node('span',target.name),node('small',reason));boxTeam.append(row);
        }
        if(!choices.length)hint.textContent='Сейчас доступна только эта группа. Для совместной работы создай ещё одну группу с отдельными аккаунтами.';
        if(choices.some(g=>!g.allowNewTasks))boxTeam.append(node('p','Чтобы выбрать недоступную группу, разреши приём задач в её настройках.'));
        start.className='group-coordinator';syncTeam();
        boxTeam.append(settings,start,status);
        body.replaceChildren(boxTeam);
        const live=taskState.sessions.filter(s=>s.groupId===group.id);
        if(live.length){
          const activity=node('details');activity.className='active-team';
          activity.append(node('summary','Открытые окна · '+live.length));
          for(const session of live){
            const info=node('p',session.plan?.goal?.slice(0,160)||session.label);
            const done=session.plan?.units?.filter(u=>taskState.tasks.some(t=>t.taskId===u.taskId&&t.state==='DONE')).length||0;
            if(session.plan)info.append(node('strong',' · '+done+' из '+session.plan.units.length));
            activity.append(info);
          }
          body.append(activity);
        }
        return;
      }
      const advanced = node('details'); advanced.className='group-orchestration';
      advanced.append(node('summary','Дополнительно · ручное назначение'));
      const permissions=node('div');permissions.className='group-permissions';
      const permission = node('input'); permission.type = 'checkbox'; permission.checked = group.allowNewTasks !== false;
      permission.setAttribute('aria-label', 'Разрешить НОВЫЕ задачи оркестратора');
      permission.onchange = () => void mutate('group.update', { groupId: group.id, allowNewTasks: permission.checked });
      const label = node('label'); label.append(permission, document.createTextNode('Принимать задачи от оркестратора'));
      permissions.append(label,node('p','Разрешение действует для новых задач. Текущие продолжат работу.'));
      body.append(permissions,advanced);
      const taskDraft=taskDrafts.get(group.id)||{taskId:'',prompt:'',sessionId:taskState.sessions[0]?.sessionId||'',cwd:taskState.sessions[0]?.cwd||''};
      const sessions=node('select');sessions.setAttribute('aria-label','Оркестратор задачи');
      const permitted=taskState.sessions.filter(s=>s.groupId===group.id||s.grant?.ids.includes(group.id));
      if(!permitted.some(s=>s.sessionId===taskDraft.sessionId)) {
        taskDraft.sessionId=permitted[0]?.sessionId||'';
        taskDraft.cwd=permitted[0]?.cwd||'';
      }
      for(const session of permitted){const option=node('option',session.label || session.sessionId+' · своя группа '+session.groupId);option.value=session.sessionId;sessions.append(option);}
      sessions.value=taskDraft.sessionId;sessions.onchange=()=>{taskDraft.sessionId=sessions.value;cwd.value=taskDraft.cwd=permitted.find(s=>s.sessionId===sessions.value)?.cwd||"";taskDrafts.set(group.id,taskDraft);};
      const taskId=node('input');taskId.maxLength=80;taskId.setAttribute('aria-label','ID согласованной задачи');taskId.value=taskDraft.taskId;
      const prompt=node('textarea');prompt.maxLength=8192;prompt.setAttribute('aria-label','Задача владельца');prompt.value=taskDraft.prompt;
      const cwd=node('input');cwd.setAttribute('aria-label','Рабочая папка задачи');cwd.value=taskDraft.cwd;
      for(const [input,key] of [[taskId,'taskId'],[prompt,'prompt'],[cwd,'cwd']])input.oninput=()=>{taskDraft[key]=input.value;taskDrafts.set(group.id,taskDraft);};
      const approve=button('Назначить задачу этой группе',()=>void mutate('task.approve',{
        taskId:taskDraft.taskId,sessionId:taskDraft.sessionId,groupId:group.id,prompt:taskDraft.prompt,cwd:taskDraft.cwd,
        ...(taskState.tasks.find(t=>t.taskId===taskDraft.taskId)?{expectedRevision:taskState.tasks.find(t=>t.taskId===taskDraft.taskId).revision}:{})
      }));
      approve.disabled=!permitted.length||group.allowNewTasks!==true;
      const field = (text, control) => { const label = node('label'); label.className = 'group-field'; label.append(node('span', text), control); return label; };
      if (!permitted.length) {
        const empty = node('option', 'Нет оркестратора с доступом'); empty.value = ''; sessions.append(empty);
        advanced.append(node('p', 'Для ручного назначения нужен оркестратор с доступом к этой группе.'));
      }
      for (const control of [sessions, taskId, prompt, cwd]) control.disabled = !permitted.length;
      taskId.placeholder = 'Например: task-1'; prompt.placeholder = 'Что нужно сделать'; cwd.placeholder = 'Полный путь к рабочей папке';
      advanced.append(field('Оркестратор задачи', sessions), field('ID согласованной задачи', taskId), field('Задача владельца', prompt), field('Рабочая папка задачи', cwd), approve);
      for(const task of taskState.tasks.filter(t=>t.groupId===group.id&&!t.teamId))advanced.append(node('p',`${task.taskId} · ${task.state} · r${task.revision}`));
    }
    const metadata = metadataDrafts.get(group.id) ?? { name: group.name, color: group.color || 'mint', orientation: group.orientation || '' };
    const rename = node('input'); rename.maxLength = 60; rename.value = metadata.name;
    rename.setAttribute('aria-label', t('Новое название группы'));
    rename.oninput = () => { metadata.name = rename.value; metadataDrafts.set(group.id, metadata); };
    const color = node('select'); color.setAttribute('aria-label', t('Цвет группы'));
    for (const [token, label] of [['mint', 'Мята'], ['lavender', 'Лаванда'], ['blue', 'Голубой'], ['sand', 'Песок'], ['rose', 'Роза']]) {
      const option = node('option', t(label)); option.value = token; color.append(option);
    }
    color.value = metadata.color;
    color.onchange = () => { metadata.color = color.value; metadataDrafts.set(group.id, metadata); };
    body.append(rename, color, button(t('Сохранить оформление'), () => void mutate('group.update', {
      groupId: group.id, name: metadata.name, color: metadata.color
    })));
    if(codex){
      const models=node('fieldset');models.className='group-models';
      models.append(node('legend','Модели группы'));
      const draft=modelDrafts.get(group.id)??{codexModel:group.codexModel||'',claudeModel:group.claudeModel||''};
      const choices=[...new Set(accounts().filter(a=>group.accountIds.includes(a.id)).flatMap(a=>a.models||[]))];
      const fields=[];
      for(const [key,title,examples] of [['codexModel','Codex',choices.length?choices:['gpt-6.1-sol']],['claudeModel','Claude Code',['sonnet','opus','haiku']]]){
        const label=node('label',title),input=node('input'),list=node('datalist');
        list.id='models-'+group.id+'-'+key;
        for(const example of examples)list.append(new Option(example,example));
        input.setAttribute('list',list.id);input.setAttribute('aria-label','Модель группы '+title);
        input.placeholder='Как в CLI';input.maxLength=96;input.value=draft[key];
        input.pattern='[a-zA-Z0-9][a-zA-Z0-9._:\\x2D]{0,95}';
        input.oninput=()=>{draft[key]=input.value;modelDrafts.set(group.id,draft);savedModels=null;result.textContent=''};
        label.append(input,list);models.append(label);fields.push(input);
      }
      const result=node('span',savedModels===group.id?'Сохранено':'');result.setAttribute('role','status');
      models.append(node('p','Пустое поле оставляет выбор программе. Для Codex можно ввести gpt-6.1-sol. Доступ зависит от профиля.'),
        button('Сохранить модели',()=>{
          if(fields.some(input=>!input.reportValidity()))return;
          void mutate('group.update',{groupId:group.id,...draft});
        }),result);
      body.append(models);
    }
    body.append(node('p', t('Очередь запуска и положение карточек на доске изменяются отдельно.')));
    body.append(node('h3', 'Порядок запуска'));
    const rows = accounts();
    const list = node('ol');
    for (const [index, id] of group.accountIds.entries()) {
      const row = rows.find(a => a.id === id);
      const item = node('li', row ? row.name || row.email || row.label || id : t('Недоступный аккаунт'));
      const up = button('↑', () => {
        const ids = [...group.accountIds]; [ids[index - 1], ids[index]] = [ids[index], ids[index - 1]];
        void mutate('group.update', { groupId: group.id, accountIds: ids, expectedAccountIds: [...group.accountIds] });
      });
      up.disabled = index === 0; up.setAttribute('aria-label', t('Выше в группе')); item.append(up); list.append(item);
    }
    body.append(list);
    const memberDraft = memberDrafts.get(group.id);
    const expectedAccountIds = memberDraft?.expectedAccountIds ?? [...group.accountIds];
    const members = node('fieldset'); members.append(node('legend', t('Состав группы')));
    for (const row of rows) {
      const label = node('label'), check = node('input'); check.type = 'checkbox'; check.value = row.id;
      check.checked = (memberDraft?.ids ?? new Set(group.accountIds)).has(row.id);
      check.onchange = () => memberDrafts.set(group.id, { expectedAccountIds, ids: new Set([...members.querySelectorAll('input:checked')].map(e => e.value)) });
      label.append(check, document.createTextNode(row.name || row.email || row.label || row.id));
      members.append(label);
    }
    body.append(members, button(t('Сохранить состав'), () => {
      const chosen = [...members.querySelectorAll('input:checked')].map(e => e.value);
      const ids = [...expectedAccountIds.filter(id => !rows.some(row => row.id === id) || chosen.includes(id)), ...chosen.filter(id => !expectedAccountIds.includes(id))];
      void mutate('group.update', { groupId: group.id, accountIds: ids, expectedAccountIds });
    }));
    const extras=body.querySelector('.group-orchestration');
    if(extras)body.append(extras);
    body.append(button(t('Отменить изменения'), () => { memberDrafts.delete(group.id); metadataDrafts.delete(group.id); draw(); box.open = false; }));
    let armedAt = null;
    const remove = button(t('Удалить группу'), event => {
      if (busy || !box.open || editingGroupId !== group.id || !remove.isConnected || event.detail > 1) return;
      if (armedAt === null) {
        armedAt = performance.now(); remove.textContent = t('Подтвердить удаление группы');
        remove.setAttribute('aria-pressed', 'true'); return;
      }
      // A quick second activation is still the first gesture, not a deletion decision.
      if (performance.now() - armedAt < 600) return;
      void mutate('group.remove', { groupId: group.id, confirmed: true });
    });
    remove.addEventListener('keydown', event => {
      if (event.repeat && ['Enter', ' '].includes(event.key)) event.preventDefault();
    });
    resetRemoval = () => { armedAt = null; remove.textContent = t('Удалить группу'); remove.setAttribute('aria-pressed', 'false'); };
    resetRemoval(); body.append(remove);
  }
  async function refresh() {
    let next;
    try { next = inventoryReady() ? await rpc('group.get', { board: true }) : await rpc('group.get'); }
    catch { next = await rpc('group.get'); } // Inventory may be pending; retain the legacy groups read-only.
    if (!next || !Array.isArray(next.groups)) throw new Error('Invalid group response');
    state = next; create.disabled = false;
    if(launch){try{const tasks=await rpc('task.list');if(Array.isArray(tasks?.sessions)&&Array.isArray(tasks?.tasks))taskState=tasks;}catch{taskState={sessions:[],tasks:[]};}}
    signature = JSON.stringify([next, taskState, accounts().map(row => [row.id, row.name, row.email, row.label])]);
    if (signature !== rendered) pendingRefresh = true;
    reconcile();
  }
  function reconcile() {
    if (!pendingRefresh || interacting()) return;
    pendingRefresh = false; rendered = signature;
    draw(); redraw();
  }
  box.addEventListener('focusout', () => { setTimeout(reconcile, 0); });
  document.addEventListener('agent-limits-panel-close', () => { resetRemoval(); reconcile(); redraw(); });
  box.addEventListener('toggle', () => { if (box.open) void refresh().catch(report); else { resetRemoval(); reconcile(); } });
  let drag = null;
  function cancelDrag() {
    if (!drag) return;
    const canceled = drag; clearSnap(); drag = null; delete canceled.card.dataset.dragging;
    if (canceled.grip.hasPointerCapture(canceled.pointerId)) canceled.grip.releasePointerCapture(canceled.pointerId);
    reconcile(); redraw();
  }
  document.addEventListener('keydown', event => { if (event.key === 'Escape') cancelDrag(); });
  window.addEventListener('blur', cancelDrag);
  function decorate(card, row, group = null) {
    card.dataset.accountId = row.id; card.dataset.sourceGroupId = group?.id || '';
    const grip = button('', () => {}); grip.className = 'group-drag'; window.AgentLimitsPanels.icon(grip,'drag');
    grip.setAttribute('aria-label', t('Сгруппировать аккаунт {0}', [row.name || row.email || row.id]));
    grip.title = t('Перетащите к краю карточки; для клавиатуры используйте состав группы');
    grip.addEventListener('keydown', event => {
      if (!event.altKey || !['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(event.key) || busy) return;
      event.preventDefault(); measureBoard();
      const current = boardCells[card.dataset.instance], delta = {ArrowLeft:-1,ArrowRight:1,ArrowUp:-columns,ArrowDown:columns}[event.key], cell=current+delta;
      if (cell<0 || cell>4095 || Object.values(boardCells).includes(cell) || (Math.abs(delta)===1 && Math.floor(current/columns)!==Math.floor(cell/columns))) return;
      void mutate('group.place',{accountId:row.id,sourceGroupId:group?.id || null,cell,columns,expectedCells:{...boardCells},expectedState:JSON.stringify(state)});
    });
    let suppressClick = false;
    card.addEventListener('click', event => { if (suppressClick) { suppressClick = false; event.preventDefault(); event.stopImmediatePropagation(); } }, true);
    card.onpointerdown = event => {
      if (busy || drag || event.button !== 0 || !state || event.target.closest('input,textarea,select,[contenteditable="true"],.remove-confirmation')) return;
      measureBoard();
      const handle = grip.contains(event.target) ? grip : card;
      if (handle === grip) { event.preventDefault(); grip.focus({ preventScroll: true }); grip.setPointerCapture(event.pointerId); }
      drag = { accountId: row.id, sourceGroupId: group?.id || null, instance: card.dataset.instance,
        pointerId: event.pointerId, grip: handle, card, rect: card.getBoundingClientRect(), moved: false, x: event.clientX, y: event.clientY, point: [event.clientX, event.clientY], target: null, geometry: boardGeometry(),
        expectedState: JSON.stringify(state), expectedCells: { ...boardCells }, columns };
    };
    card.onpointermove = event => {
      if (!drag || drag.pointerId !== event.pointerId) return;
      measureBoard(); if (!drag) return;
      clearSnap(); drag.point = [event.clientX, event.clientY];
      if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 6 || drag.columns !== columns) return;
      event.preventDefault(); drag.moved = true; card.dataset.dragging = '';
      if (!drag.grip.hasPointerCapture(event.pointerId)) drag.grip.setPointerCapture(event.pointerId);
      const origin = drag.expectedCells[drag.instance];
      // The card, not the grab point, crosses a cell boundary. Keep short exits in place.
      const vacant = vacantTarget(event.clientX - drag.x, event.clientY - drag.y);
      const hits = [...surface.querySelectorAll('.account[data-cell]')].filter(card => card.dataset.instance !== drag.instance).map(candidate => {
        const rect = candidate.getBoundingClientRect();
        const x = Math.max(rect.left - event.clientX, 0, event.clientX - rect.right);
        const y = Math.max(rect.top - event.clientY, 0, event.clientY - rect.bottom);
        return { candidate, rect, distance: Math.hypot(x, y), withinHalo: x <= 18 && y <= 18 };
      }).filter(hit => hit.withinHalo).sort((a,b) => a.distance - b.distance ||
        Number(a.candidate.dataset.cell) - Number(b.candidate.dataset.cell) || a.candidate.dataset.instance.localeCompare(b.candidate.dataset.instance));
      // Resolve geometry first. A blocked chosen target never falls through to a neighbor's halo.
      if (hits.length) {
        const { candidate, rect } = hits[0];
        const dx = (event.clientX-(rect.left+rect.width/2))/rect.width, dy = (event.clientY-(rect.top+rect.height/2))/rect.height;
        if (Math.max(Math.abs(dx),Math.abs(dy)) < .28) return; // Occupied cell center is a collision, not a snap target.
        if (candidate.classList.contains('missing-account') || candidate.dataset.accountId === drag.accountId) return;
        const orientation = Math.abs(dx) >= Math.abs(dy) ? 'horizontal' : 'vertical';
        const side = (orientation === 'horizontal' ? dx : dy) < 0 ? 'before' : 'after';
        let cell = origin, target = {};
        if (drag.sourceGroupId) {
          if (candidate.dataset.sourceGroupId === drag.sourceGroupId) return;
        } else {
          const slot=Number(candidate.dataset.cell), delta=side === 'before' ? -1 : 1;
          cell = slot + delta*(orientation === 'horizontal' ? 1 : columns);
          if (cell < 0 || (orientation === 'horizontal' && Math.floor(cell/columns)!==Math.floor(slot/columns)) ||
              Object.entries(drag.expectedCells).some(([key,value])=>value===cell&&key!==drag.instance)) return;
          target = { targetGroupId: candidate.dataset.sourceGroupId || null, targetAccountId: candidate.dataset.accountId };
        }
        drag.target = { cell, ...target };
        candidate.dataset.snapAxis = orientation; candidate.dataset.snapSide = side;
        candidate.dataset.snapLabel = drag.sourceGroupId ? t('Отсоединить от группы') : t('Присоединить к группе');
        showSnap(cell, drag.sourceGroupId ? 'detach' : 'attach'); return;
      }
      if (drag.sourceGroupId && vacant) {
        const cell = vacant.short ? origin : vacant.cell;
        drag.target = { cell }; showSnap(cell, cell === origin ? 'detach' : 'detach-move'); return;
      }
      if (vacant && !vacant.short) {
        drag.target={cell:vacant.cell}; showSnap(vacant.cell,'move');
      }
    };
    card.onpointerup = event => {
      if (!drag || drag.pointerId !== event.pointerId) return;
      measureBoard(); if (!drag) return;
      if (Math.hypot(event.clientX - drag.point[0], event.clientY - drag.point[1]) > .5) card.onpointermove(event);
      if (!drag) return;
      const params = drag.target && drag.columns === columns ? { accountId: drag.accountId, sourceGroupId: drag.sourceGroupId,
        expectedState: drag.expectedState, expectedCells: drag.expectedCells, columns: drag.columns, ...drag.target } : null;
      const moved = drag.moved; clearSnap(); drag = null; delete card.dataset.dragging;
      suppressClick = moved;
      if (params) void mutate('group.place', params); else if (moved) { reconcile(); redraw(); }
    };
    card.onpointercancel = cancelDrag;
    card.onlostpointercapture = cancelDrag;
    card.querySelector('.account-header').prepend(grip);
    return card;
  }
  function cellMetrics() {
    const first=surface.querySelector('.account[data-cell]'); if (!first) return null;
    const cardStyle=getComputedStyle(first), style=getComputedStyle(surface);
    // Drawing and snap overlays use local CSS pixels, not ancestor-scaled client rectangles.
    return { width:parseFloat(cardStyle.width), height:parseFloat(cardStyle.height),
      gapX:parseFloat(style.columnGap)||0, gapY:parseFloat(style.rowGap)||0 };
  }
  function vacantTarget(dx, dy) {
    const metrics = cellMetrics(); if (!metrics) return null;
    const bounds = surface.getBoundingClientRect(), scale = bounds.width / parseFloat(getComputedStyle(surface).width);
    const left = (drag.rect.left + dx - bounds.left) / scale, top = (drag.rect.top + dy - bounds.top) / scale;
    const pitchX = metrics.width + metrics.gapX, pitchY = metrics.height + metrics.gapY;
    const origin = drag.expectedCells[drag.instance], occupied = new Set(Object.values(drag.expectedCells));
    const horizontal = Math.abs(dx) / metrics.width >= Math.abs(dy) / metrics.height;
    const choices = [];
    for (let y = Math.max(0, Math.floor(top / pitchY)); y <= Math.floor((top + metrics.height) / pitchY); y++) {
      for (let x = Math.max(0, Math.floor(left / pitchX)); x <= Math.min(columns - 1, Math.floor((left + metrics.width) / pitchX)); x++) {
        const cell = y * columns + x;
        if (cell === origin || cell > 4095 || occupied.has(cell)) continue;
        const overlapX = Math.max(0, Math.min(left + metrics.width, x * pitchX + metrics.width) - Math.max(left, x * pitchX));
        const overlapY = Math.max(0, Math.min(top + metrics.height, y * pitchY + metrics.height) - Math.max(top, y * pitchY));
        // Native pointer coordinates are quantized at a scaled iframe boundary (one CSS pixel).
        if (overlapX > 1e-6 && overlapY > 1e-6) choices.push({ cell, area: overlapX * overlapY,
          short: horizontal ? overlapX <= metrics.width * .25 + 1 : overlapY <= metrics.height * .25 + 1 });
      }
    }
    return choices.sort((a,b) => b.area-a.area || a.cell-b.cell)[0] || null;
  }
  function showSnap(cell, mode) {
    const metrics=cellMetrics(); if (!metrics) return;
    const preview=node('div'); preview.className='board-snap'; preview.dataset.mode=mode; preview.setAttribute('aria-hidden','true');
    Object.assign(preview.style,{left:`${cell%columns*(metrics.width+metrics.gapX)}px`,top:`${Math.floor(cell/columns)*(metrics.height+metrics.gapY)}px`,width:`${metrics.width}px`,height:`${metrics.height}px`});
    surface.append(preview);
    for (const axis of ['x','y']) {
      const guide = node('div'); guide.className = 'board-guide'; guide.dataset.axis = axis; guide.setAttribute('aria-hidden','true');
      Object.assign(guide.style, axis === 'x' ? {left:`${parseFloat(preview.style.left)+metrics.width/2}px`,height:`${surface.clientHeight}px`} : {top:`${parseFloat(preview.style.top)+metrics.height/2}px`,width:`${surface.clientWidth}px`});
      surface.append(guide);
    }
  }
  function clearSnap() {
    if (drag) drag.target = null;
    surface.querySelectorAll('.board-snap,.board-guide').forEach(e=>e.remove());
    for (const card of panel.querySelectorAll('[data-snap-axis]')) {
      delete card.dataset.snapAxis; delete card.dataset.snapSide; delete card.dataset.snapLabel;
    }
  }
  const board = window.AgentLimitsBoard;
  const surface = panel.querySelector('[data-field="accounts"]');
  const groupPanels = node('div'); groupPanels.className = 'group-panels'; surface.before(groupPanels);
  let boardCells = {}, columns = 1, paintedGeometry = null;
  const titleMeasure=document.createElement('canvas').getContext('2d');
  function boardGeometry() {
    const rect = surface.getBoundingClientRect(), card = surface.querySelector('.account[data-cell]')?.getBoundingClientRect();
    const style = getComputedStyle(surface);
    return JSON.stringify([rect.x, rect.y, rect.width, rect.height, style.gridTemplateColumns, style.gridAutoRows,
      style.columnGap, style.rowGap, card?.width, card?.height]);
  }
  function measureBoard() {
    columns = getComputedStyle(surface).gridTemplateColumns.match(/\d+(?:\.\d+)?px/g)?.length || 1;
    const geometry=boardGeometry();
    if (drag) {
      if (drag.geometry !== geometry) cancelDrag();
      return;
    }
    // A render replaces the SVG. Pointer events alone never need to rebuild it.
    if (paintedGeometry===geometry && surface.querySelector('.region-layer')) return;
    surface.style.setProperty('--board-columns', columns);
    drawRegions();
    paintedGeometry=geometry;
  }
  function drawRegions() {
    surface.querySelector('.region-layer')?.remove();
    const cards = [...surface.querySelectorAll('.account[data-cell]')];
    if (!cards.length || surface.getBoundingClientRect().width <= 0) return;
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.classList.add('region-layer'); svg.setAttribute('aria-hidden', 'true');
    const metrics=cellMetrics(); if (!metrics) return;
    svg.setAttribute('width', String(surface.clientWidth)); svg.setAttribute('height', String(surface.scrollHeight));
    for (const group of state?.groups || []) {
      const slots = cards.filter(c => c.dataset.sourceGroupId === group.id).map(c => Number(c.dataset.cell));
      const edges = board.edges(slots, columns);
      if (!edges.length) continue;
      const container = panel.querySelector(`.account-group[data-group-id="${group.id}"]`);
      let tab=null;
      if (container) {
        const row = Math.min(...slots.map(cell => Math.floor(cell / columns)));
        const anchor = cards.filter(c => c.dataset.sourceGroupId === group.id && Math.floor(Number(c.dataset.cell) / columns) === row)
          .sort((a,b) => Number(a.dataset.cell) - Number(b.dataset.cell))[0];
        const bounds = surface.getBoundingClientRect(), rect = anchor.getBoundingClientRect();
        const scale = bounds.width / parseFloat(getComputedStyle(surface).width);
        const col=Number(anchor.dataset.cell)%columns;
        let run=1;
        while(col+run<columns&&slots.includes(row*columns+col+run))run++;
        const available=metrics.width+18+(run-1)*(metrics.width+metrics.gapX);
        container.dataset.region = 'true';
        // Flex scrollWidth includes surplus space. Measure only the actual label.
        const titleStyle=getComputedStyle(container.querySelector('h2'));
        titleMeasure.font=titleStyle.fontWeight+' '+titleStyle.fontSize+' '+titleStyle.fontFamily;
        const natural=Math.ceil(titleMeasure.measureText(group.name).width)+132;
        const width=Math.min(available,Math.max(metrics.width+18,Math.min(385,natural)));
        tab={row,col,width,height:26};
        Object.assign(container.style, {left:`${(rect.left-bounds.left)/scale-9}px`,top:`${(rect.top-bounds.top)/scale-35}px`,width:`${width}px`});
        if (container.parentElement !== surface) {
          const focused = container.contains(document.activeElement) ? document.activeElement : null;
          const selection = focused && typeof focused.setSelectionRange === 'function' && focused.selectionStart !== null ? [focused.selectionStart, focused.selectionEnd] : null;
          surface.append(container);
          if (focused) { focused.focus({preventScroll:true}); if (selection) focused.setSelectionRange(...selection); }
        }
      }
      const path = document.createElementNS(svg.namespaceURI, 'path');
      path.classList.add('region-contour'); path.dataset.regionGroupId = group.id;
      path.dataset.selected = String(state.selected === group.id);
      path.dataset.edges = JSON.stringify(edges);
      path.setAttribute('d', board.contours(slots, columns, metrics.width, metrics.height, metrics.gapX, metrics.gapY,tab).join(' '));
      const color=palette[group.color || 'mint'];
      path.setAttribute('stroke', color); path.setAttribute('fill', color); path.setAttribute('fill-rule','evenodd'); svg.append(path);
    }
    surface.append(svg);
  }
  new ResizeObserver(measureBoard).observe(surface);
  function render(rows, renderCard) {
    const current = state || { groups: [], selected: null };
    const groups = current.groups;
    if (box.parentElement !== panel && !groups.some(g => g.id === editingGroupId)) { panel.prepend(box); box.open = false; editingGroupId = null; }
    boardCells = board.cells(current, rows.map(r => r.id));
    const controls = groups.map(group => {
      const container = node('div'); container.className = 'account-group'; container.dataset.groupId = group.id;
      container.dataset.empty = String(group.accountIds.length === 0);
      container.dataset.orientation = group.orientation || 'grid'; container.dataset.color = group.color || 'mint';
      container.dataset.selected = String(current.selected === group.id);
      container.style.setProperty('--group-accent', palette[container.dataset.color]);
      const header = node('div'); header.className = 'group-heading'; header.append(node('h2', group.name));
      const count = node('span', String(group.accountIds.length)); count.className = 'group-count'; header.append(count);
      const choose = button(t(current.selected === group.id ? 'Группа выбрана' : 'Выбрать группу'), () => void mutate('group.select', { groupId: group.id }));
      choose.setAttribute('aria-label', choose.textContent);
      choose.setAttribute('aria-pressed', String(current.selected === group.id)); header.append(choose);
      if (launch) {
        const terminal = button(t('Терминал'), async event => {
          if (launching.has(group.id) || event.detail > 1) return;
          launching.add(group.id); terminal.disabled = true;
          try { await launch(group.id); } catch { report(); }
          finally { launching.delete(group.id); terminal.disabled = false; }
        });
        terminal.className = 'group-terminal'; terminal.disabled = launching.has(group.id) || !group.accountIds.length;
        terminal.setAttribute('aria-label', t('Терминал')); header.append(terminal);
      }
      const edit = () => { if (busy) return; teamMode=false; editingGroupId = group.id; draw(); container.append(box); window.AgentLimitsPanels.open(box, document.activeElement); };
      if(launch&&coordinate){
        const actions=node('div'); actions.className='group-launch-actions';
        const teamButton=button('Оркестратор',event=>{
          if(busy||launching.has(group.id))return;
          teamMode=true;editingGroupId=group.id;teamDrafts.delete(group.id);
          draw();container.append(box);window.AgentLimitsPanels.open(box,event.currentTarget);
          void refresh().then(()=>{
            if(box.open&&teamMode&&editingGroupId===group.id&&!teamDrafts.get(group.id)?.ids.size&&!launching.has(group.id)&&!body.querySelector('.group-coordinator[hidden]'))draw();
          }).catch(report);
        });
        teamButton.className='open-team';teamButton.disabled=!group.accountIds.length;
        teamButton.title='Оркестратор · разделить задачу между группами';
        teamButton.setAttribute('aria-label','Оркестратор');
        const {icon}=window.AgentLimitsPanels;
        const term=header.querySelector('.group-terminal');
        term.title='Терминал · запустить Hermes на этой группе';
        icon(term,'terminal');
        icon(teamButton,'team');
        actions.append(header.querySelector('.group-terminal'),teamButton);
        header.append(actions);
      }
      const rename = () => { edit(); const input = body.querySelector('[aria-label="'+t('Новое название группы')+'"]'); input?.focus({preventScroll:true}); input?.select(); };
      const title = header.querySelector('h2'); title.title=group.name; title.tabIndex = 0; title.ondblclick = rename; title.onkeydown = event => { if (event.key === 'F2' || event.key === 'Enter') { event.preventDefault(); rename(); } };
      const add = button('', edit); add.className = 'group-edit group-settings'; add.setAttribute('aria-label',t('Состав группы')); add.title = t('Настройки группы'); window.AgentLimitsPanels.icon(add,'settings'); header.append(add);
      container.append(header); if (editingGroupId === group.id && !box.closest('dialog[open]')) container.append(box);
      return container;
    });
    groupPanels.replaceChildren(...controls);
    const cards = board.instances(current, rows.map(r => r.id)).map(instance => {
      const group = groups.find(g => g.id === instance.groupId) || null;
      const ordered = group ? group.accountIds.map((id,i) => ({ ...rows.find(r => r.id === id), id, position: i+1 })) : rows;
      const row = ordered.find(r => r.id === instance.accountId);
      let card;
      if (!rows.some(r => r.id === instance.accountId)) { card = node('article', t('Недоступный аккаунт')); card.className = 'account missing-account'; }
      else card = decorate(renderCard(row, ordered, group), row, group);
      card.dataset.instance = instance.key; card.dataset.accountId = instance.accountId; card.dataset.sourceGroupId = instance.groupId || '';
      card.dataset.cell = boardCells[instance.key];
      card.style.order = String(boardCells[instance.key]);
      return card;
    });
    const occupied = new Set(cards.map(card => Number(card.dataset.cell)));
    for (let cell = 0; cell < Math.max(-1, ...occupied); cell++) if (!occupied.has(cell)) {
      const vacancy = node('span'); vacancy.className = 'board-vacancy'; vacancy.setAttribute('aria-hidden', 'true');
      vacancy.style.order = String(cell); cards.push(vacancy);
    }
    queueMicrotask(measureBoard);
    return cards.sort((a,b) => Number(a.style.order) - Number(b.style.order));
  }
  function interacting() { return Boolean(drag) || (!busy && Boolean(window.AgentLimitsPanels.active())); }
  const placements = id => state ? board.instances(state, [id]).filter(i => i.accountId === id).map(i => i.key) : [];
  return { refresh, render, interacting, placements, all: () => state?.groups ?? [], selected: () => state?.groups.find(g => g.id === state.selected) ?? null };
};

