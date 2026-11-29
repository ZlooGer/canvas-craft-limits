'use strict';
const host = window.CanvasTTYPlugin;
const refresh = document.querySelector('#refresh');
const accounts = document.querySelector('#accounts');
const status = document.querySelector('#status');
const updated = document.querySelector('#updated');
const model = document.querySelector('#model');
const action = document.querySelector('#action');
const dateFormat = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'short', timeStyle: 'medium' });
const resetFormat = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'short', timeStyle: 'short' });
const statusText = {empty: 'Обновите данные.', loading: 'Проверяем Codex…', noAccounts: 'Добавьте аккаунт и войдите через Codex.', ok: 'Лимиты Codex · данные по каждому профилю.'};
const states = { SIGNED_OUT: 'нужен вход', DEAD: 'проверка не удалась', LIMITED: 'лимит исчерпан', UNKNOWN: 'лимиты не подтверждены', READY: 'доступен' };
let last = { accounts: [], lastSuccess: null };
let timer, busy = false, changingPriority = false, dragging = null, editingLabel = null;
const names = row => row.name || row.email || `Аккаунт ${row.number}`;
const rpc = (method, params) => host.service.request('craft-usage', method, params);
function element(tag, text = '') {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}
function metric(label, used, period, resetAt) {
  const block = element('div');
  block.className = `metric metric--${period}`;
  const ring = element('dd');
  ring.className = 'ring';
  const valid = Number.isInteger(used) && used >= 0 && used <= 100;
  const remaining = valid ? 100 - used : 0;
  ring.toggleAttribute('data-low', valid && remaining <= 15);
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 64 64');
  svg.setAttribute('aria-hidden', 'true');
  for (const kind of ['track', 'fill']) {
    const circle = document.createElementNS(svg.namespaceURI, 'circle');
    for (const [key, value] of Object.entries({cx: 32, cy: 32, r: 28, pathLength: 100})) {
      circle.setAttribute(key, String(value));
    }
    circle.setAttribute('class', kind);
    if (kind === 'fill') circle.setAttribute('stroke-dasharray', `${remaining} 100`);
    svg.append(circle);
  }
  ring.append(svg, element('strong', valid ? `${remaining}%` : '—'));
  block.append(element('dt', label), ring);
  if (Number.isFinite(resetAt)) {
    const resetTime = element('dd', `Сброс ${resetFormat.format(resetAt)}`);
    resetTime.className = 'metric-reset';
    block.append(resetTime);
  }
  return block;
}
function button(text, label, fn) {
  const b = element('button', text);
  b.type = 'button';
  b.title = label;
  b.setAttribute('aria-label', label);
  b.addEventListener('click', fn);
  return b;
}
async function mutate(method, params, refresh = false) {
  try {
    const result = await rpc(method, params);
    action.textContent = method === 'profile.login' ? 'Завершите вход в браузере, затем нажмите «Обновить».' :
      method === 'craft.launch' ? 'Craft запущен с выбранным профилем.' :
      method === 'profile.select' ? 'Профиль выбран для следующего запуска Craft.' : '';
    return result;
  } catch {
    action.textContent = method === 'craft.launch' ? 'Не удалось запустить Craft. Выберите проверенный профиль и закройте Craft, если он уже открыт.' : 'Не удалось выполнить действие.';
    return null;
  } finally {
    try { last = await rpc(refresh ? 'usage.refresh' : 'usage.get'); draw(last); }
    catch { /* keep the last snapshot */ }
    if (refresh) { clearTimeout(timer); timer = setTimeout(() => void sync('usage.get'), 750); }
  }
}
function rename(row, title) {
  if (editingLabel !== null || dragging !== null) return;
  editingLabel = row.id;
  const input = element('input');
  input.className = 'account-name-input';
  input.value = names(row);
  input.maxLength = 60;
  input.setAttribute('aria-label', 'Название аккаунта');
  title.replaceWith(input);
  input.focus(); input.select();
  async function finish(save) {
    if (editingLabel !== row.id) return;
    if (save && input.value !== names(row)) {
      input.disabled = true;
      await mutate('profile.rename', { accountId: row.id, name: input.value });
    }
    editingLabel = null;
    draw(last);
  }
  input.onkeydown = e => {
    if (!['Enter','Escape'].includes(e.key)) return;
    e.preventDefault(); void finish(e.key === 'Enter');
  };
  input.onblur = () => void finish(true);
}
function draw(snapshot) {
  if (editingLabel !== null) return;
  model.hidden = true;
  const ordered = [...snapshot.accounts].sort((a, b) => (a.position ?? Infinity) - (b.position ?? Infinity));
  accounts.replaceChildren(...ordered.map(row => {
    const card = element('article');
    card.className = 'account';
    const header = element('div');
    header.className = 'account-header';
    const title = element('h2', names(row));
    const pencil = button('✎', 'Переименовать аккаунт', () => rename(row, title));
    pencil.className = 'name-action';
    const movable = Number.isInteger(row.position) && true;
    if (movable && !changingPriority) {
      const grip = element('button', '⠿');
      grip.type = 'button';
      grip.className = 'reorder';
      grip.draggable = true;
      grip.title = 'Перетащите на нужную карточку или нажмите Alt и стрелку';
      grip.setAttribute('aria-label', 'Изменить позицию ' + names(row));
      grip.addEventListener('dragstart', event => {
        dragging = row.id;
        event.dataTransfer.setData('text/plain', 'account');
        event.dataTransfer.effectAllowed = 'move';
      });
      grip.addEventListener('dragend', () => { dragging = null; draw(last); });
      grip.addEventListener('keydown', event => {
        if (!event.altKey || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
        event.preventDefault();
        const position = row.position + (event.key === 'ArrowLeft' ? -1 : 1);
        const target = ordered.find(item => item.position === position);
        if (target) void setPriority(row, grip, target.id);
      });
      card.addEventListener('dragover', event => {
        if (!dragging || dragging === row.id) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        card.classList.add('drop-target');
      });
      card.addEventListener('dragleave', event => {
        if (!card.contains(event.relatedTarget)) card.classList.remove('drop-target');
      });
      card.addEventListener('drop', event => {
        if (!dragging || dragging === row.id) return;
        event.preventDefault();
        const selected = ordered.find(item => item.id === dragging);
        dragging = null;
        card.classList.remove('drop-target');
        if (selected) void setPriority(selected, grip, row.id);
      });
      header.append(grip);
    }
    header.append(title, pencil);
    if (row.name) {
      const reset = button('↶', 'Восстановить исходное название', () => void mutate('profile.rename', { accountId: row.id, name: null }));
      reset.className = 'name-action'; header.append(reset);
    }
    if (Number.isInteger(row.position)) {
      const badge = element('span', `№ ${row.position}`);
      badge.className = 'position';
      badge.title = 'Позиция в очереди Craft';
      header.append(badge);
    }
    const list = element('dl');
    list.append(metric('5 часов', row.fiveHour, 'short', row.fiveHourReset), metric('Неделя', row.weekly, 'week', row.weeklyReset));
    card.append(header, list);
    if (Object.hasOwn(states, row.status)) {
      const state = element('small', states[row.status]);
      state.className = 'account-state';
      header.insertBefore(state, header.children[1] ?? null);
    }
    const controls = element('div'); controls.className = 'craft-actions';
    const select = button(row.active ? 'Выбран' : 'Выбрать', 'Выбрать для следующего запуска Craft', () => void mutate('profile.select', { accountId: row.id }));
    select.disabled = row.active || !['READY','UNKNOWN'].includes(row.status);
    if (row.active && row.status === 'LIMITED') {
      const next = ordered.find(p => !p.active && p.status === 'READY');
      const hint = element('p', next ? `Лимит исчерпан. Следующий доступный по очереди: ${names(next)}. Выберите его вручную или дождитесь сброса.` : 'Лимит исчерпан. Дождитесь сброса.');
      controls.append(hint);
    }
    const login = button('Войти', 'Войти в Codex для этого профиля', () => void mutate('profile.login', { accountId: row.id }, true));
    controls.append(select, login);
    card.append(controls);
    return card;
  }));
  updated.textContent = Number.isFinite(snapshot.lastSuccess) ? dateFormat.format(snapshot.lastSuccess) : '—';
  if (Number.isFinite(snapshot.lastSuccess)) updated.dateTime = new Date(snapshot.lastSuccess).toISOString();
  else updated.removeAttribute('datetime');
}
function message(text, error) {
  status.textContent = text;
  status.toggleAttribute('data-error', error);
}
async function setPriority(row, button, targetId) {
  if (changingPriority) return;
  changingPriority = true;
  button.disabled = true;
  try { await mutate('priority.set', { accountId: row.id, targetId }); }
  finally { changingPriority = false; draw(last); }
}
async function sync(method, initial = false) {
  if (busy) return;
  busy = true;
  clearTimeout(timer);
  refresh.disabled = true;
  try {
    let result = await rpc(method);
    if (initial && !document.hidden && (result.status === 'empty' || result.status === 'stale')) {
      result = await rpc('usage.refresh');
    }
    last = result;
    draw(last);
    const waiting = last.status === 'loading' || last.creditsPending || last.orderPending;
    const failed = !['ok', 'accountsOnly', 'noAccounts', 'partial'].includes(last.status);
    const cooled = method === 'usage.refresh' && last.retryAfterMs > 0 && !waiting && failed;
    message(`${statusText[last.status] ?? statusText.failed}${cooled ? ` Повтор через ${Math.ceil(last.retryAfterMs / 1000)} с.` : ''}`,
      failed && !waiting);
    if (!document.hidden) {
      if (waiting) timer = setTimeout(() => void sync('usage.get'), 750);
      else timer = setTimeout(() => void sync('usage.refresh'), last.freshForMs > 0 ? last.freshForMs + 50 : 300_000);
    }
  } catch (error) {
    if (!document.hidden) timer = setTimeout(() => void sync('usage.get', true), 300_000);
    const blocked = /native code is turned off|trust.*service|service.*trust|digest/i.test(String(error?.message));
    message(blocked ? 'CanvasTTY заблокировал сервис. Проверьте разрешение нативного кода плагина в настройках.'
      : 'Сервис недоступен. При наличии показаны последние данные.', true);
  } finally {
    busy = false;
    refresh.disabled = false;
  }
}
refresh.addEventListener('click', () => void sync('usage.refresh'));
document.addEventListener('visibilitychange', () => {
  clearTimeout(timer);
  if (!document.hidden) void sync('usage.get', true);
});
const pin = document.querySelector('#pin');
function applyPin() {
  document.documentElement.toggleAttribute('data-movable', !pin.checked && !document.querySelector('#pin-control').hidden);
  window.parent.postMessage({source: 'canvastty-plugin', type: 'position-pin', pinned: pin.checked}, '*');
}
window.addEventListener('message', event => {
  if (event.source !== window.parent || event.data?.source !== 'canvastty-host' || event.data.type !== 'limits-pin-supported') return;
  document.querySelector('#pin-control').hidden = false;
  applyPin();
});
host.storage.get('positionPinned').then(value => {
  pin.checked = value === true;
  applyPin();
}).catch(() => {}).finally(() => { pin.disabled = false; });
pin.addEventListener('change', async () => {
  pin.disabled = true;
  try { await host.storage.set('positionPinned', pin.checked); }
  catch {
    pin.checked = !pin.checked;
    action.textContent = 'Не удалось сохранить фиксацию.';
  } finally {
    applyPin();
    pin.disabled = false;
  }
});

const moveHandle = document.querySelector('#move-handle');
let movePointer = null;
function sendMove(phase, event) {
  window.parent.postMessage({source: 'canvastty-plugin', type: 'mascot-drag', phase,
    x: event.screenX, y: event.screenY, pointerId: event.pointerId}, '*');
}
moveHandle.addEventListener('pointerdown', event => {
  if (pin.checked || document.querySelector('#pin-control').hidden || event.button !== 0 || movePointer !== null) return;
  event.preventDefault();
  movePointer = event.pointerId;
  moveHandle.setPointerCapture(event.pointerId);
  sendMove('start', event);
});
moveHandle.addEventListener('pointermove', event => {
  if (event.pointerId === movePointer) sendMove('move', event);
});
for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
  moveHandle.addEventListener(type, event => {
    if (movePointer !== event.pointerId) return;
    movePointer = null;
    sendMove('end', event);
  });
}

document.querySelector('#add').onclick = () => void mutate('profile.add', null, true);
document.querySelector('#launch').onclick = () => void mutate('craft.launch', null);
void sync('usage.get', true);
