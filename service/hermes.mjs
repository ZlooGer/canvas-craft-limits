import {createProxyService} from './proxy-service.mjs';
import {createCoordinator} from './coordinator.mjs';
import {createTerminalNotifications} from './terminal-notifications.mjs';
import {createWindowsToastSender} from './windows-toast.mjs';
import { spawn } from 'node:child_process';
import { createGroups } from './groups.mjs';
import { createHermesLaunch } from './hermes-launch.mjs';
import { createTasks } from './tasks.mjs';
import { randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { readFile, readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';

const MAX_AGE = 300_000;
const MIN_INTERVAL = 120_000;
const HEADER = '[openai-codex] 5-hour + weekly usage';
const ROW = /^  (.{1,160}?)\s{2,}(active|BENCHED|LIMITED|PARKED|DEAD)\s+(n\/a\b|\d+%\s+\[[.#=]+\])(.*)$/u;
const FIELD = /^(5h|week)\s+(\d{1,3})%$/u;
// Run inside the installed Hermes runtime. Only usage figures and opaque pool IDs leave it.
const POOL_USAGE_SCRIPT = String.raw`
import json
import os
import sys
from concurrent.futures import ThreadPoolExecutor

sys.path.insert(0, os.getcwd())
from agent.account_usage import _codex_backend_urls, _codex_headers, _codex_window_labels, _get_json
from agent.credential_pool import load_pool

usage_url = _codex_backend_urls('https://chatgpt.com/backend-api/codex')[0]

def read_windows(entry):
    row = {'id': entry.id}
    if entry.auth_type != 'oauth' or not entry.runtime_api_key:
        return row
    try:
        headers = _codex_headers(entry.runtime_api_key, None)
        response = _get_json(usage_url, headers, timeout=8.0)
        limits = response.get('rate_limit') or {}
        for key, label in _codex_window_labels(limits):
            window = limits.get(key) or {}
            if label in ('Session', 'Weekly'):
                row[label] = [window.get('used_percent'), window.get('reset_at')]
    except Exception:
        pass
    return row

with ThreadPoolExecutor(max_workers=4) as workers:
    rows = list(workers.map(read_windows, load_pool('openai-codex').entries()))
print(json.dumps(rows, allow_nan=False))
`;

export function parseUsage(output) {
  const lines = output.replace(/\x1b\[[0-9;]*m/g, '').split(/\r?\n/u);
  if (!lines.includes(HEADER)) throw new Error('Unrecognized usage header');
  const accounts = new Map();
  for (const line of lines) {
    const match = line.match(ROW);
    if (!match) continue;
    const [, rawLabel, status, percent, tail] = match;
    const label = rawLabel.trim();
    if (!label || /[\p{Cc}\p{Cf}]/u.test(label) || accounts.has(label)) throw new Error('Invalid account name');
    const windows = new Map();
    let reset = null;
    if (percent !== 'n/a') {
      const detail = tail.match(/\(([^()]*)\)\s*$/u)?.[1] ?? '';
      for (const part of detail.split(' · ')) {
        const field = part.match(FIELD);
        if (field && Number(field[2]) <= 100) windows.set(field[1], Number(field[2]));
      }
      const displayedReset = tail.trim().match(/^(?:(Mon|Tue|Wed|Thu|Fri|Sat|Sun) )?([0-2]\d:[0-5]\d)\s+\(/u);
      if (windows.size && displayedReset) {
        const weekdays = { Mon: 'пн', Tue: 'вт', Wed: 'ср', Thu: 'чт', Fri: 'пт', Sat: 'сб', Sun: 'вс' };
        reset = displayedReset[1] ? `${weekdays[displayedReset[1]]} ${displayedReset[2]}` : displayedReset[2];
      }
    }
    accounts.set(label, { label, status, fiveHour: windows.get('5h') ?? null, weekly: windows.get('week') ?? null, reset });
  }
  if (accounts.size === 0) throw new Error('No recognizable account rows');
  return Array.from(accounts.values());
}

export function parseConfiguredModel(yaml) {
  const modelBlock = yaml.match(/^model:[ \t]*(?:#[^\r\n]*)?\r?\n((?:[ \t]+[^\r\n]*\r?\n|\r?\n)+)/mu)?.[1];
  if (!modelBlock) return null;
  const provider = modelBlock.match(/^  provider:[ \t]*["']?openai-codex["']?[ \t]*(?:#.*)?$/mu);
  if (!provider) return null;
  return modelBlock.match(/^  default:[ \t]*["']?([a-zA-Z0-9][a-zA-Z0-9._/-]{0,80})["']?[ \t]*(?:#.*)?$/mu)?.[1] ?? null;
}

function localAppData() {
  const local = process.env.LOCALAPPDATA;
  return local && isAbsolute(local) ? local : join(homedir(), 'AppData', 'Local');
}

function hermesHome() {
  const home = process.env.HERMES_HOME;
  return home && isAbsolute(home) ? home : join(localAppData(), 'hermes');
}

async function configuredModel() {
  try {
    return parseConfiguredModel(await readFile(join(hermesHome(), 'config.yaml'), 'utf8'));
  } catch {
    return null;
  }
}

export function createFeed(read, now = Date.now, readModel = async () => null) {
  let accounts = [], status = 'empty', lastSuccess = null, checkedAt = null, running = false;
  let model = null;
  let failure = null;
  function get() {
    const age = checkedAt === null ? MAX_AGE : Math.max(0, now() - checkedAt);
    const stale = age >= MAX_AGE && (status === 'ok' || status === 'partial');
    return {
      status: running ? 'loading' : stale ? 'stale' : status,
      accounts,
      model,
      error: failure,
      lastSuccess,
      checkedAt,
      freshForMs: !stale && !running && (status === 'ok' || status === 'partial') ? MAX_AGE - age : 0,
      retryAfterMs: checkedAt === null ? 0 : Math.max(0, MIN_INTERVAL - age),
    };
  }
  async function update() {
    try {
      const [output, defaultModel] = await Promise.all([read(), readModel()]);
      model = defaultModel;
      accounts = Array.isArray(output) ? output : parseUsage(output);
      failure = null;
      status = accounts.every(row => row.fiveHour !== null && row.weekly !== null) ? 'ok' : 'partial';
      if (status === 'ok') lastSuccess = now();
    } catch (error) {
      status = error instanceof UsageError ? error.status : 'failed';
      const causes = {
        'Invalid account name': ['invalid-account-name', 'Повторяющиеся или некорректные имена аккаунтов в ответе Hermes.'],
        'Unrecognized usage header': ['invalid-response', 'Формат ответа Hermes не распознан.'],
        'No recognizable account rows': ['invalid-response', 'Hermes не вернул распознаваемые строки аккаунтов.'],
        timeout: ['timeout', 'Hermes не ответил вовремя.'],
        missing: ['missing', 'Исполняемый файл Hermes не найден.'],
        unsupported: ['unsupported', 'Эта версия Hermes не поддерживает получение лимитов.'],
      };
      const [code, message] = causes[error?.message] ?? ['failed', 'Получение лимитов Hermes завершилось ошибкой. Проверьте соединение и состояние авторизации.'];
      failure = { code, message, at: now() };
    } finally {
      checkedAt = now();
      running = false;
    }
  }
  function refresh(force = false) {
    if (!running && (force || !get().retryAfterMs)) {
      running = true;
      void update();
    }
    return get();
  }
  return { get, refresh };
}

class UsageError extends Error {
  constructor(status) { super(status); this.status = status; }
}

export function createHermesReader(home = hermesHome()) {
  const active = new Set();
  let usageSupported;
  const install = join(localAppData(), 'hermes');
  const executable = join(install, 'bin', 'hermes.exe');
  const runtime = join(install, 'hermes-agent');
  function run(args, timeout, { allowWarnings = false, poolUsage = false } = {}) {
    return new Promise((resolve, reject) => {
      if (process.platform !== 'win32') return reject(new UsageError('missing'));
      // The host already filters its environment. Strip Electron's mode flag from the CLI child.
      const env = { ...process.env, HERMES_HOME: home, PYTHONIOENCODING: 'utf-8', NO_COLOR: '1' };
      delete env.ELECTRON_RUN_AS_NODE;
      const program = poolUsage ? join(runtime, 'venv', 'Scripts', 'python.exe') : executable;
      const child = spawn(program, args, {
        env, cwd: poolUsage ? runtime : undefined, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'],
      });
      let settled = false, outputSize = 0;
      const chunks = [];
      function finish(error, text) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        active.delete(stopThis);
        if (error) reject(error); else resolve(text);
      }
      function stop(status) {
        if (settled) return;
        const systemRoot = process.env.SystemRoot ?? process.env.SYSTEMROOT;
        if (child.pid && child.exitCode === null && systemRoot && isAbsolute(systemRoot)) {
          const killer = spawn(join(systemRoot, 'System32', 'taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'], {
            shell: false, windowsHide: true, stdio: 'ignore', env,
          });
          killer.on('error', () => child.kill());
          killer.on('exit', code => { if (code !== 0 && child.exitCode === null) child.kill(); });
        } else if (child.pid && child.exitCode === null) child.kill();
        finish(new UsageError(status));
      }
      const timer = setTimeout(() => stop('timeout'), timeout);
      const stopThis = () => stop('failed');
      active.add(stopThis);
      child.stdout.on('data', chunk => {
        if (settled) return;
        outputSize += chunk.length;
        if (outputSize > 128 * 1024) stop('failed'); else chunks.push(chunk);
      });
      child.stdout.on('error', () => stop('failed'));
      child.on('error', error => finish(new UsageError(error.code === 'ENOENT' ? 'missing' : 'failed')));
      child.on('close', code => (code === 0 || (allowWarnings && code === 1))
        ? finish(null, Buffer.concat(chunks).toString('utf8'))
        : finish(new UsageError(args[0] === 'account' && code === 2 ? 'unsupported' : 'failed')));
    });
  }
  return {
    async read() {
      if (usageSupported !== false) {
        try {
          const result = await run(['account', 'openai-codex', 'usage'], 55_000);
          usageSupported = true;
          return result;
        } catch (error) {
          if (error.status !== 'unsupported') throw error;
          usageSupported = false;
        }
      }
      const output = await run(['-I', '-B', '-c', POOL_USAGE_SCRIPT], 22_000, { poolUsage: true });
      const rows = parsePoolUsage(output);
      if (!rows.some(row => row.fiveHour !== null || row.weekly !== null)) throw new UsageError('failed');
      return rows;
    },
    supportsUsage: () => usageSupported === true,
    order: (timeout = 22_000) => run(['auth', 'list', 'openai-codex'], timeout).then(parseOrder),
    identities: byId => run(['account', 'openai-codex', 'check'], 22_000, { allowWarnings: true }).then(output => parseIdentities(output, byId)),
    prefer: (id, position) => run(['auth', 'priority', 'openai-codex', id, String(position - 1)], 7_000),
    remove: id => run(['auth', 'remove', 'openai-codex', id], 6_000),
    stop: () => { for (const stop of active) stop(); },
  };
}

export function parsePoolUsage(output) {
  const rows = JSON.parse(output);
  if (!Array.isArray(rows)) throw new Error('Invalid Hermes usage');
  const ids = new Set();
  function readWindow(window) {
    const [percent, resetAt] = Array.isArray(window) ? window : [];
    const used = Number.isFinite(percent) && percent >= 0 && percent <= 100 ? Math.round(percent) : null;
    const reset = used !== null && Number.isSafeInteger(resetAt) && resetAt > 0 && resetAt < 253_402_300_800
      ? resetAt * 1000 : null;
    return [used, reset];
  }
  return rows.map(row => {
    const id = row?.id;
    if (typeof id !== 'string' || !/^[a-f0-9]{6,64}$/iu.test(id) || ids.has(id)) throw new Error('Invalid Hermes account ID');
    ids.add(id);
    const [fiveHour, fiveHourReset] = readWindow(row.Session);
    const [weekly, weeklyReset] = readWindow(row.Weekly);
    return { id, fiveHour, fiveHourReset, weekly, weeklyReset };
  });
}

export function parseIdentities(output, byId = new Map()) {
  const lines = output.replace(/\x1b\[[0-9;]*m/g, '').split(/\r?\n/u);
  const links = new Map();
  const ambiguous = new Set();
  const seenIds = new Set();
  for (let i = 0; i < lines.length; i += 1) {
    const header = /^\s+(?:OK|!!)\s+#\d+ id=([a-f0-9]{6,64})\s+label=(.+)$/iu.exec(lines[i]);
    const address = /^\s+account\s*:\s*([^\s@]+@[^\s@]+)\s*$/iu.exec(lines[i + 1])?.[1];
    if (!header) continue;
    const id = header[1].toLowerCase();
    if (seenIds.has(id)) byId.delete(id);
    else if (address && !/[\p{Cc}\p{Cf}]/u.test(address)) byId.set(id, address);
    seenIds.add(id);
    const label = header[2].trim();
    if (!label || !address) continue;
    const email = address.toLowerCase();
    if (links.has(email)) ambiguous.add(email);
    else links.set(email, label);
  }
  for (const email of ambiguous) links.delete(email);
  return links;
}

export function parseOrder(output) {
  const text = output.replace(/\x1b\[[0-9;]*m/g, '');
  const count = /^openai-codex\s*\((\d+) credentials?\):\s*$/mu.exec(text)?.[1];
  const accounts = new Map();
  for (const line of text.split(/\r?\n/u)) {
    const match = /^\s*#(\d+)\s+(.+?)\s+(oauth|api[-_]key|token)\s+id=([a-f0-9]{6,64})\s+priority=\d+\s+(.*)$/iu.exec(line);
    if (!match) continue;
    const [, position, rawLabel, kind, id, details] = match;
    const label = rawLabel.trim();
    if (!label || /[\p{Cc}\p{Cf}]/u.test(label) || accounts.has(id)) throw new Error('Invalid account row');
    const status = /\bauth failed\b/iu.test(details) ? 'DEAD'
      : /\bparked\b/iu.test(details) ? 'PARKED'
      : /\b(?:rate-limited|exhausted)\b/iu.test(details) ? 'LIMITED' : 'active';
    accounts.set(id, Object.defineProperty({ id, label, position: Number(position), status },'oauth',{value:kind.toLowerCase()==='oauth'}));
  }
  if ((count !== undefined && Number(count) !== accounts.size) ||
      (count === undefined && /^\s*#\d+/mu.test(text))) {
    throw new Error('Unrecognized account list');
  }
  return accounts;
}

export function accountRows(order, usage, emails = new Map()) {
  const usageById = new Map(usage.filter(row => row.id).map(row => [row.id, row]));
  const usageByLabel = new Map(usage.filter(row => !row.id).map(row => [row.label, row]));
  const counts = new Map();
  for (const row of order.values()) counts.set(row.label, (counts.get(row.label) ?? 0) + 1);
  return [...order.values()].map(row => {
    const metrics = usageById.get(row.id) ?? (counts.get(row.label) === 1 ? usageByLabel.get(row.label) : null);
    return {
      ...row,
      ...(metrics?.email ? {email:metrics.email} : emails.has(row.id.toLowerCase()) ? { email: emails.get(row.id.toLowerCase()) } : {}),
      status: row.status === 'active' && metrics?.status ? metrics.status : row.status,
      fiveHour: metrics?.fiveHour ?? null,
      fiveHourReset: metrics?.fiveHourReset ?? null,
      weekly: metrics?.weekly ?? null,
      weeklyReset: metrics?.weeklyReset ?? null,
      reset: metrics?.reset ?? null,
      ...(metrics?.bank?{bank:{count:metrics.bank.count,dates:metrics.bank.dates}}:{}),
      ...(metrics?.proxied?{proxied:true,routeTag:metrics.routeTag,proxyIssue:!!metrics.proxyIssue}:{}),
    };
  });
}

export function decodeCredits(account, response) {
  const email = account?.account?.type === 'chatgpt' ? account.account.email : null;
  const credits = response?.rateLimitResetCredits;
  if (typeof email !== 'string' || !email.includes('@') || !Number.isSafeInteger(credits?.availableCount) || credits.availableCount < 0) return null;
  const dates = Array.isArray(credits.credits) ? credits.credits.filter(row => row.status === 'available' &&
    Number.isSafeInteger(row.expiresAt) && row.expiresAt > 0 && row.expiresAt < 253402300800)
    .map(row => row.expiresAt * 1000).sort((a, b) => a - b) : [];
  return { email, count: credits.availableCount, dates };
}

async function codexExecutable() {
  const root = process.env.LOCALAPPDATA;
  if (!root || !isAbsolute(root)) return 'codex.exe';
  const dir = join(root, 'OpenAI', 'Codex', 'bin');
  try {
    const directories = await readdir(dir, { withFileTypes: true });
    const candidates = await Promise.all(directories.filter(entry => entry.isDirectory()).map(async entry => {
      const path = join(dir, entry.name, 'codex.exe');
      try { return { path, timestamp: (await stat(path)).mtimeMs }; } catch { return null; }
    }));
    return candidates.filter(Boolean).sort((a, b) => b.timestamp - a.timestamp)[0]?.path ?? 'codex.exe';
  } catch {
    return 'codex.exe';
  }
}

async function readCodexCredits(redemption = null) {
  const executable = await codexExecutable();
  return new Promise(resolve => {
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const child = spawn(executable, ['app-server', '--listen', 'stdio://'], {
      env, shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'],
    });
    let account = null;
    let settled = false;
    const input = createInterface({ input: child.stdout });
    function finish(value = null) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      input.close();
      child.stdin.destroy();
      if (child.exitCode === null) child.kill();
      resolve(value);
    }
    const timer = setTimeout(finish, 12_000);
    function send(message) {
      if (!settled) child.stdin.write(`${JSON.stringify(message)}\n`);
    }
    child.stdin.on('error', () => finish());
    child.on('error', () => finish());
    child.on('exit', () => finish());
    input.on('line', line => {
      if (line.length > 512_000) return finish();
      let reply;
      try { reply = JSON.parse(line); } catch { return; }
      if (![1, 2, 3, 4].includes(reply?.id)) return;
      if (!reply.result) return finish();
      if (reply.id === 1) {
        send({ method: 'initialized' });
        send({ id: 2, method: 'account/read', params: { refreshToken: false } });
      } else if (reply.id === 2) {
        account = reply.result;
        if (account?.account?.type !== 'chatgpt') return finish();
        send({ id: 3, method: 'account/rateLimits/read' });
      } else if (reply.id === 3) {
        const summary = decodeCredits(account, reply.result);
        const rows = reply.result.rateLimitResetCredits?.credits;
        const credit = (Array.isArray(rows) ? rows : [])
          .filter(row => row.status === 'available' && typeof row.id === 'string' &&
            (row.expiresAt === null || row.expiresAt * 1000 > Date.now()))
          .sort((a, b) => (a.expiresAt ?? Infinity) - (b.expiresAt ?? Infinity))[0];
        const accountId = reply.result.accountId;
        const target = summary?.count > 0 && credit && typeof accountId === 'string' && accountId
          ? { accountId, email: summary.email, creditId: credit.id } : null;
        if (!redemption) return finish({ summary, target });
        if (!matchesResetTarget(redemption, target)) return finish({ outcome: 'targetChanged' });
        send({ id: 4, method: 'account/rateLimitResetCredit/consume',
          params: { creditId: target.creditId, idempotencyKey: randomUUID() } });
      } else {
        finish({ outcome: reply.result.outcome });
      }
    });
    send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'canvastty_limits', title: 'CanvasTTY Limits', version: '1.2.0' } } });
  });
}

export function matchesResetTarget(expected, actual) {
  return Boolean(actual && expected.accountId === actual.accountId &&
    expected.email === actual.email && expected.creditId === actual.creditId);
}

function serve() {
  const cli = createHermesReader();
  let proxyService=null;
  const feed = createFeed(async()=>{
    if(!proxyService)return cli.read();
    let rows;
    try{rows=await proxyService.usage();}
    catch(error){if(proxyService.active())throw error;return cli.read();}
    if(!rows.length&&!proxyService.active())return cli.read();
    const usage=parsePoolUsage(JSON.stringify(rows));
    return usage.map((row,i)=>({...row,email:rows[i].email,bank:rows[i].bank,routeTag:rows[i].routeTag,proxied:rows[i].proxied===true,proxyIssue:rows[i].proxyIssue===true}));
  },Date.now,configuredModel);
  const input = createInterface({ input: process.stdin });
  let initialized = false;
  let groups = null, launcher = null, coordinator = null;
  let terminalNotifications = null, toastSender = null;
  const hostRequests = new Map();
  let closed = false;
  let credits = null;
  let resetTarget = null;
  let resetLabel = null;
  let resetRunning = false;
  const offers=new Map();
  let creditsPending = false;
  let creditsRequestedAt = null;
  let priorityRunning = false;
  let order = new Map();
  let orderPending = false;
  let orderKnown = false;
  let orderRequestedAt = null;
  let emails = new Map();
  let identitiesPending = null;
  let loginChild = null, attempt=null;
  const signingIn=()=>loginChild||['starting','opened'].includes(attempt?.state);
  function readIdentities() {
    if (!identitiesPending) {
      const next = new Map();
      identitiesPending = cli.identities(next).then(links => { emails = next; return links; })
        .finally(() => { identitiesPending = null; });
    }
    return identitiesPending;
  }
  async function updateOrder(timeout) {
    orderPending = true;
    orderRequestedAt = Date.now();
    try {
      order = await cli.order(timeout);
      orderKnown = true;
    } catch { orderKnown = false; }
    finally { orderPending = false; }
  }
  function close() {
    if (closed) return;
    closed = true;
    terminalNotifications?.close();
    toastSender?.close();
    for (const pending of hostRequests.values()) { clearTimeout(pending.timer); pending.reject(new Error('Host closed')); }
    hostRequests.clear();
    loginChild?.kill();
    coordinator?.close();
    cli.stop();
    input.close();
    process.stdin.pause();
  }
  const send = value => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...value })}\n`);
  const host = (method, params, timeoutMs = 15000) => new Promise((resolve, reject) => {
    const id = `hermes-${randomUUID()}`;
    const timer = setTimeout(() => { hostRequests.delete(id); reject(new Error('Host request unconfirmed')); }, timeoutMs);
    hostRequests.set(id, {resolve,reject,timer}); send({id,method,params});
  });
  input.on('line', line => {
    if (closed || line.length > 16_384) return;
    let request;
    try { request = JSON.parse(line); } catch { return; }
    if (request?.jsonrpc !== '2.0') return;
    if (request.method === undefined && typeof request.id === 'string') {
      const pending = hostRequests.get(request.id); if (!pending) return;
      hostRequests.delete(request.id); clearTimeout(pending.timer);
      request.error ? pending.reject(new Error('Host request failed')) : pending.resolve(request.result);
      return;
    }
    if (request.method === 'canvastty.initialize' && request.id === undefined) {
      initialized = request.params?.apiVersion === 2 && request.params?.serviceId === 'hermes-usage';
      if (initialized && typeof request.params.dataDir === 'string' && isAbsolute(request.params.dataDir)) {
        proxyService=createProxyService({dataDir:request.params.dataDir,install:join(localAppData(),'hermes'),
          home:hermesHome(),known:accountId=>orderKnown&&order.has(accountId)});
        groups = createGroups(join(request.params.dataDir, 'hermes-groups.json'), async () => {
          if (!orderKnown || orderPending) throw new Error('Account inventory unavailable');
          return [...order.keys()];
        });
        const tasks=createTasks({file:join(request.params.dataDir,'hermes-tasks.json'),groups});
        launcher = createHermesLaunch({root:join(request.params.dataDir,'hermes-launches'),
          authority:join(hermesHome(),'auth.json'),groups,tasks,host,executable:join(localAppData(),'hermes','bin','hermes.exe')});
        launcher.tasks=tasks;
        coordinator=createCoordinator({root:join(request.params.dataDir,'hermes-launches'),tasks,groups,launcher,host:(method,params)=>host(method,params,65000)});
        void coordinator.start().catch(()=>process.stderr.write('Plugin coordinator endpoint unavailable\n'));
        if (process.platform === 'win32' && !terminalNotifications) {
          toastSender = createWindowsToastSender();
          terminalNotifications = createTerminalNotifications({host,notify:note=>toastSender.send(note),report:code=>process.stderr.write(code+'\n')});
          void terminalNotifications.start();
        }
      }
      return;
    }
    if (request.method === 'canvastty.shutdown' && request.id === undefined) return close();
    if (request.method === 'canvastty.sessions.event' && request.id === undefined) {
      if (initialized) terminalNotifications?.observe(request.params);
      return;
    }
    if (!Number.isSafeInteger(request.id)) return;
    const { id, method, params } = request;
    if (method === 'notifications.status' && initialized) return send({id,result:terminalNotifications?.status() ?? {subscribed:false,supported:false}});
    if (!initialized) return send({ id, error: { code: -32000, message: 'Service not initialized' } });
    if(method==='accounts.shared'){
      if(orderRequestedAt===null&&!orderPending)void updateOrder();
      const accounts=orderKnown?accountRows(order,feed.get().accounts,emails).filter(r=>order.get(r.id)?.oauth).map(({id,position,email,routeTag,status})=>
        ({id,position,email,routeTag,status})):[];
      return send({id,result:{accounts,unavailable:!orderKnown&&!orderPending}});
    }
    if(method==='login.test'&&proxyService){
      void proxyService.testLogin(params?.route).then(result=>send({id,result}))
        .catch(()=>send({id,result:{error:'unreachable'}}));
      return;
    }
    if(method==='login.status'){
      const result=attempt&&attempt.tag===params?.tag?attempt:{state:'expired'};
      return send({id,result});
    }
    if((method==='login.start'||method==='login.reauth')&&proxyService){
      if(signingIn())return send({id,result:{state:'busy'}});
      const reauth=method==='login.reauth';
      if(reauth ? !orderKnown || !order.get(params?.accountId)?.oauth || Object.keys(params).length!==1
                : !params || !(params.direct===true&&params.route===null || params.direct===false&&params.route&&typeof params.route==='object'))
        return send({id,result:{state:'invalid'}});
      const tag='Hermes-'+randomUUID();
      attempt={tag,state:'starting'};
      void proxyService.login(reauth?{tag,accountId:params.accountId}:{tag,route:params.route,direct:params.direct},state=>{attempt.state=state;})
        .then(state=>{
          attempt.state=state;
          if(state==='complete'&&!closed){feed.refresh(true);void updateOrder();}
        }).catch(()=>{attempt.state='failed';});
      return send({id,result:attempt});
    }
    if(typeof method==='string'&&method.startsWith('proxy.')&&proxyService){
      void proxyService.call(method,params).then(result=>{
        if(!result.error&&['proxy.set','proxy.remove'].includes(method)){
          resetTarget=resetLabel=credits=null;
          creditsRequestedAt=null;
          feed.refresh(true);
        }
        send({id,result});
      },()=>send({id,error:{code:-32000,message:'Proxy operation unavailable'}}));
      return;
    }
    if(method==='canvastty.launch.prepare'){
      void Promise.resolve().then(()=>launcher.contribute(params)).then(result=>send({id,result}),()=>send({id,result:{refuse:{reason:'Task/group launch is not owner-approved or its trusted context is invalid.'}}}));return;
    }
    if(method==='coordinator.launch'){
      void Promise.resolve().then(async()=>{if(!coordinator)throw new Error('Coordinator unavailable');await coordinator.start();return launcher.launchCoordinator(params);})
        .then(result=>send({id,result}),()=>send({id,error:{code:-32000,message:'Запуск оркестратора плагина не подтверждён; автоматического повтора нет.'}}));return;
    }
    // This stdin is the host service channel. The MCP relay has no owner mutation method.
    if(method==='task.list'||method==='task.approve'){
      const run=method==='task.list'?coordinator.snapshot():launcher.tasks.owner(method,params);
      void run.then(result=>send({id,result}),()=>send({id,error:{code:-32000,message:'Owner task assignment refused'}}));return;
    }
    if (method === 'terminal.launch' || (typeof method === 'string' && method.startsWith('canvastty.environment.'))) {
      if (!launcher) return send({id,error:{code:-32000,message:'Group launcher unavailable'}});
      const run = method === 'terminal.launch' ? launcher.launch(params) : launcher.environment(method.slice('canvastty.environment.'.length),params);
      void run.then(result=>send({id,result}),()=>send({id,error:{code:-32000,message:'Запуск группы Hermes не подтверждён; автоматического повтора нет.'}}));
      return;
    }
    if (typeof method === 'string' && method.startsWith('group.')) {
      if (!groups) return send({ id, error: { code: -32000, message: 'Account groups unavailable' } });
      void groups.dispatch(method, params).then(result => send({ id, result }),
        () => send({ id, error: { code: -32000, message: 'Account group operation failed' } }));
      return;
    }
    if (method === 'settings.legacy' && params == null) {
      const keys = ['account-display-names-by-id', 'account-display-names',
        'account-display-numbers-by-id', 'account-subscription-end-dates', 'positionPinned'];
      const read = async () => {
        if (!process.env.APPDATA) return {};
        const file = join(process.env.APPDATA, 'canvastty', 'plugin-storage', 'local.hermes-chatgpt-limits.json');
        try {
          const data = JSON.parse(await readFile(file, 'utf8'));
          return Object.fromEntries(keys.filter(key => Object.hasOwn(data, key)).map(key => [key, data[key]]));
        } catch (error) {
          if (error.code === 'ENOENT') return {};
          throw error;
        }
      };
      void read().then(result => send({ id, result }),
        () => send({ id, error: { code: -32000, message: 'Legacy settings unavailable' } }));
      return;
    }
    if (method === 'profile.login' && params == null) {
      // An outdated widget must not silently open the user's default browser.
      if(proxyService)return send({id,error:{code:-32602,message:'Use the Hermes sign-in card'}});
      if (signingIn()) return send({ id, result: { state: 'pending' } });
      const env = { ...process.env, HERMES_HOME: hermesHome(), PYTHONUNBUFFERED: '1', NO_COLOR: '1' };
      delete env.ELECTRON_RUN_AS_NODE;
      const child = spawn(join(localAppData(), 'hermes', 'bin', 'hermes.exe'),
        ['auth', 'add', 'openai-codex', '--type', 'oauth', '--browser'],
        { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      loginChild = child;
      let replied = false;
      const reply = state => {
        if (replied) return;
        replied = true;
        clearTimeout(timer);
        process.stderr.write(`[hermes-login] ${state}\n`);
        if (!closed) send({ id, result: { state } });
      };
      const timer = setTimeout(() => reply('pending'), 10_000);
      let tail = '';
      child.stdout.setEncoding('utf8').on('data', chunk => {
        // Never forward CLI output: it can contain an OAuth URL or device code.
        const text = tail + chunk;
        tail = text.slice(-256);
        if (text.includes('Browser opened for OpenAI authorization.')) reply('browserOpened');
        if (text.includes('Could not open the browser automatically; use the URL above.')) {
          reply('browserUnavailable');
          child.kill();
        }
      });
      child.stderr.resume();
      child.once('error', error => reply(error.code === 'ENOENT' ? 'missing' : 'failed'));
      child.once('close', code => {
        loginChild = null;
        if (!closed) reply(code === 0 ? 'completed' : 'failed');
        if (code === 0 && !closed) { feed.refresh(true); void updateOrder(); }
      });
      return;
    }
    if(method==='reset.redeem'&&params?.accountId){
      const offer=offers.get(params.accountId);
      const current=feed.get();
      const entry=current.accounts.find(a=>a.id===params.accountId);
      if(!offer||offer.used||resetRunning||priorityRunning||params.confirmed!==true||params.offer!==offer.id||
         !entry?.bank||!current.freshForMs||entry.bank.stamp!==offer.stamp||entry.bank.count<1)
        return send({id,result:{outcome:'targetChanged'}});
      offer.used=true;resetRunning=true;
      void proxyService.redeem({accountId:entry.id,stamp:offer.stamp,confirmed:true,requestId:offer.id})
        .then(result=>send({id,result:{outcome:result.outcome||'unconfirmed'}}),
              ()=>send({id,result:{outcome:'unconfirmed'}}))
        .finally(()=>{resetRunning=false;feed.refresh(true);});
      return;
    }
    if (method === 'reset.redeem') {
      const label = params?.label;
      if (proxyService?.active() || resetRunning || priorityRunning || creditsPending || !resetTarget || !resetLabel || label !== resetLabel ||
          !feed.get().accounts.some(row => row.label === label)) {
        return send({ id, error: { code: -32602, message: 'Reset unavailable' } });
      }
      const target = resetTarget;
      resetRunning = true;
      resetTarget = null;
      resetLabel = null;
      credits = null;
      creditsRequestedAt = null;
      void readCodexCredits(target).then(
        result => {
          if (result?.outcome === 'reset') feed.refresh(true);
          send({ id, result: result ?? { outcome: 'unconfirmed' } });
        },
        () => send({ id, result: { outcome: 'unconfirmed' } }),
      ).finally(() => { resetRunning = false; });
      return;
    }
    if (method === 'profile.remove') {
      const accountId = params?.accountId;
      if (params?.confirmed !== true || typeof accountId !== 'string' || !/^[a-f0-9]{6,64}$/i.test(accountId) || priorityRunning || orderPending || resetRunning) {
        return send({ id, error: { code: -32602, message: 'Confirmed account ID required' } });
      }
      priorityRunning = true;
      void (async () => {
        await groups.removeProfile(accountId, async () => {
          const before = await cli.order(3_000);
          if (!before.has(accountId)) throw new Error('Unknown account');
          await cli.remove(accountId);
          order = await cli.order(3_000);
          orderKnown = true;
          if (order.has(accountId) || [...before.keys()].some(key => key !== accountId && !order.has(key))) throw new Error('Removal not confirmed');
        }, params);
        emails.delete(accountId);
        feed.refresh(true);
        return { ok: true };
      })().then(result => send({ id, result }), () => send({ id, error: { code: -32000, message: 'Account removal not confirmed; refresh before retrying' } }))
        .finally(() => { priorityRunning = false; });
      return;
    }
    if (method === 'priority.set') {
      const selected = accountRows(order, feed.get().accounts).find(row => row.id === params?.accountId);
      if (priorityRunning || orderPending || !orderKnown || !selected || ['PARKED', 'DEAD'].includes(selected.status)) {
        return send({ id, error: { code: -32602, message: 'Unavailable account' } });
      }
      const target = params?.targetId == null ? 1 : order.get(params.targetId)?.position;
      if (!Number.isSafeInteger(target) || target < 1) {
        return send({ id, error: { code: -32602, message: 'Unavailable position' } });
      }
      priorityRunning = true;
      void cli.prefer(selected.id, target).then(
        async () => {
          await updateOrder(6_000);
          send({ id, result: { ok: orderKnown && order.get(selected.id)?.position === target, position: target } });
        },
        () => send({ id, error: { code: -32000, message: 'Priority update failed' } }),
      ).finally(() => { priorityRunning = false; });
      return;
    }
    if (method !== 'usage.get' && method !== 'usage.refresh') {
      return send({ id, error: { code: -32601, message: 'Unknown method' } });
    }
    if (params != null) return send({ id, error: { code: -32602, message: 'No parameters allowed' } });
    if (method === 'usage.refresh' && !orderPending && !priorityRunning &&
        (orderRequestedAt === null || Date.now() - orderRequestedAt >= MIN_INTERVAL)) {
      void updateOrder();
      if(!proxyService)void readIdentities().catch(() => {});
    }
    if (!proxyService?.active() && cli.supportsUsage() && !resetRunning &&
        (creditsRequestedAt === null || (method === 'usage.refresh' && Date.now() - creditsRequestedAt >= MAX_AGE))) {
      creditsRequestedAt = Date.now();
      creditsPending = true;
      void Promise.all([readCodexCredits(), readIdentities()]).then(([result, identities]) => {
        resetLabel = result?.summary ? identities.get(result.summary.email.toLowerCase()) ?? null : null;
        credits = resetLabel ? { ...result.summary, label: resetLabel } : null;
        resetTarget = resetLabel ? result?.target ?? null : null;
      }, () => { credits = null; resetTarget = null; resetLabel = null; })
        .finally(() => { creditsPending = false; });
    }
    const snapshot = method === 'usage.refresh' ? feed.refresh() : feed.get();
    const accounts = accountRows(order, snapshot.accounts, emails);
    for(const entry of accounts){
      const current=snapshot.accounts.find(a=>a.id===entry.id);
      if(!current?.bank?.count||!snapshot.freshForMs)continue;
      let offer=offers.get(entry.id);
      if(!offer||offer.stamp!==current.bank.stamp||offer.check!==snapshot.checkedAt){
        offer={id:randomUUID(),stamp:current.bank.stamp,used:false,check:snapshot.checkedAt};
        offers.set(entry.id,offer);
      }
      if(!offer.used&&!resetRunning)entry.bank.offer=offer.id;
    }
    if(proxyService?.active())resetTarget=resetLabel=credits=null;
    const status = orderPending ? 'loading' : orderKnown && !accounts.length ? 'noAccounts'
      : orderKnown && snapshot.status === 'unsupported' ? 'accountsOnly' : snapshot.status;
    send({ id, result: { ...snapshot, status, credits, creditsPending, orderPending, orderKnown,
      proxyMode:!!proxyService?.active(), identitiesPending: Boolean(identitiesPending),
      canRedeemReset: Boolean(resetTarget && !creditsPending && !resetRunning),
      accounts,
    } });
  }).on('close', close);
  process.on('SIGTERM', close);
}

if (process.argv[1] && pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url) serve();
