'use strict';
(async () => {
  await window.AgentLimitsI18n.ready;
  const { t, dateFormatter } = window.AgentLimitsI18n;
  window.AgentLimitsI18n.translateDOM();
const host = window.CanvasTTYPlugin;
const openWindow = document.querySelector('#open-plugin-window');
const windowStatus = document.querySelector('#window-status');
void host.request('host.getContext').then(context => {
  const kind = context?.contribution?.kind;
  document.documentElement.dataset.surface = kind ?? '';
  document.querySelector('.surface-heading').classList.toggle('visually-hidden', kind !== 'home-widget');
  openWindow.hidden = !['canvas-app', 'home-widget'].includes(kind);
}).catch(() => {});
openWindow.addEventListener('click', async () => {
  if (openWindow.disabled) return;
  openWindow.disabled = true; windowStatus.hidden = true;
  try { await host.request('window.open', { contributionId: 'limits-window', reuse: true }); }
  catch { windowStatus.textContent = t("Не удалось открыть отдельное окно. Проверьте, что обновление плагина загружено."); windowStatus.hidden = false; }
  finally { openWindow.disabled = false; }
});
const errorReasons = {
  'invalid-account-name': t("Повторяющиеся или некорректные имена аккаунтов в ответе Hermes."),
  'invalid-response': t("Формат ответа сервиса не распознан."),
  timeout: t("Сервис не ответил вовремя."),
  missing: t("Исполняемый файл агента не найден."),
  unsupported: t("Получение лимитов не поддерживается этой версией агента."),
  permission: t("Нативный сервис не разрешён в настройках CanvasTTY."),
  'missing-limits': t("Сервис не подтвердил оба окна лимита этого аккаунта."),
  SIGNED_OUT: t("Аккаунт не авторизован. Требуется вход."),
  UNKNOWN: t("Не удалось подтвердить лимиты аккаунта."),
  PROBE_UNAVAILABLE: t("Не удалось подтвердить лимиты аккаунта."),
  DEAD: t("Не удалось связаться с аккаунтом. Проверьте соединение и авторизацию."),
  remove: t("Удаление аккаунта не подтверждено сервисом. Обновите список перед повтором."),
  action: t("Действие не выполнено. Проверьте доступность и разрешение нативного сервиса."),
  failed: t("Получение лимитов завершилось ошибкой. Проверьте соединение и авторизацию."),
};
const relayReasons = {
  QUOTA_EXHAUSTED: t("Квота аккаунта исчерпана. Файлы, история этапов и сохранённые контрольные точки не удалены. Без проверенной контрольной точки преемник не запускается. Для продолжения дождитесь сброса лимита, отключите эстафету и продолжите вручную в исходном терминале по последней контрольной точке и фактическим файлам. Не повторяйте завершённые этапы."),
  ACCOUNT_UNAVAILABLE: t("Аккаунт этапа недоступен или его лимиты не подтверждены. Проверьте аккаунт и обновите лимиты. Для продолжения отключите эстафету и продолжите вручную по последней контрольной точке и фактическим файлам; не повторяйте завершённые этапы. Без проверенной контрольной точки автоматическая передача запрещена."),
  CHECKPOINT_TIMEOUT: t("Контрольная точка не подтверждена вовремя. Преемник не запущен."),
  HANDOFF_NOT_CONFIRMED: t("Передача не подтверждена. Автоматический повтор остановлен; проверьте карточки."),
  NO_SUCCESSOR: t("В группе нет следующего аккаунта с подтверждёнными лимитами."),
  START_NOT_CONFIRMED: t("Запуск эстафеты не подтверждён. Проверьте группу, папку и работающие терминалы."),
  RECOVERY_REQUIRED: t("Предыдущая передача была прервана. Нужна проверка состояния; автоматический повтор запрещён."),
  SESSION_NOT_RUNNING: t("Исходный терминал недоступен или остановлен. Автоматическая передача запрещена."),
  LIMITS_UNKNOWN: t("Лимиты исходного аккаунта не подтверждены. Передача приостановлена."),
  RELEASE_NOT_CONFIRMED: t("Эстафета отключена, но освобождение проекта не подтверждено. Повторите отключение."),
  RELAY_UNAVAILABLE: t("Состояние эстафеты недоступно. Проверьте разрешения сервиса и хоста."),
};
Object.assign(errorReasons, relayReasons);
let errorLog = [];
const errorLogReady = host.storage.get('error-journal-v1').then(rows => {
  if (Array.isArray(rows)) errorLog = rows.filter(row => row && typeof row.source === 'string' &&
    typeof row.account === 'string' && Object.hasOwn(errorReasons, row.code) && Number.isFinite(row.at)).slice(-100);
}).catch(() => {});
const clearErrors = document.querySelector('#error-clear');
let clearedAt = 0;
let journalQueue = Promise.all([errorLogReady, host.storage.get('error-cleared-at').then(value => {
  if (Number.isFinite(value)) clearedAt = value;
}).catch(() => {})]);
clearErrors.onclick = () => {
  const cutoff = Date.now();
  clearErrors.disabled = true;
  journalQueue = journalQueue.then(async () => {
    const status = document.querySelector('#error-clear-status');
    try {
      await host.storage.set('error-cleared-at', cutoff);
      await host.storage.set('error-journal-v1', []);
      clearedAt = cutoff;
      errorLog = [];
      status.textContent = '';
    } catch { status.textContent = t("Не удалось очистить журнал."); }
    drawErrors();
  });
};
function drawErrors() {
  const list = document.querySelector('#error-list');
  const failures = errorLog.filter(row => row.code !== 'SIGNED_OUT');
  clearErrors.disabled = !failures.length;
  list.replaceChildren(...[...failures].reverse().map(row => {
    const item = document.createElement('li');
    item.textContent = `${dateFormatter({ dateStyle: 'short', timeStyle: 'medium' }).format(row.at)} · ${row.source}${row.account ? ` · ${row.account}` : ''}: ${errorReasons[row.code]}`;
    return item;
  }));
  document.querySelector('#error-count').textContent = String(failures.length);
  document.querySelector('#error-empty').hidden = failures.length > 0;
}
async function recordError(source, account, code, at = Date.now()) {
  if (code === 'SIGNED_OUT') return;
  return journalQueue = journalQueue.then(async () => {
    if (at <= clearedAt) return;
    if (!Object.hasOwn(errorReasons, code)) code = 'failed';
    account = String(account ?? '').slice(0, 120);
    if (errorLog.some(row => row.source === source && row.account === account && row.code === code && row.at === at)) return;
    errorLog.push({ source, account, code, at });
    errorLog = errorLog.slice(-100);
    drawErrors();
    await host.storage.set('error-journal-v1', errorLog).catch(() => {});
  });
}
void errorLogReady.then(drawErrors);
window.AgentLimitsPanels.bind(document.querySelector('#error-journal'));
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
function createPanel(panel, craft, codex = false) {
const commands = panel.querySelector('.panel-actions');
document.querySelector('#panel-commands').append(commands);
const field = name => panel.querySelector(`[data-field="${name}"]`) ?? commands.querySelector(`[data-field="${name}"]`);
const refresh = field('refresh'), accounts = field('accounts'), status = field('status');
const updated = field('updated'), model = field('model'), action = field('action');
const source = codex ? 'Codex' : craft ? 'CraftAnything' : 'Команда';
const rpc = (method, params) => host.service.request(codex ? 'codex-usage' : craft ? 'craft-usage' : 'hermes-usage', method, params);
const visible = () => !panel.hidden && !document.hidden;
const dateFormat = dateFormatter({ dateStyle: 'short', timeStyle: 'medium' });
const resetFormat = dateFormatter({day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'});
const statusText = {
  empty: t("Нет данных. Нажмите «Обновить»."),
  loading: t("Обновляем аккаунты…"),
  accountsOnly: t("Аккаунты и порядок загружены. Лимиты по аккаунтам недоступны в этой версии Hermes."),
  noAccounts: t("Нет подключённых аккаунтов OpenAI."),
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
const billingKey = codex ? 'codex-account-subscription-end-dates' : craft ? 'craft-account-subscription-end-dates' : 'account-subscription-end-dates';
const billing = new Map();
const billingFormat = dateFormatter({ dateStyle: 'short', timeZone: 'UTC' });

let applyingReset = false;
let removing = false;
let updateTerminalPreview = () => {};
const groupControls = !craft || codex ? window.AgentLimitsGroups({
  panel, commands, rpc, t, codex, accounts: () => last.accounts, changed: () => sync('usage.get'), redraw: () => draw(last),
  inventoryReady: () => craft || codex || (last.orderKnown === true && !last.orderPending),
  launch: !craft && !codex ? groupId => rpc('terminal.launch', {groupId}) : null,
  coordinate: !craft && !codex ? (groupId,options={}) => rpc('coordinator.launch', {groupId,...options}) : null,
  report: () => { void recordError(source, '', 'action'); action.textContent = t("Не удалось выполнить действие. Проверьте разрешение нативного сервиса."); },
}) : null;
const persistent=!craft&&!codex?window.AgentLimitsPersistent({panel,groups:groupControls,accounts:()=>last.accounts,displayName,
  refresh:async()=>{await groupControls.refresh();draw(last)}}):null;
const relayPanels = new Map();
const orphanRelay = codex ? window.AgentLimitsRelay({ panel, rpc, t,
  isOrphan: id => !groupControls.all().some(group => group.id === id),
  report: (code, at) => { void recordError(source, '', code, at); action.textContent = relayReasons[code] ?? relayReasons.RELAY_UNAVAILABLE; },
}) : null;
const relayControls = codex ? {
  mount() {
    const groups = groupControls.all();
    // Reserve room before the first SVG measurement, even when the relay is in a dialog.
    accounts.classList.toggle('has-relay',groups.some(group=>group.accountIds.length>0));
    for (const id of relayPanels.keys()) if (!groups.some(g => g.id === id)) relayPanels.delete(id);
    for (const container of panel.querySelectorAll('.group-panels > .account-group')) {
      const id = container.dataset.groupId;
      if (!id) continue;
      let controls = relayPanels.get(id);
      if (!controls) {
        controls = window.AgentLimitsRelay({ panel: container, rpc, t, groupId: id, accounts: () => last.accounts, group: () => groupControls.all().find(g => g.id === id),
          report: (code, at) => { void recordError(source, groupControls.all().find(g => g.id === id)?.name ?? '', code, at); action.textContent = relayReasons[code] ?? relayReasons.RELAY_UNAVAILABLE; },
        });
        relayPanels.set(id, controls);
      } else if (!controls.element.closest('dialog[open]')) container.append(controls.element);
    }
  },
  async refresh() {
    const state = await rpc('relay.get');
    await Promise.all([orphanRelay, ...relayPanels.values()].map(controls => controls.refresh(state)));
  },
} : null;

function element(tag, text = '') {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}
function metric(label, used, period, resetAt, svg, values) {
  const block = element('div');
  block.className = `metric metric--${period}`;
  const valid = Number.isInteger(used) && used >= 0 && used <= 100;
  const remaining = valid ? 100 - used : 0;
  const group = document.createElementNS(svg.namespaceURI, 'g');
  group.setAttribute('class', `metric--${period}`);
  group.toggleAttribute('data-low', valid && remaining <= 15);
  for (const kind of ['track', 'fill']) {
    const circle = document.createElementNS(svg.namespaceURI, 'circle');
    for (const [key, value] of Object.entries({cx: 48, cy: 48, r: period === 'short' ? 43 : 34, pathLength: 100})) {
      circle.setAttribute(key, String(value));
    }
    circle.setAttribute('class', kind);
    if (kind === 'fill') {
      circle.setAttribute('transform', 'rotate(-90 48 48)');
      circle.setAttribute('stroke-dasharray', `${remaining} 100`);
    }
    group.append(circle);
  }
  svg.append(group);
  const value = valid ? `${remaining}%` : '—';
  const center = element('strong', value);
  center.className = `metric--${period}`;
  values.append(center);
  const amount = element('dd', value);
  amount.className = 'metric-value';
  block.append(element('dt', label), amount);
  if (Number.isFinite(resetAt)) {
    const resetTime = element('dd', t("Сброс {0}", [resetFormat.format(resetAt)]));
    resetTime.className = 'metric-reset';resetTime.title=dateFormat.format(resetAt);
    block.append(resetTime);
  }
  return block;
}
function quota(row) {
  const wrap = element('div');
  wrap.className = 'quota';
  const ring = element('div');
  ring.className = 'ring';
  ring.setAttribute('aria-hidden', 'true');
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 96 96');
  const values = element('div');
  values.className = 'ring-values';
  const list = element('dl');
  list.append(metric(t("5 часов"), row.fiveHour, 'short', row.fiveHourReset, svg, values),
    metric(t("Неделя"), row.weekly, 'week', row.weeklyReset, svg, values));
  ring.append(svg, values);
  const caption = element('p',t('Осталось')); caption.className='quota-caption';
  wrap.append(caption, ring, list);
  return wrap;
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
function proxyPanel(details,row){
  const area=element('section');
  area.className='account-proxy';
  details.append(area);
  let generation=0;
  details.addEventListener('toggle',async()=>{
    const version=++generation;
    area.replaceChildren();
    if(!details.open)return;
    const valid=()=>details.open&&version===generation;
    const head=element('div');
    head.className='proxy-title';
    const badge=element('span','Загрузка…');
    head.append(element('strong','Прокси Hermes'),badge);
    const caption=element('small',displayName(row));
    const status=element('p');
    status.setAttribute('role','status');
    const body=element('div');
    area.append(head,caption,body,status);
    let current=null,busy=false;
    const invoke=async(op,extra={})=>{
      const result=await rpc('proxy.'+op,{accountId:row.id,...extra});
      if(!result||result.error)throw new Error(result?.error||'store');
      return result;
    };
    function notify(message,failed=false){
      status.textContent=message;
      status.classList.toggle('proxy-error',failed);
    }
    function failure(e){
      notify(({
        invalid:'Проверь адрес, порт и пару логин/пароль. Адрес вводится без схемы и пути.',
        conflict:'Настройки изменились в другом окне. Открой карточку заново.',
        unreachable:'Прокси не ответил или отклонил запрос. Прямого подключения не было.',
      })[e.message]||'Операция не подтверждена. Закрой и заново открой настройки.',true);
    }
    function action(text,fn,primary=false){
      const b=element('button',text);
      b.type='button';
      if(primary)b.className='proxy-primary';
      b.onclick=async()=>{
        if(busy)return;
        busy=true;
        const controls=[...body.querySelectorAll('button,input,select')];
        controls.forEach(c=>c.disabled=true);
        try{await fn();}catch(e){if(valid())failure(e);}
        finally{busy=false;controls.forEach(c=>c.disabled=false);}
      };
      return b;
    }
    function actions(...buttons){
      const line=element('div');
      line.className='proxy-actions';line.append(...buttons);body.append(line);
    }
    async function test(params){
      notify('Проверяю соединение…');
      const result=await invoke('test',params);
      if(valid()&&result.ok)notify('Туннель до ChatGPT доступен. Проверка без входа, HTTP '+result.status+'.');
    }
    function show(){
      body.replaceChildren();
      badge.textContent=current.configured?'Назначен · #'+current.revision.slice(0,8):'Без прокси';
      badge.classList.toggle('proxy-on',current.configured);
      if(!current.configured){edit();return;}
      const host=current.host.includes(':')?'['+current.host+']':current.host;
      body.append(element('code',current.scheme+'://'+host+':'+current.port),
        element('p',(current.authenticated?'С авторизацией. ':'')+'Если прокси недоступен, Hermes пропустит этот аккаунт в его группе.'));
      actions(action('Проверить',()=>test({revision:current.revision}),true),
        action('Изменить',edit),action('Отключить',()=>{
          notify('');
          body.replaceChildren(element('p','Отключить прокси? Новые запросы этого аккаунта смогут идти напрямую.'));
          actions(action('Отмена',show),action('Подтвердить отключение',async()=>{
            const result=await invoke('remove',{revision:current.revision,confirmed:true});
            if(valid()){current=result;show();notify('Прокси отключён.');}
            void sync('usage.get');
          }));
        }));
    }
    function edit(){
      notify('');
      body.replaceChildren();
      const grid=element('div');grid.className='proxy-fields';
      const scheme=element('select');
      for(const name of ['http','https','socks5'])scheme.add(new Option(name.toUpperCase(),name));
      scheme.value=current.scheme||'http';
      const input=(type,placeholder,max)=>{
        const c=element('input');c.type=type;c.placeholder=placeholder;c.maxLength=max;
        c.spellcheck=false;c.autocomplete=type==='password'?'new-password':'off';
        return c;
      };
      const host=input('text','proxy.example.com',253),port=input('text','8080',5);
      port.inputMode='numeric';
      host.value=current.host||'';port.value=current.port||'';
      const user=input('text','Необязательно',255),password=input('password','Необязательно',255);
      function field(name,c,style=''){
        const label=element('label',name);
        label.className=style;
        label.append(c);grid.append(label);
      }
      field('Тип',scheme);field('Адрес сервера',host,'proxy-host');field('Порт',port);
      field('Логин',user,'proxy-user');field('Пароль',password,'proxy-pass');
      body.append(grid);
      const removeAuth=element('input');
      removeAuth.type='checkbox';
      if(current.authenticated){
        body.append(element('p','Для замены введи логин и пароль заново или явно выбери подключение без них.'));
        const authLabel=element('label','Без логина и пароля');
        authLabel.className='proxy-anonymous';
        authLabel.prepend(removeAuth);body.append(authLabel);
        removeAuth.onchange=()=>{
          user.value=password.value='';
          user.readOnly=password.readOnly=removeAuth.checked;
        };
      }
      body.addEventListener('input',()=>notify(''),{once:true});
      grid.oninput=()=>notify('');
      function route(){
        if(!/^[0-9]{1,5}$/.test(port.value)||+port.value<1||+port.value>65535||
           !host.value.trim()||/[\s/@\\?#]/.test(host.value.trim())||
           Boolean(user.value)!==Boolean(password.value))throw Error('invalid');
        return {scheme:scheme.value,host:host.value.trim(),port:Number(port.value),username:user.value,password:password.value};
      }
      const buttons=[action('Проверить',()=>test({route:route()})),
        action('Сохранить',async()=>{
          const value=route();
          if(current.authenticated&&!value.username&&!removeAuth.checked)throw Error('invalid');
          notify('Сохраняю…');
          const result=await invoke('set',{revision:current.revision,route:value});
          password.value='';user.value='';
          if(valid()){current=result;show();notify('Сохранено. Используй новое групповое окно Hermes.');}
          void sync('usage.get');
        },true)];
      if(current.configured)buttons.push(action('Отмена',()=>{notify('');show();}));
      actions(...buttons);
      body.append(element('p','При сбое Hermes пропустит этот аккаунт в группе. Для нового входа выбери прокси в форме входа. Для передачи пароля лучше использовать HTTPS.'));
    }
    try{
      current=await invoke('get');
      if(valid())show();
    }catch(e){if(valid()){badge.textContent='Нет данных';failure(e);}}
  });
}

function billingRow(row, credits, group) {
  const groupId = group?.id ?? null;
  const expectedPlacements = groupControls?.placements(row.id);
  const wrap = element('div');
  wrap.className = 'billing';
  const billingId = craft ? `${source}:${row.id}` : row.label;
  const value = billing.get(billingId);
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
    if (date) billing.set(billingId, date);
    else billing.delete(billingId);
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
  const removeLabel = (expectedPlacements?.length > 1 || (craft && !codex)) ? t("Убрать карточку") : t("Удалить аккаунт");
  const remove = button(removeLabel, () => {
    const sheet = window.AgentLimitsPanels.active();
    if (sheet && !sheet.querySelector('.remove-confirmation')) sheet.append(removalConfirmation(row, groupId, expectedPlacements));
  });
  remove.className = 'delete-account';
  remove.setAttribute('aria-label', removeLabel);
  remove.title = removeLabel;
  remove.disabled = removing;
  wrap.append(remove);
  return wrap;
}
function removalConfirmation(row, groupId, expectedPlacements) {
  const cardOnly = expectedPlacements?.length > 1;
  const controls = element('div');
  controls.className = 'remove-confirmation';
  controls.setAttribute('role', 'group');
  const question = craft && !codex ? t("Убрать карточку из списка Craft? Авторизация сохранится.")
    : cardOnly ? t("Удалить только эту карточку? Авторизация и остальные карточки сохранятся.")
    : t("Удалить аккаунт {0} и его сохранённую авторизацию?", [displayName(row)]);
  controls.append(element('p', question));
  const confirm = button(t("Подтвердить удаление"), async () => {
    if (removing) return;
    const removalSheet = controls.closest('dialog');
    removing = true;
    controls.querySelectorAll('button').forEach(button => { button.disabled = true; });
    try {
      const params = { accountId: row.id, confirmed: true };
      if (groupControls) {
        if (!expectedPlacements?.includes(window.AgentLimitsBoard.key(groupId, row.id))) throw Error('Stale card');
        Object.assign(params, {groupId, expectedPlacements});
        if (cardOnly) {
          await rpc('group.dropCard', params);
          action.textContent = t("Карточка удалена. Авторизация сохранена.");
          return;
        }
      }
      const result = await rpc('profile.remove', params);
      if (!result?.ok) throw new Error('Unconfirmed');
      action.textContent = craft && !codex ? t("Карточка удалена. Авторизация сохранена.") : t("Аккаунт удалён.");
    } catch {
      action.textContent = errorReasons.remove;
      void recordError(source, displayName(row), 'remove');
    } finally {
      removing = false;
      if (removalSheet?.open) removalSheet.close();
      await sync('usage.get');
    }
  });
  const cancel = button(t("Отмена"), () => { controls.remove(); });
  confirm.disabled = cancel.disabled = removing;
  controls.append(confirm, cancel);
  return controls;
}
function rename(row, header, title) {
  if (editingLabel !== null || dragging !== null) return;
  const editKey = craft ? row.id : row.label;
  editingLabel = editKey;
  const input = element('input');
  input.className = 'account-name-input';
  input.placeholder='Исходное имя';
  input.title='Очистите поле и нажмите Enter, чтобы вернуть исходное имя';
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
const sharedBox=codex?element('div'):null;
let sharedRows=[],sharing=false,sharedUnavailable=false;
if(codex){
  sharedBox.className='shared-hermes';sharedBox.hidden=true;accounts.after(sharedBox);
  setInterval(()=>{if(visible())void loadShared()},6000);
}
async function loadShared(){
  if(!codex||sharing)return;
  sharing=true;
  try{
    const reply=await host.service.request('hermes-usage','accounts.shared');
    if(!Array.isArray(reply?.accounts))return;
    const saved=await host.storage.get(aliasKey).catch(()=>null);
    const names=new Map(Array.isArray(saved)?saved:[]);
    const rows=reply.accounts.map(r=>({...r,alias:names.get(r.id)||''}));
    if(JSON.stringify(rows)!==JSON.stringify(sharedRows)||sharedUnavailable!==!!reply.unavailable){
      sharedUnavailable=!!reply.unavailable;sharedRows=rows;
      if(visible())draw(last);
    }
  }catch{
    if(sharedRows.length){sharedRows=[];sharedUnavailable=true;if(visible())draw(last)}
  }
  finally{sharing=false}
}
function renderShared(profiles){
  const key=r=>r.email?.trim().toLowerCase();
  const matched=new Set();
  const extra=[];
  for(const entry of sharedRows){
    const same=key(entry)?profiles.filter(p=>key(p)===key(entry)&&['READY','LIMITED'].includes(p.status)):[];
    if(same.length===1&&sharedRows.filter(r=>key(r)===key(entry)).length===1)matched.add(same[0].id);
    else extra.push(entry);
  }
  sharedBox.replaceChildren();
  sharedBox.hidden=!extra.length&&!sharedUnavailable;
  if(sharedUnavailable)sharedBox.append(element('p','Список Hermes пока недоступен.'));
  if(extra.length){
    sharedBox.append(element('h3','Аккаунты Codex из Hermes'));
    const grid=element('div');grid.className='shared-grid';
    for(const entry of extra){
      const tile=element('article');
      tile.append(element('strong',entry.alias||entry.email||'Аккаунт '+entry.position));
      if(entry.alias&&entry.email)tile.append(element('small',entry.email));
      tile.append(element('small','Hermes'+(entry.routeTag?' · Прокси #'+entry.routeTag:'')));
      if(entry.status==='DEAD')tile.append(element('small','Проверьте вход в Hermes'));
      grid.append(tile);
    }
    sharedBox.append(grid,element('p','Эти записи видны через Hermes. Вход в отдельный профиль Codex CLI не подтверждён.'));
  }
  return matched;
}
function draw(snapshot) {
  if (editingLabel !== null || groupControls?.interacting() || window.AgentLimitsPanels.active()) return;
  model.hidden = !snapshot.model;
  model.textContent = snapshot.model ? t("Модель по умолчанию · {0}", [snapshot.model]) : '';
  if (!craft) prepareNames(snapshot);
  const matched=codex?renderShared(snapshot.accounts):new Set();
  const renderCard = (row, ordered, group = null) => {
    const card = element('article');
    card.className = 'account';
    const header = element('div');
    header.className = 'account-header';
    const title = element('h2', displayName(row));
    title.tabIndex = 0;
    title.title = [displayName(row), row.email !== displayName(row) ? row.email : null,
      t("Двойной щелчок или F2 — переименовать")].filter(Boolean).join('\n');
    title.addEventListener('dblclick', () => rename(row, header, title));
    title.addEventListener('keydown', event => {
      if (event.key === 'F2' || event.key === 'Enter') {
        event.preventDefault();
        rename(row, header, title);
      }
    });
    title.setAttribute('aria-label', t("{0}. Двойной щелчок или F2 для переименования.", [displayName(row)]));
    const movable = Number.isInteger(row.position) && (craft || !['PARKED', 'DEAD'].includes(row.status));
    if (!groupControls && movable && (craft || (snapshot.orderKnown && !snapshot.orderPending)) && !changingPriority) {
      const grip = element('button'); window.AgentLimitsPanels.icon(grip,'drag');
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
        if (target) void setPriority(row, grip, target.id, group);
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
        if (selected) void setPriority(selected, grip, row.id, group);
      });
      header.append(grip);
    }
    header.append(title);
    if (Number.isInteger(row.position)) {
      const badge = element('span', `№ ${row.position}`);
      badge.className = 'position';
      badge.title = craft ? t("Позиция в очереди CraftAnything") : t("Позиция в очереди Hermes");
      header.append(badge);
    }
    const list = quota(row);
    card.append(header);
    const email = element('small', row.email ?? '');
    email.className = 'account-email';
    email.hidden = (!craft || codex) && (!row.email || row.email === displayName(row));
    if (row.email) email.title = row.email;
    const identity = element('div'); identity.className = 'account-identity'; identity.append(email);
    if(codex&&matched.has(row.id)){
      const badge=element('small','Hermes');badge.className='shared-match';
      badge.title='Та же почта в Hermes и Codex';identity.prepend(badge);
    }
    if (row.active) { const selected = element('small',t('Выбран для новых запусков')); selected.className='account-selected'; identity.append(selected); }
    const routeLabel=row.routeTag?'Прокси #'+row.routeTag:'Прокси';
    if(row.proxied||row.proxyIssue){
      const marker=element('small',row.proxyIssue?routeLabel+' · ?':routeLabel);
      marker.title=row.proxyIssue?'Подключение не подтверждено. Проверьте профиль и обновите лимиты.':'Прокси аккаунта OpenAI';
      marker.className='proxy-tag';
      identity.append(marker);
    }
    card.append(identity, list);
    const accountMore = element('details'); accountMore.className='account-more';
    accountMore.append(element('summary',t('Настройки аккаунта')));
    window.AgentLimitsPanels.bind(accountMore);
    if(codex&&(row.proxied||row.proxyIssue)){
      accountMore.append(element('p',row.errorCode==='ROUTE_UNCONFIRMED'?
        'Не удалось определить прокси. Проверьте, что в Hermes есть только одна карточка с этой почтой.':
        routeLabel+' · Настраивается в карточке этого же аккаунта на вкладке Hermes.'));
    }
    if(codex&&row.errorCode==='ROUTE_UNCONFIRMED'){
      const address=element('input');
      address.type='email';address.placeholder='Почта аккаунта OpenAI';
      address.setAttribute('aria-label',address.placeholder);
      const note=element('p','Если вход сохранён в Windows, укажите почту аккаунта с прокси из Hermes.');
      accountMore.append(address,button('Связать с Hermes',async()=>{
        try{
          await rpc('profile.route',{accountId:row.id,email:address.value});
          await sync('usage.refresh');
        }catch{note.textContent='Не удалось связать профиль. Проверьте адрес и назначенный прокси.';}
      }),note);
    }
    const accountHome = element('div'); accountHome.className='account-settings-home'; accountHome.append(accountMore);
    card.append(accountHome);
    const date=billing.get(craft?source+':'+row.id:row.label);
    const days=daysLeft(date);
    const subscription=element('button');
    subscription.type='button';subscription.className='subscription-line';
    const value=days===null?'Указать дату':days===0?'Сегодня':billingFormat.format(calendarDay(date));
    subscription.append(element('span',t('Подписка')),element('strong',value));
    if(days!==null){
      subscription.title=days<0?'Указанная дата прошла':'До окончания подписки '+days+' дн.';
      if(days<=5)subscription.classList.add('due');
    }
    subscription.onclick=()=>{
      window.AgentLimitsPanels.open(accountMore,subscription);
      const input=accountMore.querySelector('input[type=date]');
      input?.focus(); input?.scrollIntoView({block:'nearest'});
    };
    card.append(subscription);
    if (Object.hasOwn(states, row.status)) {
      const state = element('small', states[row.status]);
      state.className = 'account-state'; state.dataset.status=row.status;
      identity.append(state);
    }
    if (craft) {
      const controls = element('div');
      accountMore.append(billingRow(row, null, group));
      controls.className = 'panel-actions';
      const select = button(row.active ? t("Выбран") : t("Выбрать"), () => mutate('profile.select', { accountId: row.id }));
      select.disabled = row.active || !(codex ? ['READY'] : ['READY','UNKNOWN']).includes(row.status);
      controls.append(select);
      if (!codex || row.status !== 'READY') controls.append(button(t("Войти"), () => mutate('profile.login', { accountId: row.id })));
      if (!codex && row.active && row.status === 'LIMITED') {
        const next = ordered.find(p => !p.active && p.status === 'READY');
        controls.append(element('p', next ? t("Следующий доступный: {0}. Выберите его вручную или дождитесь сброса.", [displayName(next)]) : t("Дождитесь сброса лимита.")));
      }
      accountMore.append(controls);
      return card;
    }
    if (row.reset && !Number.isFinite(row.fiveHourReset) && !Number.isFinite(row.weeklyReset)) {
      const reset = element('p', 'Сброс · '+row.reset);
      reset.className = 'reset';
      reset.title = t("Hermes отдаёт одно время сброса на аккаунт, для окна с максимальным расходом.");
      card.append(reset);
    }
    const credits=row.bank??(snapshot.credits&&row.label===(snapshot.credits.label??snapshot.credits.email)?snapshot.credits:null);
    if(credits?.dates?.length){
      const dates=credits.dates.map(date=>dateFormat.format(date)).join(', ');
      const info=element('p','Сбросы доступны до '+dates);info.className='credits';accountMore.append(info);
    }
    if(!craft&&!codex&&row.id) {
      const feedback=element('p','');
      feedback.setAttribute('role','status');
      const again=button('Перезайти',async()=>{
        feedback.textContent='Открываем браузер с сохранёнными настройками…';
        try {
          const request=(method,params)=>host.service.request('hermes-usage','login.'+method,params);
          let {state,tag}=await request('reauth',{accountId:row.id});
          while(tag && ['starting','opened'].includes(state)){
            if(state==='opened')feedback.textContent='Войдите в тот же аккаунт в браузере. На вход есть 5 минут.';
            await new Promise(resolve=>setTimeout(resolve,750));
            state=(await request('status',{tag})).state;
          }
          feedback.textContent=state==='complete'?'Вход обновлён. Настройки сохранены.':
            state==='busy'?'Уже идёт вход.':state==='unreachable'?'Прокси недоступен. Проверьте подключение.':
            'Вход не подтверждён. Проверьте аккаунт и настройки прокси.';
        } catch { feedback.textContent='Сервис входа недоступен. Проверьте разрешения плагина.'; }
      });
      again.title='Войти заново в этот аккаунт с прежними настройками подключения';
      accountMore.append(again,feedback);
      proxyPanel(accountMore,row);

    }
    const billingControl=billingRow(row,credits,group);
    accountMore.querySelector('summary').after(billingControl);
    accountMore.append(billingControl.querySelector('.delete-account'));
    const resets=element('div');resets.className='bank-row';
    const count=credits?.count;
    resets.append(element('span','Сбросы'),element('strong',Number.isInteger(count)?String(count):'—'));
    if(count>0){
      const ready=row.bank?!!row.bank.offer:snapshot.canRedeemReset;
      const reset=element('button','Сбросить лимиты');
      reset.type='button';reset.className='redeem';reset.disabled=!ready||applyingReset;
      reset.title=ready?'Потребуется подтверждение':'Обнови данные перед сбросом';
      reset.onclick=()=>{
        if(window.AgentLimitsPanels.active())return;
        const sheet=element('details');sheet.className='confirm-reset';
        sheet.append(element('summary','Сбросить лимиты?'),element('p',displayName(row)),
          element('p','Будет использован 1 сброс из '+count+'. Это действие нельзя отменить.'));
        const accept=button('Использовать 1 сброс',async()=>{
          if(applyingReset||!sheet.open)return;
          window.AgentLimitsPanels.close();
          await redeemReset(row.label,row.bank?{accountId:row.id,offer:row.bank.offer,confirmed:true}:null);
        });
        sheet.append(button('Отмена',()=>window.AgentLimitsPanels.close()),accept);
        card.append(sheet);window.AgentLimitsPanels.open(sheet,reset);
        sheet.closest('dialog')?.addEventListener('close',()=>sheet.remove(),{once:true});
      };
      resets.append(reset);
    }
    card.append(resets);
    const canMove = row.status !== 'PARKED' && row.status !== 'DEAD' && Number.isInteger(row.position) && row.position > 1;
    const prefer = element('button', row.position === 1 ? t("Первый в очереди") : canMove ? t("↑ Использовать первым") : t("Порядок недоступен"));
    prefer.type = 'button';
    prefer.className = 'prefer';
    prefer.disabled = !canMove || !snapshot.orderKnown || snapshot.orderPending || changingPriority;
    prefer.title = t("Для новых сессий с порядком fill_first. Автобалансировка Hermes может изменить порядок.");
    prefer.addEventListener('click', () => void setPriority(row, prefer, null, group));
    persistent?.card(row,group,accountMore,card);
    if(canMove)accountMore.querySelector('.delete-account').before(prefer);
    return card;
  };
  const ordered = [...snapshot.accounts].sort((a, b) => (a.position ?? Infinity) - (b.position ?? Infinity));
  const focused = panel.contains(document.activeElement) && document.activeElement.matches('.task-relay input, .task-relay textarea') ? document.activeElement : null;
  const selection = focused ? [focused.selectionStart, focused.selectionEnd] : null;
  accounts.replaceChildren(...(groupControls ? groupControls.render(snapshot.accounts, renderCard) : ordered.map(row => renderCard(row, ordered))));
  if (!snapshot.accounts.length) {
    const empty = element('p',codex&&sharedRows.length?'Нет отдельных профилей Codex CLI.':t('Нет аккаунтов. Нажмите «Войти / добавить аккаунт», затем обновите данные.'));
    empty.className='empty-state'; accounts.append(empty);
  }
  for (const disabled of accounts.querySelectorAll('button:disabled')) if (!disabled.title) disabled.title=t('Действие недоступно: проверьте состояние аккаунта и обновите данные.');
  persistent?.update();relayControls?.mount();
  if (focused?.isConnected) { focused.focus({ preventScroll: true }); focused.setSelectionRange(...selection); }
  updated.textContent = Number.isFinite(snapshot.lastSuccess) ? dateFormat.format(snapshot.lastSuccess) : '—';
  if (Number.isFinite(snapshot.lastSuccess)) updated.dateTime = new Date(snapshot.lastSuccess).toISOString();
  else updated.removeAttribute('datetime');
  accounts.dataset.freshness = ['ok','accountsOnly','noAccounts','partial'].includes(snapshot.status) ? 'current' : 'unconfirmed';
}
document.addEventListener('agent-limits-panel-close', () => { draw(last); });
async function redeemReset(label,selection=null) {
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
    const result = await rpc('reset.redeem', selection||{label});
    action.textContent = messages[result.outcome] ?? t("Результат не подтверждён. Сначала проверьте статистику.");
  } catch {
    action.textContent = t("Результат не подтверждён. Сначала проверьте статистику.");
  } finally {
    applyingReset = false;

  }
  await sync('usage.refresh');
}
async function setPriority(row, button, targetId = null, group = null) {
  if (changingPriority) return;
  changingPriority = true;
  button.disabled = true;
  try {
    let result;
    if (group) {
      const ids = group.accountIds.filter(id => id !== row.id);
      const index = targetId === null ? 0 : ids.indexOf(targetId);
      if (index < 0) throw new Error('Unknown group target');
      ids.splice(index, 0, row.id);
      await rpc('group.update', { groupId: group.id, accountIds: ids, expectedAccountIds: [...group.accountIds] });
      await groupControls.refresh();
      result = { ok: true, position: index + 1 };
    } else result = await rpc('priority.set', { accountId: row.id, targetId });
    action.textContent = group && result.ok ? t("Позиция в группе № {0}.", [result.position]) : craft && result.ok ? t("Позиция № {0}.", [result.position]) : result.ok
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
    if(codex)void loadShared();
    updateTerminalPreview();
    if (groupControls) await groupControls.refresh().catch(() => {});
    if (relayControls) await relayControls.refresh().catch(() => {});
    if (last.error) void recordError(source, '', last.error.code, last.error.at);
    for (const row of last.accounts) {
      if (Number.isFinite(row.checkedAt) && (row.errorCode || ['SIGNED_OUT', 'UNKNOWN', 'DEAD'].includes(row.status))) {
        void recordError(source, (row.number?'№'+row.number+' · ':'')+displayName(row)+(row.routeTag?' · #'+row.routeTag:''), row.errorCode || row.status, row.checkedAt || last.lastSuccess || Date.now());
      }
    }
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
    void recordError(source, '', /native code is turned off|нативный код.*выключен/i.test(String(error?.message ?? error)) ? 'permission' : 'failed');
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
  if (groupControls) await groupControls.refresh().then(() => { if (groupControls.selected()) draw(last); }).catch(() => {});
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
      action.textContent = method === 'profile.select' ? codex ? t("Аккаунт выбран для новых терминалов Codex.") : t("Профиль выбран для новых запусков Craft.") : method === 'craft.launch' ? t("Craft запущен.") : '';
    }
  } catch (error) {
    const blocked = /native code is turned off|нативный код этого плагина выключен/i.test(String(error?.message ?? error));
    void recordError(source, params?.accountId || '', 'action');
    action.textContent = login && blocked ? t("Вход не запущен: в CanvasTTY откройте Настройки → Агенты → Нативный код расширений и проверьте разрешение для «Лимитов агентов».") : login ? t("Запуск входа не подтверждён. Открытие браузера не проверено.") : method === 'craft.launch' ? t("Не удалось запустить Craft. Проверьте выбранный профиль и закройте уже открытый Craft.") : t("Не удалось выполнить действие. Проверьте разрешение нативного сервиса.");
  }
  await sync('usage.get');
}
field('add').textContent = craft ? t("Добавить аккаунт") : t("Войти / добавить аккаунт");
field('add').onclick = event => {
  const target = event.currentTarget;
  target.disabled = true;
  const start=craft?mutate('profile.add',null):window.AgentLimitsLogin.open();
  void start.catch(()=>{action.textContent='Не удалось открыть карточку входа. Проверь разрешения плагина в CanvasTTY.';})
    .finally(()=>{target.disabled=false;});
};
field('launch').hidden = !craft || codex;
field('launch').onclick = () => void mutate('craft.launch', null);
if (codex) {
  const details = element('details'); details.className = 'task-relay independent-terminal';
  details.append(element('summary', t("Новый терминал Codex")), element('p', t("Выбранный аккаунт закрепляется за карточкой. Эстафета не включается.")));
  window.AgentLimitsPanels.bind(details);
  const form = element('form'), inputs = {};
  for (const [key, label, max] of [['cwd', t("Рабочая папка нового терминала"), 4096], ['title', t("Название нового терминала"), 60]]) {
    const wrap = element('label', label), input = element('input');
    input.setAttribute('aria-label', label); input.required = true; input.maxLength = max;
    if (key === 'title') input.value = 'Codex';
    wrap.append(input); form.append(wrap); inputs[key] = input;
  }
  const submit = element('button', t("Открыть терминал Codex")); submit.type = 'submit'; form.append(submit); details.append(form);
  const preview = element('p'); preview.className='launch-preview'; preview.setAttribute('role','status'); form.prepend(preview);
  let creating = false;
  const updatePreview = () => {
    const account=last.accounts.find(row=>row.active && row.status==='READY');
    preview.textContent=t('Группа: {0}. Аккаунт: {1}. Папка: {2}.',[groupControls?.selected()?.name || t('Без группы'),account ? displayName(account) : t('Не выбран'),inputs.cwd.value || t('Не указана')]);
    if(groupControls?.selected()?.codexModel)preview.textContent+=' Модель · '+groupControls.selected().codexModel;
    submit.disabled=creating || !account; submit.title=account ? '' : t('Сначала выберите доступный аккаунт.');
  };
  details.addEventListener('toggle',updatePreview); form.addEventListener('input',updatePreview);
  updateTerminalPreview = updatePreview;
  panel.append(details);
  form.onsubmit = async event => {
    event.preventDefault(); if (creating) return;
    creating = true; submit.disabled = true;
    try {
      const account = last.accounts.find(row => row.active && row.status === 'READY');
      if (!account) throw new Error('No ready selected account');
      const selectedGroup = groupControls?.selected();
      const result = await rpc('terminal.launch', { cwd: inputs.cwd.value, title: inputs.title.value,
        accountId: account.id, ...(selectedGroup ? { groupId: selectedGroup.id } : {}) });
      if (result?.created !== true || typeof result.sessionId !== 'string') throw new Error('Unconfirmed card');
      action.textContent = t("Карточка Codex создана. Готовность исполнителя проверьте в терминале.");
    } catch {
      void recordError(source, '', 'action');
      action.textContent = t("Запуск не подтверждён. Проверьте карточки перед повтором.");
    } finally { creating = false; updatePreview(); }
  };
  window.AgentLimitsBackground?.({panel,rpc,groups:groupControls,accounts:()=>last.accounts,displayName});
}
let ready;
return active => {
  panel.hidden = !active;
  commands.hidden = !active;
  clearTimeout(timer);
  if (!active) return;
  if (!ready) ready = start();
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
      state.textContent = ({ configured: t("Hermes включён в CraftAnything. Данные активной сессии недоступны."),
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
      await window.AgentLimitsLogin.open();
      state.textContent='Открыта форма входа в Hermes.';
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
  return createPanel(panel, tab.dataset.tab === 'codex', tab.dataset.tab === 'codex');
});
function show(index) {
  tabs.forEach((tab, i) => {
    tab.setAttribute('aria-pressed', String(i === index));
    panels[i](i === index);
  });
}
tabs.forEach((tab, i) => tab.addEventListener('click', () => show(i)));
const more=document.querySelector('#more-tools');
more.onclick=()=>{
  const visible=more.getAttribute('aria-expanded')!=='true';
  more.setAttribute('aria-expanded',String(visible));
  document.body.classList.toggle('legacy-controls',visible);
  for(const tab of tabs.slice(1))tab.hidden=!visible;
  if(!visible)show(0);
};
show(0);

})();


