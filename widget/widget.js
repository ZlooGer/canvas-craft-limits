'use strict';
(async () => {
  await window.AgentLimitsI18n.ready;
  const { t, dateFormatter } = window.AgentLimitsI18n;
  window.AgentLimitsI18n.translateDOM();
const host = window.CanvasTTYPlugin;
async function migrateLegacy() {
  const marker = 'hermes-legacy-imported';
  if (await host.storage.get(marker)) return;
  const legacy = await host.service.request('hermes-usage', 'settings.legacy');
  for (const key of ['account-display-names-by-id', 'account-display-names',
    'account-display-numbers-by-id', 'account-subscription-end-dates', 'positionPinned']) {
    if (Object.hasOwn(legacy, key) && (await host.storage.get(key)) == null) {
      await host.storage.set(key, legacy[key]);
    }
  }
  await host.storage.set(marker, true);
}
const migration = migrateLegacy().catch(() => false);
const loginMessages = {
  browserOpened: t("Страница входа открыта. Завершите вход в браузере, затем нажмите «Обновить»."),
  completed: t("Вход завершён. Обновляем список аккаунтов."),
  pending: t("Открытие браузера пока не подтверждено. Если страница входа появилась, завершите вход и нажмите «Обновить»."),
  missing: t("Hermes не найден. Проверьте установку в %LOCALAPPDATA%\\hermes\\bin."),
  browserUnavailable: t("Hermes не смог открыть браузер. Проверьте браузер по умолчанию в Windows."),
  failed: t("Hermes завершил команду входа с ошибкой. Повторите попытку."),
};
function createPanel(panel, craft) {
const commands = panel.querySelector('.panel-actions');
document.querySelector('#panel-commands').append(commands);
const field = name => panel.querySelector(`[data-field="${name}"]`) ?? commands.querySelector(`[data-field="${name}"]`);
const refresh = field('refresh'), accounts = field('accounts'), status = field('status');
const updated = field('updated'), model = field('model'), action = field('action');
const rpc = (method, params) => host.service.request(craft ? 'craft-usage' : 'hermes-usage', method, params);
const visible = () => !panel.hidden && !document.hidden;
const dateFormat = dateFormatter({ dateStyle: 'short', timeStyle: 'medium' });
const resetFormat = dateFormatter({ dateStyle: 'short', timeStyle: 'short' });
const statusText = {
  empty: t("Нет данных. Нажмите «Обновить»."),
  loading: t("Получаем данные из Hermes…"),
  accountsOnly: t("Аккаунты и порядок загружены. Лимиты по аккаунтам недоступны в этой версии Hermes."),
  noAccounts: t("В профиле Hermes нет авторизованных аккаунтов OpenAI Codex."),
  ok: t("Остаток по двум окнам лимита."),
  partial: t("Нет данных для некоторых лимитов."),
  stale: t("Показаны последние данные. Запрашиваем свежие, когда плитка видна."),
  failed: t("Обновление не удалось. При наличии показаны последние данные."),
  timeout: t("Hermes не ответил вовремя. При наличии показаны последние данные."),
  missing: t("Нет данных: не найден Hermes в %LOCALAPPDATA%\\hermes\\bin."),
};
const states = { SIGNED_OUT: t("нужен вход"), READY: t("доступен"), UNKNOWN: t("лимиты не подтверждены"), PARKED: t("на паузе"), BENCHED: t("в резерве"), LIMITED: t("ограничен"), DEAD: t("недоступен") };
let last = { accounts: [], lastSuccess: null };
let timer;
let busy = false;
let changingPriority = false;
let dragging = null;
let editingLabel = null;
const aliases = new Map();
const legacyAliases = new Map();
const defaultNames = new Map();
const aliasKey = 'account-display-names-by-id';
const legacyAliasKey = 'account-display-names';
const defaultNameKey = 'account-display-numbers-by-id';
const billingKey = 'account-subscription-end-dates';
const billing = new Map();
const billingFormat = dateFormatter({ dateStyle: 'short', timeZone: 'UTC' });
let confirmingReset = null;
let applyingReset = false;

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
    if (kind === 'fill') {
      circle.setAttribute('transform', 'rotate(-90 32 32)');
      circle.setAttribute('stroke-dasharray', `${remaining} 100`);
    }
    svg.append(circle);
  }
  ring.append(svg, element('strong', valid ? `${remaining}%` : '—'));
  block.append(element('dt', label), ring);
  if (Number.isFinite(resetAt)) {
    const resetTime = element('dd', t("Сброс {0}", [resetFormat.format(resetAt)]));
    resetTime.className = 'metric-reset';
    block.append(resetTime);
  }
  return block;
}
function displayName(row) {
  if (craft) return row.name || row.email || t("Аккаунт {0}", [row.number]);
  return aliases.get(row.id) ?? row.email ?? t("Аккаунт {0}", [defaultNames.get(row.id) ?? '—']);
}
function saveNames(key, values) {
  void host.storage.set(key, [...values]).catch(() => {
    action.textContent = t("Название изменено в этом сеансе. Сохранение недоступно.");
  });
}
function prepareNames(snapshot) {
  const rows = snapshot.accounts;
  const labels = new Map();
  for (const row of rows) labels.set(row.label, (labels.get(row.label) ?? 0) + 1);
  let next = Math.max(0, ...defaultNames.values()) + 1;
  let assigned = false, migrated = false;
  for (const row of [...rows].sort((a, b) => a.id.localeCompare(b.id))) {
    if (!defaultNames.has(row.id)) {
      defaultNames.set(row.id, next++);
      assigned = true;
    }
    if (snapshot.orderKnown && !snapshot.orderPending && !aliases.has(row.id) &&
        labels.get(row.label) === 1 && legacyAliases.has(row.label)) {
      aliases.set(row.id, legacyAliases.get(row.label));
      migrated = true;
    }
  }
  if (assigned) saveNames(defaultNameKey, defaultNames);
  if (migrated) saveNames(aliasKey, aliases);
}
function calendarDay(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value ?? '')) return null;
  const day = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(day) && new Date(day).toISOString().slice(0, 10) === value ? day : null;
}
function daysLeft(value, today = new Date()) {
  const day = calendarDay(value);
  const local = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate());
  return day === null ? null : (day - local) / 86_400_000;
}
function billingRow(row, credits) {
  const wrap = element('div');
  wrap.className = 'billing';
  const value = billing.get(row.label);
  const remaining = daysLeft(value);
  const hint = remaining === null ? t("Подписка") :
    remaining < 0 ? t("Указанная дата прошла") : remaining === 0 ? t("Окончание сегодня") : t("До окончания: {0} дн.", [remaining]);
  wrap.append(element('span', hint));
  if (remaining !== null && remaining >= 0 && remaining <= 5 && credits?.count > 0) {
    const warning = element('span', '!');
    warning.className = 'billing-alert';
    warning.title = t("Подписка скоро заканчивается, доступны сохранённые сбросы");
    warning.setAttribute('aria-label', warning.title);
    wrap.append(warning);
  }
  const input = element('input');
  input.type = 'date';
  input.value = value ?? '';
  input.setAttribute('aria-label', t("Дата окончания подписки"));
  input.title = value ? billingFormat.format(calendarDay(value)) : t("Укажите дату окончания подписки");
  input.addEventListener('focus', () => { editingLabel = row.label; });
  let changed = false;
  input.addEventListener('change', () => {
    const date = input.value;
    if (date && calendarDay(date) === null) return;
    if (date) billing.set(row.label, date);
    else billing.delete(row.label);
    changed = true;
    void host.storage.set(billingKey, [...billing]).catch(() => {
      action.textContent = t("Дата изменена в этом сеансе. Сохранение недоступно.");
    });
  });
  input.addEventListener('blur', () => {
    editingLabel = null;
    if (changed) draw(last);
  });
  wrap.append(input);
  return wrap;
}
function rename(row, header, title) {
  if (editingLabel !== null || dragging !== null) return;
  const editKey = craft ? row.id : row.label;
  editingLabel = editKey;
  const input = element('input');
  input.className = 'account-name-input';
  input.value = displayName(row);
  const original = input.value;
  input.maxLength = 60;
  input.setAttribute('aria-label', t("Название аккаунта"));
  header.replaceChild(input, title);
  input.focus();
  input.select();

  async function finish(save) {
    if (editingLabel !== editKey) return;
    if (craft && save && input.value !== original) {
      if (input.disabled) return;
      input.disabled = true;
      await mutate('profile.rename', { accountId: row.id, name: input.value.trim() || null });
      editingLabel = null;
      draw(last);
      return;
    }
    editingLabel = null;
    if (save) {
      const value = input.value.trim().slice(0, 60);
      if (input.value !== original) {
        aliases.set(row.id, value || null);
        saveNames(aliasKey, aliases);
      }
    }
    draw(last);
  }
  input.addEventListener('keydown', event => {
    if (event.key === 'Enter' || event.key === 'Escape') {
      event.preventDefault();
      finish(event.key === 'Enter');
    }
  });
  input.addEventListener('blur', () => finish(true));
}
function draw(snapshot) {
  if (editingLabel !== null) return;
  model.hidden = !snapshot.model;
  model.textContent = snapshot.model ? t("Модель по умолчанию · {0}", [snapshot.model]) : '';
  if (!craft) prepareNames(snapshot);
  const ordered = [...snapshot.accounts].sort((a, b) => (a.position ?? Infinity) - (b.position ?? Infinity));
  accounts.replaceChildren(...ordered.map(row => {
    const card = element('article');
    card.className = 'account';
    const header = element('div');
    header.className = 'account-header';
    const title = element('h2', displayName(row));
    title.tabIndex = 0;
    title.title = t("Двойной щелчок или F2 — переименовать");
    title.addEventListener('dblclick', () => rename(row, header, title));
    title.addEventListener('keydown', event => {
      if (event.key === 'F2' || event.key === 'Enter') {
        event.preventDefault();
        rename(row, header, title);
      }
    });
    title.setAttribute('aria-label', t("{0}. Двойной щелчок или F2 для переименования.", [displayName(row)]));
    const movable = Number.isInteger(row.position) && (craft || !['PARKED', 'DEAD'].includes(row.status));
    if (movable && (craft || (snapshot.orderKnown && !snapshot.orderPending)) && !changingPriority) {
      const grip = element('button', '⠿');
      grip.type = 'button';
      grip.className = 'reorder';
      grip.draggable = true;
      grip.title = t("Перетащите на нужную карточку или нажмите Alt и стрелку");
      grip.setAttribute('aria-label', t("Изменить позицию ") + displayName(row));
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
    header.append(title);
    const pencil = element('button', '✎');
    pencil.type = 'button';
    pencil.className = 'name-action';
    pencil.title = t("Переименовать аккаунт");
    pencil.setAttribute('aria-label', pencil.title);
    pencil.addEventListener('mousedown', event => { if (editingLabel !== null) event.preventDefault(); });
    pencil.addEventListener('click', () => rename(row, header, title));
    header.append(pencil);
    if (craft ? row.name : aliases.get(row.id)) {
      const resetName = element('button', '↶');
      resetName.type = 'button';
      resetName.className = 'name-action';
      resetName.title = t("Вернуть название по умолчанию");
      resetName.setAttribute('aria-label', resetName.title);
      resetName.addEventListener('mousedown', event => { if (editingLabel !== null) event.preventDefault(); });
      resetName.addEventListener('click', () => {
        if (dragging !== null) return;
        editingLabel = null;
        if (craft) { void mutate('profile.rename', { accountId: row.id, name: null }); return; }
        aliases.set(row.id, null);
        saveNames(aliasKey, aliases);
        draw(last);
      });
      header.append(resetName);
    }
    if (Number.isInteger(row.position)) {
      const badge = element('span', `№ ${row.position}`);
      badge.className = 'position';
      badge.title = craft ? t("Позиция в очереди CraftAnything") : t("Позиция в очереди Hermes");
      header.append(badge);
    }
    const list = element('dl');
    list.append(metric(t("5 часов"), row.fiveHour, 'short', row.fiveHourReset), metric(t("Неделя"), row.weekly, 'week', row.weeklyReset));
    card.append(header);
    const email = element('small', row.email ?? '');
    email.className = 'account-email';
    if (row.email) email.title = row.email;
    card.append(email);
    card.append(list);
    if (Object.hasOwn(states, row.status)) {
      const state = element('small', states[row.status]);
      state.className = 'account-state';
      header.insertBefore(state, header.children[1] ?? null);
    }
    if (craft) {
      const controls = element('div');
      controls.className = 'panel-actions';
      const select = button(row.active ? t("Выбран") : t("Выбрать"), () => mutate('profile.select', { accountId: row.id }));
      select.disabled = row.active || !['READY','UNKNOWN'].includes(row.status);
      controls.append(select, button(t("Войти"), () => mutate('profile.login', { accountId: row.id })));
      if (row.active && row.status === 'LIMITED') {
        const next = ordered.find(p => !p.active && p.status === 'READY');
        controls.append(element('p', next ? t("Следующий доступный: {0}. Выберите его вручную или дождитесь сброса.", [displayName(next)]) : t("Дождитесь сброса лимита.")));
      }
      card.append(controls);
      return card;
    }
    if (row.reset) {
      const reset = element('p', t("Сброс по Hermes · {0}", [row.reset]));
      reset.className = 'reset';
      reset.title = t("Hermes отдаёт одно время сброса на аккаунт, для окна с максимальным расходом.");
      card.append(reset);
    }
    const credits = snapshot.credits && row.label === (snapshot.credits.label ?? snapshot.credits.email)
      ? snapshot.credits : null;
    if (credits) {
      const deadlines = credits.dates.map(date => dateFormat.format(date)).join(', ');
      const info = element('p', t("Доступно сбросов: {0}{1}", [credits.count, deadlines ? t(" · до {0}", [deadlines]) : '']));
      info.className = 'credits';
      card.append(info);
    } else {
      const info = element('p', snapshot.creditsPending ? t("Проверяем сохранённые сбросы…") : t("Сохранённые сбросы: нет данных"));
      info.className = 'credits';
      card.append(info);
    }
    card.append(billingRow(row, credits));
    if (credits && snapshot.canRedeemReset) {
      const reset = element('button', applyingReset ? t("Проверяем…") : confirmingReset === row.label ? t("Подтвердить расход 1 сброса") : t("Применить сброс"));
      reset.type = 'button';
      reset.className = 'redeem';
      reset.disabled = applyingReset;
      reset.addEventListener('click', () => {
        if (confirmingReset === row.label) void redeemReset(row.label);
        else {
          confirmingReset = row.label;
          action.textContent = t("Будет использован один сохранённый сброс для {0}.", [displayName(row)]);
          draw(last);
        }
      });
      card.append(reset);
      if (confirmingReset === row.label && !applyingReset) {
        const cancel = element('button', t("Отмена"));
        cancel.type = 'button';
        cancel.addEventListener('click', () => { confirmingReset = null; action.textContent = ''; draw(last); });
        card.append(cancel);
      }
    }
    const canMove = row.status !== 'PARKED' && row.status !== 'DEAD' && Number.isInteger(row.position) && row.position > 1;
    const prefer = element('button', row.position === 1 ? t("Первый в очереди") : canMove ? t("↑ Использовать первым") : t("Порядок недоступен"));
    prefer.type = 'button';
    prefer.className = 'prefer';
    prefer.disabled = !canMove || !snapshot.orderKnown || snapshot.orderPending || changingPriority;
    prefer.title = t("Для новых сессий с порядком fill_first. Автобалансировка Hermes может изменить порядок.");
    prefer.addEventListener('click', () => void setPriority(row, prefer));
    card.append(prefer);
    return card;
  }));
  updated.textContent = Number.isFinite(snapshot.lastSuccess) ? dateFormat.format(snapshot.lastSuccess) : '—';
  if (Number.isFinite(snapshot.lastSuccess)) updated.dateTime = new Date(snapshot.lastSuccess).toISOString();
  else updated.removeAttribute('datetime');
}
async function redeemReset(label) {
  if (applyingReset) return;
  applyingReset = true;
  draw(last);
  const messages = {
    reset: t("Сброс применён. Обновляем статистику."),
    nothingToReset: t("Codex сообщает, что сейчас сброс не требуется."),
    noCredit: t("Сохранённый сброс больше недоступен."),
    alreadyRedeemed: t("Этот сброс уже использован."),
    targetChanged: t("Аккаунт или доступный сброс изменился. Повторно проверьте данные."),
  };
  try {
    const result = await rpc('reset.redeem', { label });
    action.textContent = messages[result.outcome] ?? t("Результат не подтверждён. Сначала проверьте статистику.");
  } catch {
    action.textContent = t("Результат не подтверждён. Сначала проверьте статистику.");
  } finally {
    applyingReset = false;
    confirmingReset = null;
  }
  await sync('usage.refresh');
}
async function setPriority(row, button, targetId = null) {
  if (changingPriority) return;
  changingPriority = true;
  button.disabled = true;
  try {
    const result = await rpc('priority.set', { accountId: row.id, targetId });
    action.textContent = craft && result.ok ? t("Позиция № {0}.", [result.position]) : result.ok
      ? t("{0} теперь № {1}. Автобалансировка Hermes может изменить порядок.", [displayName(row), result.position])
      : t("Сервис не подтвердил новую позицию. Показан актуальный порядок.");
  } catch {
    action.textContent = t("Приоритет не удалось изменить. Обновите данные и повторите.");
  } finally {
    changingPriority = false;
    button.disabled = false;
  }
  await sync('usage.get');
}
function message(text, error) {
  status.textContent = text;
  status.toggleAttribute('data-error', error);
}
async function sync(method, initial = false) {
  if (busy || (panel.hidden && initial)) return;
  busy = true;
  clearTimeout(timer);
  refresh.disabled = true;
  try {
    let result = await rpc(method);
    if (initial && visible() && (craft || result.status === 'empty' || result.status === 'stale')) {
      result = await rpc('usage.refresh');
    }
    last = result;
    draw(last);
    const waiting = last.status === 'loading' || last.creditsPending || last.orderPending || last.identitiesPending;
    const failed = !['ok', 'accountsOnly', 'noAccounts', 'partial'].includes(last.status);
    const cooled = method === 'usage.refresh' && last.retryAfterMs > 0 && !waiting && failed;
    const craftText = { loading: t("Проверяем Codex…"), noAccounts: t("Добавьте аккаунт и войдите через Codex."), ok: t("Лимиты Codex по профилям."), empty: t("Нажмите «Обновить».") };
    message(`${(craft ? craftText[last.status] : statusText[last.status]) ?? statusText.failed}${cooled ? t(" Повтор через {0} с.", [Math.ceil(last.retryAfterMs / 1000)]) : ''}`,
      failed && !waiting);
    if (visible()) {
      if (waiting) timer = setTimeout(() => void sync('usage.get'), 750);
      else timer = setTimeout(() => void sync('usage.refresh'), last.freshForMs > 0 ? last.freshForMs + 50 : 300_000);
    }
  } catch (error) {
    if (visible()) timer = setTimeout(() => void sync('usage.get', true), 300_000);
    const blocked = /native code is turned off|нативный код этого плагина выключен/i.test(String(error?.message ?? error));
    const serviceTitle = craft ? t("Лимиты агентов Craft") : t("Лимиты Hermes");
    message(blocked ? t("CanvasTTY не разрешил сервис «{0}». Откройте Настройки → Агенты → Нативный код расширений.", [serviceTitle])
      : t("Сервис недоступен. При наличии показаны последние данные."), true);
  } finally {
    busy = false;
    refresh.disabled = false;
  }
}
refresh.addEventListener('click', () => void sync('usage.refresh'));
document.addEventListener('visibilitychange', () => {
  clearTimeout(timer);
  if (visible()) void sync('usage.get', true);
});
async function start() {
  await migration;
  try {
    await Promise.all([
      loadNames(aliasKey, aliases, value => value === null || typeof value === 'string'),
      loadNames(legacyAliasKey, legacyAliases, value => typeof value === 'string' && value.trim() !== ''),
      loadNames(defaultNameKey, defaultNames, value => Number.isSafeInteger(value) && value > 0),
    ]);
    const dates = await host.storage.get(billingKey);
    if (Array.isArray(dates)) {
      for (const pair of dates) {
        if (Array.isArray(pair) && typeof pair[0] === 'string' && calendarDay(pair[1]) !== null) billing.set(pair[0], pair[1]);
      }
    }
  } catch { /* Custom names are optional if host storage is unavailable. */ }
  await sync('usage.get', true);
}
async function loadNames(key, into, valid) {
  try {
    const saved = await host.storage.get(key);
    if (!Array.isArray(saved)) return;
    for (const pair of saved) {
      if (Array.isArray(pair) && typeof pair[0] === 'string' && valid(pair[1])) {
        into.set(pair[0], typeof pair[1] === 'string' ? pair[1].slice(0, 60) : pair[1]);
      }
    }
  } catch { /* One unavailable setting must not block the other settings. */ }
}
function button(text, fn) {
  const b = element('button', text);
  b.type = 'button';
  b.addEventListener('click', async () => {
    b.disabled = true;
    try { await fn(); } finally { b.disabled = false; }
  });
  return b;
}
async function mutate(method, params) {
  const login = method === 'profile.login';
  if (login) action.textContent = t("Запрашиваем запуск входа…");
  try {
    const result = await rpc(method, params);
    if (login) {
      action.textContent = Object.hasOwn(loginMessages, result?.state) ? loginMessages[result.state] : loginMessages.pending;
    } else {
      action.textContent = method === 'profile.select' ? t("Профиль выбран для новых запусков Craft.") : method === 'craft.launch' ? t("Craft запущен.") : '';
    }
  } catch (error) {
    const blocked = /native code is turned off|нативный код этого плагина выключен/i.test(String(error?.message ?? error));
    action.textContent = login && blocked ? t("Вход не запущен: в CanvasTTY откройте Настройки → Агенты → Нативный код расширений и проверьте разрешение для «Лимитов агентов».") : login ? t("Запуск входа не подтверждён. Открытие браузера не проверено.") : method === 'craft.launch' ? t("Не удалось запустить Craft. Проверьте выбранный профиль и закройте уже открытый Craft.") : t("Не удалось выполнить действие. Проверьте разрешение нативного сервиса.");
  }
  await sync('usage.get');
}
field('add').textContent = craft ? t("Добавить аккаунт") : t("Войти / добавить аккаунт");
field('add').onclick = event => {
  const target = event.currentTarget;
  target.disabled = true;
  void mutate(craft ? 'profile.add' : 'profile.login', null).finally(() => { target.disabled = false; });
};
field('launch').hidden = !craft;
field('launch').onclick = () => void mutate('craft.launch', null);
let ready;
return active => {
  panel.hidden = !active;
  commands.hidden = !active;
  clearTimeout(timer);
  if (!active) return;
  if (!ready) ready = craft ? sync('usage.get', true) : start();
  else void ready.then(() => { if (visible()) void sync('usage.get', true); });
};
}
const tabs = [...document.querySelectorAll('[data-tab]')];
function createCraftMonitor(container) {
  const monitor = document.querySelector('#craft-monitor').content.firstElementChild.cloneNode(true);
  const commands = monitor.querySelector('.panel-actions');
  document.querySelector('#panel-commands').append(commands);
  const fallback = document.querySelector('#panel-template').content.firstElementChild.cloneNode(true);
  container.append(monitor, fallback);
  const activateFallback = createPanel(fallback, true);
  activateFallback(false);
  const state = monitor.querySelector('[data-integration-status]');
  const agent = monitor.querySelector('[data-integration-agent]');
  const toggle = monitor.querySelector('[data-codex-fallback]');
  let active = false, direct = false, pending = false;
  async function refresh() {
    if (pending) return;
    pending = true;
    state.textContent = t("Читаем настройки CraftAnything…");
    agent.textContent = t("Не подтверждён");
    try {
      const {status} = await host.service.request('craft-usage', 'integration.status');
      state.textContent = ({ configured: t("Бэкенд включён в настройках CraftAnything. Активная сессия не проверяется."),
        ambiguous: t("Включено несколько бэкендов Hermes. Активный не определён."),
        'not-configured': t("Включённый бэкенд Hermes не найден.") })[status] ?? t("Не удалось прочитать список бэкендов CraftAnything.");
      if (status === 'configured') agent.textContent = t("Hermes Agent (настроенный бэкенд)");
    } catch {
      state.textContent = t("Сервис Craft недоступен. Проверьте «Настройки → Агенты → Нативный код расширений».");
    } finally { pending = false; }
  }
  commands.querySelector('[data-integration-refresh]').onclick = () => void refresh();
  const login = commands.querySelector('[data-integration-login]');
  login.title = t("Вход в пул аккаунтов Hermes");
  login.onclick = async () => {
    login.disabled = true;
    state.textContent = t("Запрашиваем запуск входа в Hermes…");
    try {
      const result = await host.service.request('hermes-usage', 'profile.login', null);
      state.textContent = Object.hasOwn(loginMessages, result?.state) ? loginMessages[result.state] : loginMessages.pending;
    } catch {
      state.textContent = t("Вход не запущен. Проверьте разрешение сервиса «Лимиты Hermes» в настройках CanvasTTY.");
    } finally { login.disabled = false; }
  };
  toggle.onclick = () => {
    direct = !direct;
    toggle.setAttribute('aria-expanded', String(direct));
    commands.hidden = !active || direct;
    activateFallback(active && direct);
  };
  return visible => {
    active = visible;
    container.hidden = !visible;
    commands.hidden = !visible || direct;
    activateFallback(visible && direct);
    if (visible) void refresh();
  };
}
const panels = tabs.map(tab => {
  if (tab.dataset.tab === 'craft') {
    const container = document.createElement('div');
    container.setAttribute('aria-label', tab.textContent);
    document.querySelector('#panels').append(container);
    return createCraftMonitor(container);
  }
  const panel = document.querySelector('#panel-template').content.firstElementChild.cloneNode(true);
  panel.setAttribute('aria-label', tab.textContent);
  document.querySelector('#panels').append(panel);
  return createPanel(panel, tab.dataset.tab === 'craft');
});
function show(index) {
  tabs.forEach((tab, i) => {
    tab.setAttribute('aria-pressed', String(i === index));
    panels[i](i === index);
  });
}
tabs.forEach((tab, i) => tab.addEventListener('click', () => show(i)));
show(0);

})();
