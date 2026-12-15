import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdir, readFile, writeFile, rename, readdir, stat, rmdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';

const root = join(process.env.LOCALAPPDATA, 'CanvasTTY-CraftCodex');
const metadata = join(root, 'profiles.json');
const profileHome = id => join(root, 'profiles', id);
const craft = join(process.env.ProgramFiles || 'C:\\Program Files', 'Craft Anything');
const period = 300_000;
const ownEnv = () => {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/^(ELECTRON_RUN_AS_NODE|OPENAI_API_KEY|CODEX_API_KEY|CODEX_HOME|CODEX_AUTH_TOKEN)$/i.test(key)) delete env[key];
  return env;
};
function profileEnv(id) { return { ...ownEnv(), CODEX_HOME: profileHome(id) }; }
async function codexExecutable() {
  const bin = join(process.env.LOCALAPPDATA, 'OpenAI', 'Codex', 'bin');
  const candidates = [];
  for (const entry of await readdir(bin, { withFileTypes: true }).catch(() => [])) {
    if (!entry.isDirectory()) continue;
    const file = join(bin, entry.name, 'codex.exe');
    try { candidates.push({ file, date: (await stat(file)).mtimeMs }); } catch { /* not a CLI */ }
  }
  const npmRoot = join(process.env.APPDATA, 'npm', 'node_modules', '@openai', 'codex', 'node_modules');
  const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
  const rustArch = arch === 'arm64' ? 'aarch64' : 'x86_64';
  const npm = join(npmRoot, '@openai', `codex-win32-${arch}`, 'vendor', `${rustArch}-pc-windows-msvc`, 'bin', 'codex.exe');
  if (await stat(npm).then(item => item.isFile(), () => false)) return npm;
  return candidates.sort((a, b) => b.date - a.date)[0]?.file ?? 'codex.exe';
}
async function load() {
  try { return JSON.parse(await readFile(metadata, 'utf8')); }
  catch (e) { if (e.code !== 'ENOENT') throw e; return { active: null, next: 1, profiles: [] }; }
}
async function save(state) {
  await mkdir(root, { recursive: true });
  const tmp = join(root, `${randomUUID()}.tmp`);
  await writeFile(tmp, JSON.stringify(state), { flag: 'wx' });
  await rename(tmp, metadata);
}
export function decodeLimits(result) {
  const snapshots = result?.rateLimitsByLimitId;
  const snapshot = snapshots?.codex ?? result?.rateLimits;
  const windows = [snapshot?.primary, snapshot?.secondary];
  function window(minutes) {
    const row = windows.find(w => w?.windowDurationMins === minutes);
    const used = row?.usedPercent;
    const reset = row?.resetsAt;
    return [Number.isFinite(used) && used >= 0 && used <= 100 ? Math.round(used) : null,
      Number.isSafeInteger(reset) && reset > 0 && reset < 253402300800 ? reset * 1000 : null];
  }
  const [fiveHour, fiveHourReset] = window(300);
  const [weekly, weeklyReset] = window(10080);
  return { fiveHour, fiveHourReset, weekly, weeklyReset };
}
async function probe(id) {
  const executable = await codexExecutable();
  return new Promise(resolve => {
    const child = spawn(executable, ['app-server', '--listen', 'stdio://'], {
      env: profileEnv(id), windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'],
    });
    const input = createInterface({ input: child.stdout });
    let settled = false, email = null;
    const fallback = () => finish({ email, status: email ? 'UNKNOWN' : 'DEAD' });
    const timer = setTimeout(fallback, 12000);
    function finish(result) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      input.close();
      child.stdin.destroy();
      if (child.exitCode === null) child.kill();
      resolve({ ...result, checkedAt: Date.now() });
    }
    const send = message => { if (!settled) child.stdin.write(`${JSON.stringify(message)}\n`); };
    child.on('error', fallback).on('exit', fallback);
    child.stdin.on('error', fallback);
    input.on('line', line => {
      if (line.length > 512_000) return fallback();
      let r;
      try { r = JSON.parse(line); } catch { return; }
      if (![1, 2, 3].includes(r?.id)) return;
      if (r.error || !r.result) return fallback();
      if (r.id === 1) {
        send({ method: 'initialized' });
        send({ id: 2, method: 'account/read', params: { refreshToken: false } });
      } else if (r.id === 2) {
        if (r.result.account?.type !== 'chatgpt') return finish({ status: 'SIGNED_OUT' });
        email = typeof r.result.account.email === 'string' ? r.result.account.email : null;
        send({ id: 3, method: 'account/rateLimits/read' });
      } else {
        const limits = decodeLimits(r.result);
        const status = [limits.fiveHour, limits.weekly].includes(100) ? 'LIMITED' :
          [limits.fiveHour, limits.weekly].includes(null) ? 'UNKNOWN' : 'READY';
        finish({ ...limits, email, status });
      }
    });
    send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'canvastty_craft_limits', version: '1.0.0' } } });
  });
}
const metrics = new Map();
let pending = null, lastRefresh = 0;
async function snapshot(refresh) {
  const state = await load();
  if (refresh && !pending && Date.now() - lastRefresh >= 15000 && state.profiles.length) {
    lastRefresh = Date.now();
    pending = (async () => {
      for (let i = 0; i < state.profiles.length; i += 3) await Promise.all(state.profiles.slice(i, i + 3).map(async p => {
        const result = await probe(p.id).catch(() => ({ status: 'DEAD', checkedAt: Date.now() }));
        metrics.set(p.id, result);
      }));
    })().finally(() => { pending = null; });
  }
  const accounts = state.profiles.map((p, i) => ({ ...metrics.get(p.id), ...p, position: i + 1, active: p.id === state.active }));
  return { accounts, status: pending ? 'loading' : !accounts.length ? 'noAccounts' : accounts.some(p => !p.checkedAt) ? 'empty' : 'ok',
    lastSuccess: Math.max(...accounts.map(p => p.checkedAt || 0)) || null, freshForMs: period };
}
let changes = Promise.resolve();
function update(work) {
  const result = changes.then(async () => {
    await mkdir(root, { recursive: true });
    const lock = join(root, 'profiles.lock');
    await mkdir(lock);
    try {
      const state = await load();
      const value = await work(state);
      await save(state);
      return value;
    } finally { await rmdir(lock); }
  });
  changes = result.catch(() => {});
  return result;
}
function selected(state, id) {
  const profile = state.profiles.find(p => p.id === id);
  if (!profile) throw new Error('Unknown profile');
  return profile;
}
async function login(id) {
  const exe = await codexExecutable();
  // The separate console belongs to the user. Keep OAuth URLs/codes out of RPC and logs.
  const command = `& '${exe.replaceAll("'", "''")}' login; if ($LASTEXITCODE -ne 0) { Read-Host 'Press Enter to close' }`;
  const encoded = Buffer.from(command, 'utf16le').toString('base64');
  await new Promise((resolve, reject) => {
    const child = spawn(join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      ['-NoProfile', '-EncodedCommand', encoded], { env: profileEnv(id), detached: true, stdio: 'ignore' });
    child.once('error', reject);
    child.once('spawn', () => { child.unref(); resolve(); });
  });
}
async function launch() {
  const state = await load();
  const p = selected(state, state.active);
  const info = await probe(p.id);
  if (!['READY', 'LIMITED', 'UNKNOWN'].includes(info.status)) throw new Error('Sign in to Codex first');
  const running = await new Promise((resolve, reject) => {
    const child = spawn(join(process.env.SystemRoot, 'System32', 'tasklist.exe'), ['/FI', 'IMAGENAME eq craft-anything.exe', '/FO', 'CSV', '/NH'], { windowsHide: true });
    let out = '';
    child.stdout.on('data', chunk => { out += chunk; });
    child.once('error', reject);
    child.once('close', code => code === 0 ? resolve(/"craft-anything\.exe"/i.test(out)) : reject(new Error('Process check failed')));
  });
  if (running) throw new Error('Close Craft before switching profiles');
  await new Promise((resolve, reject) => {
    const child = spawn(join(craft, 'craft-anything.exe'), [], { env: profileEnv(p.id), detached: true, stdio: 'ignore' });
    child.once('error', reject);
    child.once('spawn', () => { child.unref(); resolve(); });
  });
  return { ok: true };
}
const backendName = p => `CanvasTTY-Codex-${p.id}`;
async function craftCommand(...args) {
  return new Promise((resolve, reject) => {
    const child = spawn(join(craft, 'craft-anything-cli.exe'), args, { env: ownEnv(), windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    let out = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => { if ((out += chunk).length > 524288) child.kill(); });
    const timer = setTimeout(() => child.kill(), 15000);
    child.once('error', reject);
    child.once('close', code => {
      clearTimeout(timer);
      if (code !== 0) return reject(new Error('Craft CLI operation failed'));
      try { resolve(JSON.parse(out)); } catch { reject(new Error('Invalid Craft CLI response')); }
    });
  });
}
export async function registerBackend(p) {
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(p.id)) throw new Error('Invalid profile ID');
  const exe = await codexExecutable();
  const location = ['APPDATA', 'LOCALAPPDATA'].find(key => (process.env[key] && exe.startsWith(process.env[key] + '\\')));
  const suffix = location && exe.slice(process.env[location].length + 1);
  if (!suffix || !/^[a-zA-Z0-9_@.\\-]+$/.test(suffix)) throw new Error('Install Codex using its Windows installer or npm');
  const launcher = join(profileHome(p.id), 'codex-craft.cmd');
  const script = ['@echo off', 'setlocal DisableDelayedExpansion', 'set "CODEX_HOME=%~dp0."',
    'set "OPENAI_API_KEY="', 'set "CODEX_API_KEY="', 'set "CODEX_AUTH_TOKEN="',
    `"%${location}%\\${suffix}" %*`, 'exit /b %errorlevel%', ''].join('\r\n');
  await writeFile(launcher, script, 'ascii');
  const name = backendName(p);
  const backends = await craftCommand('ai', 'list');
  if (!Array.isArray(backends)) throw new Error('Invalid backend list');
  const existing = backends.find(b => b.name === name);
  if (!existing) await craftCommand('ai', 'add', '--kind', 'agent_cli', '--model', 'codex', name);
  else if (existing.kind !== 'agent_cli' || existing.model !== 'codex' || !existing.enabled) throw new Error('Managed backend disabled or modified');
  await craftCommand('ai', 'program', name, launcher);
  await craftCommand('ai', 'builder', name);
}
async function dispatch(method, params) {
  const id = params?.accountId;
  switch (method) {
    case 'integration.status': {
      try {
        const backends = await craftCommand('ai', 'list');
        if (!Array.isArray(backends)) return { status: 'unavailable' };
        const hermes = backends.filter(b => b?.kind === 'agent_cli' && b.model === 'hermes' && b.enabled === true);
        return { status: hermes.length === 1 ? 'configured' : hermes.length ? 'ambiguous' : 'not-configured' };
      } catch { return { status: 'unavailable' }; }
    }
    case 'usage.get': return snapshot(false);
    case 'usage.refresh': return snapshot(true);
    case 'craft.launch': return launch();
    case 'profile.add': return update(async state => {
      if (state.profiles.length >= 24) throw new Error('Too many profiles');
      const id = randomUUID();
      await mkdir(profileHome(id), { recursive: true });
      await writeFile(join(profileHome(id), 'config.toml'), 'cli_auth_credentials_store = "keyring"\n', { flag: 'wx' });
      state.profiles.push({ id, number: state.next++ });
      lastRefresh = 0;
      return { id };
    });
    case 'profile.login': {
      selected(await load(), id);
      await login(id);
      lastRefresh = 0;
      return { ok: true };
    }
    case 'profile.remove': return update(state => {
      if (params?.confirmed !== true || typeof id !== 'string' || !id) throw new Error('Confirmation required');
      const profile = selected(state, id);
      state.profiles.splice(state.profiles.indexOf(profile), 1);
      if (state.active === id) state.active = null;
      return { ok: true };
    });
    case 'profile.rename': return update(state => {
      const p = selected(state, id);
      if (params.name !== null && typeof params.name !== 'string') throw new Error('Invalid name');
      const name = params.name?.trim().slice(0, 60);
      if (name) p.name = name; else delete p.name;
      return { ok: true };
    });
    case 'profile.select': return update(async state => {
      const p = selected(state, id);
      const info = await probe(id);
      if (!['READY', 'UNKNOWN'].includes(info.status)) throw new Error('Sign in or wait for the limit to reset');
      if (info.status === 'UNKNOWN' && !info.email) throw new Error('Account not verified');
      await registerBackend(p);
      state.active = id;
      return { ok: true, backend: backendName(p) };
    });
    case 'priority.set': return update(state => {
      const p = selected(state, id);
      const target = params.targetId == null ? 0 : state.profiles.indexOf(selected(state, params.targetId));
      state.profiles.splice(state.profiles.indexOf(p), 1);
      state.profiles.splice(target, 0, p);
      return { ok: true, position: target + 1 };
    });
    default: throw new Error('Unknown method');
  }
}
async function cli(args) {
  const [command, id, name] = args;
  if (command === 'run') {
    const state = await load();
    const p = selected(state, state.active);
    const child = spawn(join(craft, 'craft-anything-cli.exe'), args.slice(1), { env: profileEnv(p.id), stdio: 'inherit' });
    child.on('error', () => { process.exitCode = 1; });
    child.on('exit', code => { process.exitCode = code ?? 1; });
    return;
  }
  if (command === 'refresh') {
    await snapshot(true);
    await pending;
  }
  const method = { list: 'usage.get', refresh: 'usage.get', add: 'profile.add', login: 'profile.login', select: 'profile.select', rename: 'profile.rename', reset: 'profile.rename', prefer: 'priority.set', launch: 'craft.launch' }[command];
  if (!method) throw new Error('Commands: list, refresh, add, login ID, select ID, rename ID NAME, reset ID, prefer ID [TARGET], run CRAFT_ARGS');
  console.log(JSON.stringify(await dispatch(method, { accountId: id, name: command === 'reset' ? null : name, targetId: name }), null, 2));
}
function serve() {
  const input = createInterface({ input: process.stdin });
  let initialized = false;
  const send = v => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...v })}\n`);
  input.on('line', async line => {
    if (line.length > 16384) return;
    let r;
    try { r = JSON.parse(line); } catch { return; }
    if (r?.jsonrpc !== '2.0') return;
    if (r.method === 'canvastty.initialize' && r.id === undefined) {
      initialized = r.params?.apiVersion === 2 && r.params.serviceId === 'craft-usage';
      return;
    }
    if (r.method === 'canvastty.shutdown' && r.id === undefined) { input.close(); process.stdin.pause(); return; }
    if (!Number.isSafeInteger(r.id)) return;
    try {
      if (!initialized) throw new Error('Not initialized');
      send({ id: r.id, result: await dispatch(r.method, r.params) });
    } catch { send({ id: r.id, error: { code: -32000, message: 'Craft profile operation failed' } }); }
  });
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  if (process.argv[2]) cli(process.argv.slice(2)).catch(e => { console.error(e.message); process.exitCode = 1; });
  else serve();
}
