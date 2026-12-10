'use strict';
window.AgentLimitsRelay = function ({ panel, rpc, t, group, groupId = group?.()?.id, accounts = () => [], isOrphan, report }) {
  const node = (tag, text) => { const e = document.createElement(tag); if (text) e.textContent = text; return e; };
  const details = node('details'), summary = node('summary', t(isOrphan ? 'Эстафеты удалённых групп' : 'Эстафета задачи'));
  details.className = 'task-relay'; details.append(summary);
  if (!isOrphan) window.AgentLimitsPanels.bind(details);
  if (isOrphan) { details.classList.add('orphan-relay'); details.open = true; details.hidden = true; }
  else details.append(node('p', t('Передача при остатке 5%: только после проверенной контрольной точки и остановки первого исполнителя. Без циклического возврата.')));
  const form = node('form'), fields = {};
  for (const [key, label, multiline, max] of [['cwd', 'Рабочая папка задачи', false, 4096], ['title', 'Название терминала', false, 60],
    ['task', 'Задание эстафеты', true, 4000], ['requirements', 'Ограничения задачи', true, 4000]]) {
    const wrap = node('label', t(label)), input = node(multiline ? 'textarea' : 'input');
    input.setAttribute('aria-label', t(label)); input.required = true; input.maxLength = max; wrap.append(input); form.append(wrap); fields[key] = input;
  }
  const selected = node('p'), submit = node('button', t('Запустить задачу в эстафете'));
  submit.type = 'submit'; form.append(selected, submit); if (!isOrphan) details.append(form);
  const list = node('ul'); list.dataset.relayList = ''; details.append(list); panel.append(details);
  let busy = false, pending = true;
  submit.disabled = true;
  const updateSelection = () => {
    const selectedGroup=group?.();
    const first = selectedGroup?.accountIds.map(id=>accounts().find(row=>row.id===id)).find(row=>row?.status==='READY');
    selected.textContent=t('Группа: {0}. Аккаунт: {1}. Папка: {2}.',[selectedGroup?.name || t('Не выбрана'), first ? first.name || first.email || first.label || t('Первый доступный в очереди') : t('Первый доступный в очереди'),fields.cwd.value || t('Не указана')]);
    if (!selectedGroup?.accountIds.length) selected.textContent+=' '+t('Добавьте аккаунт в эту группу.');
    if (pending) selected.textContent+=' '+t('Проверяем готовность сервиса…');
    submit.title=pending ? t('Дождитесь проверки сервиса.') : !selectedGroup?.accountIds.length ? t('Добавьте аккаунт в эту группу.') : '';
  };
  form.addEventListener('input',updateSelection);
  form.onsubmit = async event => {
    event.preventDefault(); if (isOrphan || busy || pending) return;
    const selectedGroup = group(); if (!selectedGroup?.accountIds.length) { report('START_NOT_CONFIRMED'); return; }
    busy = true; submit.disabled = true;
    try {
      await rpc('relay.start', { ...Object.fromEntries(Object.entries(fields).map(([key, input]) => [key, input.value])), groupId: selectedGroup.id });
      await refresh();
    } catch { report('START_NOT_CONFIRMED'); }
    finally { busy = false; submit.disabled = pending || !group()?.accountIds.length; }
  };
  async function refresh(snapshot) {
    const state = snapshot ?? await rpc('relay.get');
    if (!Array.isArray(state?.tasks)) throw new Error('Invalid relay response');
    pending = Boolean(state.pending);
    if (!isOrphan) {
      updateSelection();
      submit.disabled = busy || pending || !group()?.accountIds.length;
    }
    const tasks = state.tasks.filter(task => isOrphan ? isOrphan(task.groupId) : task.groupId === groupId);
    if (isOrphan) details.hidden = tasks.length === 0;
    list.replaceChildren(...tasks.map(task => {
      const phases = {running:t('Исполнитель работает'),checkpoint:t('Готовится контрольная точка'),blocked:t('Требуется проверка'),disabled:t('Эстафета отключена'),starting:t('Запускается исполнитель'),handoff:t('Передача следующему аккаунту')};
      const item = node('li', `${task.baseTitle} · ${phases[task.phase] || t('Требуется проверка')}${isOrphan ? ` · ${task.groupId}` : ''}`);
      const technical = node('details'), label = node('summary',t('Технические подробности')); technical.append(label,node('code',task.code)); item.append(technical);
      if (task.phase === 'blocked' || task.code === 'RELEASE_NOT_CONFIRMED') report(task.code, task.history.at(-1)?.at);
      if (task.phase !== 'disabled' || task.code !== 'DISABLED') {
        const disable = node('button', t('Отключить эстафету')); disable.type = 'button';
        disable.onclick = async () => { disable.disabled = true; try { await rpc('relay.disable', { taskId: task.id }); } catch { report('RELEASE_NOT_CONFIRMED'); } finally { await refresh().catch(() => { disable.disabled = false; report('RELAY_UNAVAILABLE'); }); } };
        item.append(disable);
      }
      return item;
    }));
    if (state.error) report(state.error);
  }
  details.addEventListener('toggle', () => { if (details.open) void refresh().catch(() => report('RELAY_UNAVAILABLE')); });
  return { refresh, element: details };
};
