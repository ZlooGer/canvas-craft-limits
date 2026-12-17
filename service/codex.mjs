import { randomUUID, createHash } from 'node:crypto';
import { createProxyService } from './proxy-service.mjs';
import { createGroups,modelId } from './groups.mjs';
import { createTasks } from './tasks.mjs';
import { createHermesLaunch } from './hermes-launch.mjs';
import { createStockRelay } from './stock-relay.mjs';
import { createProcessControl } from './process-control.mjs';
import { launchTerminal } from './terminal.mjs';
import {fleet} from './fleet.mjs';
import {orchestrator} from './orchestrator.mjs';
import {background} from './background.mjs';
import {command,claudePath} from './background-cli.mjs';
import { spawn } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { mkdir, readFile, writeFile, rename, readdir, stat, lstat } from 'node:fs/promises';
import { join, isAbsolute } from 'node:path';
import { homedir } from 'node:os';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';

const FRESH = 120_000;
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const failure = () => new Error('Codex profile operation failed');
const refusal = () => ({ refuse: { reason: 'Нет доступного аккаунта Codex с подтверждёнными актуальными лимитами. Обновите лимиты или войдите в аккаунт.' } });
const validUsed = value => Number.isFinite(value) && value >= 0 && value <= 100;
const validReset = value => Number.isSafeInteger(value) && value > 0 && value < 253402300800000 ? value : null;

const identityHash = email => createHash('sha256').update(email.toLowerCase()).digest('hex');
const validEmail = email => typeof email === 'string' && email.length <= 254 && /^[^@\s]+@[^@\s]+$/.test(email);

// Only extract the local identity hint. Codex remains the owner of the actual login.
export async function localEmail(folder) {
  const file = join(folder, 'auth.json');
  const info = await lstat(file).catch(err => { if (err.code !== 'ENOENT') throw err; });
  if (!info) return null;
  if (!info.isFile() || info.isSymbolicLink() || info.size > 1048576) throw failure();
  const tokens = JSON.parse(await readFile(file, 'utf8')).tokens;
  const emails = new Set();
  for (const token of [tokens?.id_token, tokens?.access_token]) {
    const body = token?.split('.')[1];
    if (!body) continue;
    const claims = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    const email = claims['https://api.openai.com/profile']?.email || claims.email;
    if (validEmail(email)) emails.add(email.toLowerCase());
  }
  if (emails.size !== 1) throw failure();
  return [...emails][0];
}

function validate(state) {
  if (!state || !Array.isArray(state.profiles) || state.profiles.length > 24 ||
      !Number.isSafeInteger(state.next) || state.next < 2 ||
      !(state.active === null || typeof state.active === 'string') ||
      (state.defaultRemoved !== undefined && typeof state.defaultRemoved !== 'boolean')) throw failure();
  const ids = new Set(), numbers = new Set();
  for (const p of state.profiles) {
    if (!p || (p.id !== 'default' && (typeof p.id !== 'string' || !UUID.test(p.id))) || ids.has(p.id) ||
        !Number.isSafeInteger(p.number) || p.number < 1 || p.number >= state.next || numbers.has(p.number) ||
        (p.id === 'default' ? p.number !== 1 : p.number === 1) ||
        (p.routeHash !== undefined && !/^[0-9a-f]{64}$/.test(p.routeHash)) ||
        (p.name !== undefined && (typeof p.name !== 'string' || p.name.length > 60))) throw failure();
    ids.add(p.id); numbers.add(p.number);
  }
  if ((state.active !== null && !ids.has(state.active)) ||
      (state.defaultRemoved === true && ids.has('default'))) throw failure();
  return state;
}

export function createCodexPool({ root, defaultHome, probe = nativeProbe, logout = nativeLogout, login = nativeLogin, now = Date.now, control = null, routes = null, identify = localEmail }) {
  if (typeof root !== 'string' || typeof defaultHome !== 'string' || !isAbsolute(root) || !isAbsolute(defaultHome)) throw failure();
  const metadata = join(root, 'profiles.json');
  const profilesRoot = join(root, 'profiles');
  const sessionsRoot = join(root, 'sessions');
  const home = id => id === 'default' ? defaultHome : join(profilesRoot, id);
  let state, loading, diskText = null, queue = Promise.resolve(), operations = Promise.resolve(), pending = null, busy = 0;
  const metrics = new Map(), bindings = new Map();
  const groups = createGroups(join(root, 'groups.json'), async () => (await load()).profiles.map(p => p.id));
  async function selectedGroup(id) {
    const saved = await groups.get();
    const group = saved.groups.find(g => g.id === (id ?? saved.selected)) ?? null;
    if (id && !group) throw failure();
    return group;
  }
  async function safeDirectory(path, allowMissing = false) {
    const info = await lstat(path).catch(error => { if (allowMissing && error.code === 'ENOENT') return null; throw failure(); });
    if (info && (!info.isDirectory() || info.isSymbolicLink())) throw failure();
  }
  async function load() {
    if (state) return state;
    if (!loading) loading = (async () => {
      await safeDirectory(root, true);
      try {
        const info = await lstat(metadata);
        if (!info.isFile() || info.isSymbolicLink() || info.size > 65536) throw failure();
        diskText = await readFile(metadata, 'utf8');
        state = validate(JSON.parse(diskText));
      } catch (error) {
        if (error.code !== 'ENOENT') throw failure();
        state = { active: 'default', next: 2, profiles: [{ id: 'default', number: 1 }] };
      }
      return state;
    })();
    return loading;
  }
  async function safeHome(id, allowMissing = false) {
    await safeDirectory(root, true);
    if (id !== 'default') {
      if (!UUID.test(id)) throw failure();
      await safeDirectory(profilesRoot, allowMissing);
    }
    await safeDirectory(home(id), allowMissing);
    return home(id);
  }
  async function save(next) {
    validate(next);
    await safeDirectory(root, true);
    await mkdir(root, { recursive: true });
    const info = await lstat(metadata).catch(error => { if (error.code === 'ENOENT') return null; throw failure(); });
    if (info && (!info.isFile() || info.isSymbolicLink() || info.size > 65536)) throw failure();
    if ((info ? await readFile(metadata, 'utf8') : null) !== diskText) throw failure();
    const text = JSON.stringify(next);
    const temp = join(root, `${randomUUID()}.tmp`);
    await writeFile(temp, text, { flag: 'wx', mode: 0o600 });
    await rename(temp, metadata);
    diskText = text;
    state = next;
  }
  function serialized(work) {
    const result = queue.then(async () => work(structuredClone(await load())));
    queue = result.catch(() => {});
    return result;
  }
  // Probes and account mutations exclude each other, but not fresh-cache launch checks.
  function exclusive(work, mutating = false) {
    if (mutating) busy++;
    const result = operations.then(work);
    operations = result.catch(() => {});
    return result.finally(() => { if (mutating) busy--; });
  }
  function selected(s, id) {
    const p = s.profiles.find(p => p.id === id);
    if (!p) throw failure();
    return p;
  }
  function ready(info) {
    const age = now() - info?.checkedAt;
    return info?.status === 'READY' && validUsed(info.fiveHour) && validUsed(info.weekly) &&
      info.fiveHour < 100 && info.weekly < 100 && Number.isFinite(age) && age >= 0 && age < FRESH;
  }
  const exhausted = info => info && (info.status === 'LIMITED' ||
    (validUsed(info.fiveHour) && info.fiveHour >= 100) || (validUsed(info.weekly) && info.weekly >= 100));
  function normalize(value) {
    const overLimit = [value?.fiveHour, value?.weekly].some(used => Number.isFinite(used) && used >= 100);
    const status = overLimit ? 'LIMITED' : ['READY', 'LIMITED', 'SIGNED_OUT', 'UNKNOWN', 'DEAD'].includes(value?.status) ? value.status : 'UNKNOWN';
    return {
      status, fiveHour: Number.isFinite(value?.fiveHour) && value.fiveHour >= 0 ? Math.min(value.fiveHour, 100) : null,
      weekly: Number.isFinite(value?.weekly) && value.weekly >= 0 ? Math.min(value.weekly, 100) : null,
      fiveHourReset: validReset(value?.fiveHourReset), weeklyReset: validReset(value?.weeklyReset),
      email: typeof value?.email === 'string' ? value.email.replace(/[\x00-\x1f\x7f]/g, '').slice(0, 254) : null,
      checkedAt: now(), errorCode: ['timeout', 'missing', 'invalid-response', 'unsupported'].includes(value?.errorCode) ? value.errorCode : status === 'UNKNOWN' || status === 'DEAD' ? 'PROBE_UNAVAILABLE' : null,
    };
  }
  async function identity(id, folder) {
    const email = await identify(folder);
    if (email) return email;
    const hash = state.profiles.find(p => p.id === id)?.routeHash;
    if (!hash) throw failure();
    return routes.emailFor(hash);
  }
  async function measure(id) {
    let route, email;
    try {
      const folder = await safeHome(id);
      if (routes?.active()) {
        email = await identity(id, folder);
        if (!validEmail(email)) throw failure();
        route = await routes.route(email);
      }
      const result = await probe(id, folder, { route, email });
      if (result.status === 'SIGNED_OUT') { bindings.delete(id); return normalize(result); }
      if (email && email.toLowerCase() !== result.email?.toLowerCase()) {
        bindings.delete(id);
        if (!result.email && route) return { ...normalize({...result,email}), proxied:true, proxyIssue:true, routeTag:route.tag };
        throw failure();
      }
      bindings.set(id, { email: result.email, revision: route?.revision, checked: !!email });
      return { ...normalize(result), ...(Array.isArray(result.models)?{models:[...new Set(result.models.filter(modelId))].slice(0,40)}:{}),
        ...(route ? { routeTag: route.tag, proxied: true, proxyIssue: result.status === 'UNKNOWN' } : {}) };
    } catch (error) {
      bindings.delete(id);
      const value = normalize({ status: 'UNKNOWN', email, errorCode: error?.code === 'CLI_MISSING' ? 'missing' : 'PROBE_UNAVAILABLE' });
      return routes?.active() ? { ...value, errorCode: 'ROUTE_UNCONFIRMED', proxyIssue: true, routeTag: route?.tag } : value;
    }
  }
  function snapshot() {
    const accounts = state.profiles.map((p, index) => ({
      ...normalize(null), checkedAt: null, ...metrics.get(p.id), ...p, routeHash: undefined,
      name: p.name ?? null, active: p.id === state.active, position: index + 1,
    }));
    const success = accounts.filter(p => p.status === 'READY' || p.status === 'LIMITED').map(p => p.checkedAt || 0);
    return { accounts, status: pending ? 'loading' : !accounts.length ? 'noAccounts' : accounts.some(p => p.checkedAt === null) ? 'empty' : 'ok',
      lastSuccess: success.length ? Math.max(...success) : null, freshForMs: FRESH, orderKnown: true };
  }
  async function get() {
    await load();
    const result = snapshot(), group = await selectedGroup();
    if (group) {
      const active = [group.active, ...group.accountIds].find(id => id && group.accountIds.includes(id) && ready(metrics.get(id)));
      result.accounts = result.accounts.map(p => ({ ...p, active: p.id === active }));
    }
    return result;
  }
  function refresh() {
    if (pending) return pending.then(() => get());
    pending = exclusive(async () => {
      const next = structuredClone(await load());
      const entries = [];
      for (let i = 0; i < next.profiles.length; i += 3) {
        entries.push(...await Promise.all(next.profiles.slice(i, i + 3).map(async p => [p.id, await measure(p.id)])));
      }
      await serialized(async current => {
        const measured = new Map(entries);
        let changed = false;
        if (routes) for (const profile of current.profiles) {
          const info = measured.get(profile.id);
          if (!['READY','LIMITED'].includes(info?.status) || !validEmail(info.email)) continue;
          const hash = identityHash(info.email);
          if (profile.routeHash !== hash) { profile.routeHash = hash; changed = true; }
        }
        if (!current.active || exhausted(measured.get(current.active))) {
          const successor = current.profiles.find(p => ready(measured.get(p.id)));
          if (successor) { current.active = successor.id; changed = true; }
        }
        if (changed) await save(current);
        for (const [id, info] of entries) metrics.set(id, info);
      });
    }).finally(() => { pending = null; });
    return pending.then(() => get());
  }
  async function sessionBinding(id) {
    await safeDirectory(root, true);
    await safeDirectory(sessionsRoot, true);
    const path = join(sessionsRoot, `${id}.json`);
    const info = await lstat(path).catch(error => { if (error.code === 'ENOENT') return null; throw failure(); });
    if (!info) return null;
    if (!info.isFile() || info.isSymbolicLink() || info.size > 16384) throw failure();
    const binding = JSON.parse(await readFile(path, 'utf8'));
    if (!binding || Object.keys(binding).length !== (binding.model===undefined?2:3) ||
        (binding.model!==undefined&&!modelId(binding.model)) ||
        (binding.accountId !== 'default' && (typeof binding.accountId !== 'string' || !UUID.test(binding.accountId))) ||
        typeof binding.home !== 'string' || binding.home.length > 4096 || !isAbsolute(binding.home)) throw failure();
    return binding;
  }
  const ownEnvironment = environment => environment?.pluginId === 'local.agent-limits' && ['codex-account', 'codex-relay'].includes(environment.kind);
  async function prepare(context, placing = false) {
    if (context?.provider !== 'codex' || context.chosen === false) return null;
    if (context.environment && !ownEnvironment(context.environment)) return { refuse: { reason: 'Пул Codex поддерживает только локальные терминалы CanvasTTY.' } };
    const sessionId = context.sessionId;
    if (sessionId !== undefined && (typeof sessionId !== 'string' || !UUID.test(sessionId))) return refusal();
    // Use only fresh cache: a slow native refresh must never consume the host's launch deadline.
    if (busy) return refusal();
    let timer, expired = false;
    const deadline = Date.now() + 2500;
    const checkDeadline = () => { if (expired || Date.now() >= deadline) throw failure(); };
    try {
      return await Promise.race([serialized(async current => {
        checkDeadline();
        const binding = sessionId ? await sessionBinding(sessionId) : null;
        if (!binding && sessionId && (ownEnvironment(context.environment) ? !placing : context.newSession !== true)) return refusal();
        if (!binding && (context.resume || context.restoring)) return context.chosen === true && sessionId ? refusal() : null;
        const groupId = context.options?.groupId;
        const group = binding ? null : await selectedGroup(groupId === 'auto' ? undefined : groupId || undefined);
        const requested = context.options?.accountId === 'auto' ? undefined : context.options?.accountId;
        if (!binding && requested && group && !group.accountIds.includes(requested)) return refusal();
        const candidate = requested || (group ? [group.active, ...group.accountIds].find(id => id && group.accountIds.includes(id) && ready(metrics.get(id))) : current.active);
        const id = binding?.accountId ?? candidate;
        if (!id || !current.profiles.some(p => p.id === id) || !ready(metrics.get(id))) return refusal();
        const savedRoute = bindings.get(id);
        if (routes && (routes.active() || savedRoute?.revision) &&
            (!savedRoute?.checked || !ownEnvironment(context.environment))) {
          return { refuse: { reason: 'Обновите лимиты и откройте терминал из карточки Codex для проверки прокси.' } };
        }
        const actualHome = await safeHome(id);
        checkDeadline();
        if (binding && binding.home !== actualHome) return refusal();
        if (sessionId && !binding) {
          await safeDirectory(root, true);
          await mkdir(root, { recursive: true });
          await safeDirectory(sessionsRoot, true);
          await mkdir(sessionsRoot, { recursive: true });
          checkDeadline();
          // Immutable per terminal: switching the queue must never rebind an existing card.
          await writeFile(join(sessionsRoot, `${sessionId}.json`), JSON.stringify({ accountId: id, home: actualHome, model:group?.codexModel }), { flag: 'wx', mode: 0o600 });
          const saved = await sessionBinding(sessionId);
          if (saved?.accountId !== id || saved.home !== actualHome) throw failure();
        }
        checkDeadline();
        if (!ready(metrics.get(id))) return refusal();
        return { env: { CODEX_HOME: actualHome } };
      }), new Promise(resolve => { timer = setTimeout(() => { expired = true; resolve(refusal()); }, 2500); })]);
    } catch { return refusal(); }
    finally { clearTimeout(timer); }
  }
  async function environment(method, params) {
    const stopped = { stopped: { reason: 'Исходная привязка аккаунта недоступна.' } };
    try {
      if (!['codex-account', 'codex-relay'].includes(params?.kind) || typeof params.sessionId !== 'string' || !UUID.test(params.sessionId)) throw failure();
      const managed = params.kind === 'codex-relay';
      if (managed && !control) throw failure();
      if (method === 'canvastty.environment.release') { if (managed) await control.release(params.sessionId); return null; }
      if (method === 'canvastty.environment.prepare') {
        if (params.provider !== 'codex' || !isAbsolute(params.cwd)) throw failure();
        const answer = await prepare({ provider: 'codex', chosen: true, sessionId: params.sessionId,
          environment: { pluginId: 'local.agent-limits', kind: params.kind }, options: params.options ?? {} }, true);
        if (!answer?.env?.CODEX_HOME) throw failure();
        const binding = await sessionBinding(params.sessionId);
        return { ref: { sessionId: params.sessionId, accountId: binding.accountId }, label: 'Codex · ' + binding.accountId };
      }
      const binding = await sessionBinding(params.sessionId);
      if (!binding || params.ref?.sessionId !== params.sessionId || params.ref.accountId !== binding.accountId) throw failure();
      const answer = await prepare({ provider: 'codex', chosen: true, sessionId: params.sessionId,
        environment: { pluginId: 'local.agent-limits', kind: params.kind } });
      if (!answer?.env?.CODEX_HOME) throw failure();
      if (method === 'canvastty.environment.resume') {
        if (managed && control.status(params.sessionId)?.phase !== 'running') return { stopped: { reason: 'Эстафета требует проверки состояния и нового явного запуска.' } };
        return { ok: true };
      }
      if (method === 'canvastty.environment.wrap') {
        if (params.provider !== 'codex' || params.env?.CODEX_HOME !== binding.home || typeof params.command !== 'string' || !isAbsolute(params.command) ||
            !Array.isArray(params.args) || !params.args.every(arg => typeof arg === 'string' && !arg.includes('\0'))) throw failure();
        if(binding.model){
          const args=[...params.args];
          const flags=args.filter(a=>a==='--model'||a==='-m'||a.startsWith('--model=')||/^-m.+/.test(a));
          if(flags.length>1)throw failure();
          if(flags.length){
            const flag=flags[0],at=args.indexOf(flag);
            const existing=flag==='--model'||flag==='-m'?args[at+1]:flag.replace(/^(--model=|-m)/,'');
            if(existing!==binding.model)throw failure();
          }else args.unshift('--model',binding.model);
          params={...params,args};
        }
        const saved = bindings.get(binding.accountId);
        if (routes && (routes.active() || saved?.revision)) {
          if (!saved?.checked) throw failure();
          const email = await identity(binding.accountId, binding.home);
          if (email?.toLowerCase() !== saved.email.toLowerCase()) throw failure();
          const route = await routes.route(saved.email);
          if (route?.revision !== saved.revision) throw failure();
          if (route) params = { ...params, command: route.command, args: [...route.args, params.command, ...params.args] };
        }
        return managed ? await control.wrap(params) : { command: params.command, args: params.args, env: {} };
      }
      if (method === 'canvastty.environment.release') return null;
      if (method === 'canvastty.environment.describe') return { label: 'Codex · ' + binding.accountId };
      throw failure();
    } catch { return method === 'canvastty.environment.resume' ? stopped : refusal(); }
  }
  async function dispatch(method, params = {}) {
    if (method.startsWith('canvastty.environment.')) return environment(method, params);
    if (method === 'canvastty.launch.options') {
      const saved = await groups.get(), current = await load();
      return { groupId: saved.groups.map(g => ({ value: g.id, label: g.name })),
        accountId: current.profiles.map(p => ({ value: p.id, label: p.name || `Codex ${p.number}` })) };
    }
    if (method.startsWith('group.')) return groups.dispatch(method, params);
    if (method === 'usage.get') return get();
    if (method === 'usage.refresh') { await load(); void refresh().catch(() => {}); return { ...await get(), status: 'loading' }; }
    if (method === 'canvastty.launch.prepare' || method === 'terminal.prepare' || method === 'launch.prepare') return prepare(params);
    return exclusive(() => serialized(async next => {
      if (method === 'profile.add') {
        if (next.profiles.length >= 24 || next.next === Number.MAX_SAFE_INTEGER) throw failure();
        const id = randomUUID();
        await safeDirectory(root, true);
        await mkdir(root, { recursive: true });
        await safeDirectory(profilesRoot, true);
        await mkdir(profilesRoot, { recursive: true });
        await mkdir(home(id));
        await writeFile(join(home(id), 'config.toml'), 'cli_auth_credentials_store = "keyring"\n', { flag: 'wx', mode: 0o600 });
        next.profiles.push({ id, number: next.next++ });
        if (next.active === null) next.active = id;
        await save(next);
        return { id };
      }
      const p = selected(next, params?.accountId);
      switch (method) {
        case 'profile.route': {
          const email = params.email?.trim();
          if (!validEmail(email) || !routes?.active() || !await routes.route(email)) throw failure();
          const existing = await identify(await safeHome(p.id));
          if (existing && existing.toLowerCase() !== email.toLowerCase()) throw failure();
          p.routeHash = identityHash(email);
          metrics.delete(p.id); bindings.delete(p.id);
          break;
        }
        case 'profile.login':
          metrics.delete(p.id); bindings.delete(p.id);
          if (p.routeHash) { delete p.routeHash; await save(next); }
          await login(p.id, await safeHome(p.id));
          return { ok: true };
        case 'profile.rename': {
          if (params.name !== null && typeof params.name !== 'string') throw failure();
          const name = params.name?.trim().replace(/[\x00-\x1f\x7f]/g, '').slice(0, 60);
          if (name) p.name = name; else delete p.name;
          break;
        }
        case 'profile.select':
          if (!ready(metrics.get(p.id))) throw failure();
          {
            const group = await selectedGroup();
            if (group) {
              if (!group.accountIds.includes(p.id)) throw failure();
              await groups.dispatch('group.update', { groupId: group.id, active: p.id });
              return { ok: true };
            }
          }
          next.active = p.id;
          next.profiles = [p, ...next.profiles.filter(item => item.id !== p.id)];
          break;
        case 'priority.set': {
          const target = params.targetId == null ? null : selected(next, params.targetId);
          if (target === p) return { ok: true, position: next.profiles.indexOf(p) + 1 };
          next.profiles = next.profiles.filter(item => item !== p);
          next.profiles.splice(target ? next.profiles.indexOf(target) : 0, 0, p);
          break;
        }
        case 'profile.remove': {
          if (params.confirmed !== true) throw failure();
          await groups.removeProfile(p.id, async () => {
            metrics.delete(p.id);
            const folder = await safeHome(p.id);
            const route = routes?.active() ? await routes.route(await identity(p.id, folder)) : null;
            await logout(p.id, folder, route);
            const signedOut = await probe(p.id, folder, {route});
            bindings.delete(p.id);
            if (signedOut.status !== 'SIGNED_OUT') throw failure();
            next.profiles = next.profiles.filter(item => item.id !== p.id);
            if (p.id === 'default') next.defaultRemoved = true;
            if (next.active === p.id) next.active = next.profiles.find(item => ready(metrics.get(item.id)))?.id ?? null;
            await save(next);
          }, params);
          return { ok: true };
        }
        default: throw failure();
      }
      await save(next);
      return { ok: true };
    }), true);
  }
  async function backgroundProfile(stage,groupId,protectedMode){
    const id=stage.id;
    const prepared=await prepare({provider:'codex',chosen:true,environment:{pluginId:'local.agent-limits',kind:'codex-account'},
      options:{accountId:id,groupId}});
    const home=prepared?.env?.CODEX_HOME;
    const saved=bindings.get(id);
    if(!home||!saved?.email)throw Error('PROFILE');
    let route;
    if(routes.active()||saved.revision){
      if(!saved.checked||(await identity(id,home))?.toLowerCase()!==saved.email.toLowerCase())throw Error('PROFILE');
      route=await routes.route(saved.email).catch(()=>{throw Error('PROXY')});
    }
    if((protectedMode&&!route)||route?.revision!==saved.revision||(route?.tag??null)!==stage.tag||
      (route&&!route.bridge))throw Error('PROXY');
    const exe=stage.provider==='claude'?await claudePath():await codexExecutable();
    const models=stage.provider==='codex'?metrics.get(id)?.models??[]:['sonnet','opus','haiku'];
    if(stage.model&&!modelId(stage.model))throw Error('MODEL');
    if(stage.auto&&stage.model&&!models.includes(stage.model))throw Error('MODEL');
    return {home,models,python:await routes.runtime(),cmd:command(exe,stage.provider,stage.write,stage.model),route:route?.bridge,
      pin:JSON.stringify([id,identityHash(saved.email),home,route?.revision,exe])};
  }
  return { get, refresh, dispatch, prepare, background:backgroundProfile };
}

function ownEnv(home) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/^(ELECTRON_RUN_AS_NODE|OPENAI_API_KEY|CODEX_API_KEY|CODEX_HOME|CODEX_AUTH_TOKEN)$/i.test(key)) delete env[key];
  return { ...env, CODEX_HOME: home };
}
export async function codexExecutable() {
  const candidates = [];
  const bin = join(process.env.LOCALAPPDATA||join(homedir(),'AppData','Local'), 'OpenAI', 'Codex', 'bin');
  if (bin) {
    for (const entry of await readdir(bin, { withFileTypes: true }).catch(() => [])) {
      if (entry.isDirectory()) candidates.push(join(bin, entry.name, 'codex.exe'));
    }
    candidates.push(join(bin, 'codex.exe'));
  }
  if (process.env.APPDATA) {
    const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
    const rust = arch === 'arm64' ? 'aarch64' : 'x86_64';
    const npm = join(process.env.APPDATA, 'npm', 'node_modules', '@openai', 'codex');
    candidates.push(join(npm, 'node_modules', '@openai', `codex-win32-${arch}`, 'vendor', `${rust}-pc-windows-msvc`, 'bin', 'codex.exe'));
    candidates.push(join(npm, 'vendor', `${rust}-pc-windows-msvc`, 'bin', 'codex.exe'));
  }
  const found = await Promise.all(candidates.map(async file => {
    const info = await stat(file).catch(() => null);
    return info?.isFile() ? { file, date: info.mtimeMs } : null;
  }));
  const result = found.filter(Boolean).sort((a, b) => b.date - a.date)[0];
  if (!result) throw Object.assign(failure(), { code: 'CLI_MISSING' });
  return result.file;
}
function decodeLimits(result) {
  const snapshot = result?.rateLimitsByLimitId?.codex ?? result?.rateLimits;
  function window(minutes) {
    const row = [snapshot?.primary, snapshot?.secondary].find(w => w?.windowDurationMins === minutes);
    return [Number.isFinite(row?.usedPercent) && row.usedPercent >= 0 ? Math.min(row.usedPercent, 100) : null, validReset(row?.resetsAt * 1000)];
  }
  const [fiveHour, fiveHourReset] = window(300);
  const [weekly, weeklyReset] = window(10080);
  return { fiveHour, fiveHourReset, weekly, weeklyReset };
}
async function nativeProbe(id, home, { route, email: expected } = {}) {
  const exe = await codexExecutable();
  return new Promise(resolve => {
    const env = ownEnv(home);
    const args = [...(route ? [...route.args, exe] : []), 'app-server', '--listen', 'stdio://'];
    const child = spawn(route?.command ?? exe, args, { env, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    let settled = false, buffer = '', total = 0, email = null, stage = 1, measured, catalogTimer;
    const timer = setTimeout(() => finish({ status: 'UNKNOWN', errorCode: 'timeout' }), 10000);
    function finish(result) {
      if (settled) return;
      settled = true; clearTimeout(catalogTimer);
      clearTimeout(timer);
      child.stdin.destroy(); child.stdout.destroy();
      if (!route && child.exitCode === null) child.kill();
      resolve({ ...(measured??result), ...(result.models?{models:result.models}:{}), email });
    }
    const failed = () => finish({ status: 'UNKNOWN' });
    const send = message => { if (!settled) child.stdin.write(`${JSON.stringify(message)}\n`); };
    child.on('error', failed).on('exit', failed);
    child.stdin.on('error', failed);
    child.stdout.on('error', failed);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      total += Buffer.byteLength(chunk);
      if (total > 524288) return failed();
      buffer += chunk;
      let end;
      while (!settled && (end = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, end); buffer = buffer.slice(end + 1);
        let response;
        try { response = JSON.parse(line); } catch { return finish({ status: 'UNKNOWN', errorCode: 'invalid-response' }); }
        if (response?.id !== stage) continue;
        if (response.error || !response.result) return failed();
        if (stage === 1) {
          stage = 2;
          send({ method: 'initialized' });
          send({ id: 2, method: 'account/read', params: { refreshToken: false } });
        } else if (stage === 2) {
          if (response.result.account === null) return finish({ status: 'SIGNED_OUT' });
          if (response.result.account?.type !== 'chatgpt') return failed();
          email = response.result.account.email;
          if (expected && expected.toLowerCase() !== email?.toLowerCase()) return failed();
          stage = 3;
          send({ id: 3, method: 'account/rateLimits/read' });
        } else if(stage===3) {
          const limits = decodeLimits(response.result);
          measured={ ...limits, status: limits.fiveHour === 100 || limits.weekly === 100 ? 'LIMITED' :
            limits.fiveHour === null || limits.weekly === null ? 'UNKNOWN' : 'READY' };
          if(measured.status!=='READY')return finish(measured);
          stage=4;
          catalogTimer=setTimeout(()=>finish(measured),1500);
          send({id:4,method:'model/list',params:{limit:40,includeHidden:false}});
        } else {
          const entries=response.result.data;
          finish({models:Array.isArray(entries)?entries.filter(x=>x&&!x.hidden).map(x=>x.model??x.id).filter(modelId):[]});
        }
      }
    });
    send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'canvastty_codex_limits', version: '1.0.0' } } });
  });
}
async function nativeLogin(id, home) {
  const exe = await codexExecutable();
  const command = `& '${exe.replaceAll("'", "''")}' login; if ($LASTEXITCODE -ne 0) { Read-Host 'Press Enter to close' }`;
  const encoded = Buffer.from(command, 'utf16le').toString('base64');
  await new Promise((resolve, reject) => {
    const child = spawn(join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      ['-NoProfile', '-EncodedCommand', encoded], { env: ownEnv(home), detached: true, windowsHide: false, stdio: 'ignore' });
    child.once('error', () => reject(failure()));
    child.once('spawn', () => { child.unref(); resolve(); });
  });
}
async function nativeLogout(id, home, route) {
  const exe = await codexExecutable();
  await new Promise((resolve, reject) => {
    const child = spawn(route?.command ?? exe, [...(route ? [...route.args, exe] : []), 'logout'], { env: ownEnv(home), windowsHide: true, stdio: 'ignore' });
    const timer = setTimeout(() => { child.kill(); reject(failure()); }, 10000);
    child.once('error', () => { clearTimeout(timer); reject(failure()); });
    child.once('close', code => { clearTimeout(timer); code === 0 ? resolve() : reject(failure()); });
  });
}

function serve() {
  let backgroundTasks, persistent, cli;
  const input = createInterface({ input: process.stdin });
  let pool = null, relay = null, interval = null, relayTimer = null, closed = false, startingRelay = false, relayError = null, hermesLaunch = null;
  const control = createProcessControl(process.env.AGENT_LIMITS_JOB_EXECUTABLE ? { executable: process.env.AGENT_LIMITS_JOB_EXECUTABLE } : {});
  const requests = new Map();
  const send = message => { if (!closed) process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`); };
  const host = (method, params) => new Promise((resolve, reject) => {
    if (closed) return reject(failure());
    const id = `relay-${randomUUID()}`;
    const timer = setTimeout(() => { requests.delete(id); reject(failure()); }, 30000);
    requests.set(id, { resolve, reject, timer }); send({ id, method, params });
  });
  const close = () => {
    if (closed) return;
    closed = true; clearInterval(interval); clearInterval(relayTimer);
    backgroundTasks?.shutdown(); void persistent?.shutdown().catch(()=>{});
    for (const pending of requests.values()) { clearTimeout(pending.timer); pending.reject(failure()); }
    requests.clear(); void control.close().catch(() => {}); input.close(); process.stdin.pause();
  };
  input.on('line', async line => {
    if (line.length > 1048576) return;
    let request;
    try { request = JSON.parse(line); } catch { return; }
    if (request?.jsonrpc !== '2.0') return;
    if (request.method === undefined && typeof request.id === 'string') {
      const pending = requests.get(request.id); if (!pending) return;
      requests.delete(request.id); clearTimeout(pending.timer);
      if(request.error){
        const detail=String(request.error.message||'').replace(/[\x00-\x1f]/g,' ').replace(/(?:Bearer\s+|sk-)[\w.-]+/ig,'…').slice(0,320);
        pending.reject(Object.assign(failure(),{hostProblem:detail}));
      }else pending.resolve(request.result);
      return;
    }
    if (line.length > (['background.start','fleet.new','fleet.send'].includes(request.method)?131072:16384)) return;
    if (request.method === 'canvastty.initialize' && request.id === undefined) {
      if (pool || closed || request.params?.apiVersion !== 2 || request.params.serviceId !== 'codex-usage' ||
          typeof request.params.dataDir !== 'string' || !isAbsolute(request.params.dataDir)) return;
      try {
        // The installed SDK selects ONE launch contributor per plugin; retain Codex's live pool owner.
        const data=request.params.dataDir,local=process.env.LOCALAPPDATA||join(homedir(),'AppData','Local');
        const groups=createGroups(join(data,'hermes-groups.json'),async()=>{throw failure();});
        hermesLaunch=createHermesLaunch({root:join(data,'hermes-launches'),authority:join(process.env.HERMES_HOME||join(local,'hermes'),'auth.json'),
          groups,tasks:createTasks({file:join(data,'hermes-tasks.json'),groups}),host,executable:join(local,'hermes','bin','hermes.exe')});
        const install = join(local, 'hermes');
        const routes = createProxyService({ dataDir: data, install, home: process.env.HERMES_HOME || install, known: () => false });
        pool = createCodexPool({ routes, root: join(request.params.dataDir, 'codex-pool'), defaultHome: process.env.CODEX_HOME || join(homedir(), '.codex'), control });
        relay = createStockRelay({ root: join(request.params.dataDir, 'codex-relay'), host, control,
          inventory: async () => {
            let snapshot = await pool.get();
            if (snapshot.accounts.some(a => !Number.isFinite(a.checkedAt) || Date.now() - a.checkedAt >= FRESH / 2)) snapshot = await pool.refresh();
            return { ...snapshot, freshForMs: snapshot.accounts.length ? Math.max(0, Math.min(...snapshot.accounts.map(a => FRESH - (Date.now() - a.checkedAt)))) : 0 };
          }, groups: () => pool.dispatch('group.get'),
        });
        backgroundTasks=background({data,pool,relay});
        cli=orchestrator({data,host,routes,authority:join(process.env.HERMES_HOME||install,'auth.json'),executable:codexExecutable});
        persistent=fleet({data,install,routes,launcher:cli,home:process.env.HERMES_HOME||install,executable:codexExecutable,
          desktopEmail:()=>localEmail(join(homedir(),'.codex')),
          blocked:async cwd=>backgroundTasks.busy()||startingRelay||(await relay.get()).some(t=>t.cwd.toLowerCase()===cwd.toLowerCase()&&!['completed','disabled'].includes(t.phase))});
      } catch { return; }
      void pool.refresh().catch(() => {});
      interval = setInterval(() => { void pool.refresh().catch(() => {}); }, FRESH);
      interval.unref();
      let checking = false;
      relayTimer = setInterval(() => {
        if (checking || closed) return;
        checking = true; void relay.tick().catch(() => { relayError = 'RELAY_UNAVAILABLE'; }).finally(() => { checking = false; });
      }, 5000);
      relayTimer.unref();
      return;
    }
    if (request.method === 'canvastty.shutdown' && request.id === undefined) return close();
    if (!Number.isSafeInteger(request.id)) return;
    try {
      if (!pool || closed) throw failure();
      if(request.method.startsWith('canvastty.environment.')&&request.params?.kind==='codex-orchestrator'){
        send({id:request.id,result:await cli.handle(request.method,request.params)});return;
      }
      if(request.method==='canvastty.launch.prepare'&&request.params?.environment?.kind==='codex-orchestrator'){
        const p=request.params;
        const allowed=p.provider==='codex'&&p.environment.pluginId==='local.agent-limits'&&!p.parentSessionId;
        send({id:request.id,result:allowed?null:refusal()});return;
      }
      if(typeof request.method==='string'&&request.method.startsWith('fleet.')){
        try{send({id:request.id,result:await persistent.dispatch(request.method,request.params)})}
        catch(e){
          const problem=e.public||'Проверьте папку, группу и доступ к сервису.';
          send({id:request.id,result:{problem}});
        }
        return;
      }
      if(typeof request.method==='string'&&request.method.startsWith('background.')){
        if((startingRelay||persistent?.busy())&&['background.start','background.resume'].includes(request.method))throw failure();
        send({id:request.id,result:await backgroundTasks.dispatch(request.method,request.params)});
        return;
      }
      if(request.method==='canvastty.launch.prepare'&&request.params?.provider==='hermes'){
        const context=request.params,options={...context.options};delete options.accountId;
        if(typeof options.taskId==='string'&&options.taskId.startsWith('coord-')&&context.role!=='agent'){send({id:request.id,result:{refuse:{reason:'Plugin coordinator tickets require an ordinary Hermes card.'}}});return;}
        try{send({id:request.id,result:await hermesLaunch.contribute({...context,options})});}
        catch{send({id:request.id,result:{refuse:{reason:'Hermes task/battery launch is not owner-approved.'}}});}return;
      }
      if(request.method==='canvastty.launch.options'&&request.params?.provider==='hermes'){
        send({id:request.id,result:{groupId:[]}});return;
      }
      if(request.method==='canvastty.launch.prepare'&&request.params?.parentSessionId){
        send({id:request.id,result:{refuse:{reason:'Codex launch options remain owner-only.'}}});return;
      }
      if (request.method === 'terminal.launch') { send({ id: request.id, result: await launchTerminal(pool, host, request.params) }); return; }
      if (request.method === 'relay.start') {
        if (startingRelay||backgroundTasks?.busy()||persistent?.busy()) throw failure();
        startingRelay = true; relayError = null;
        void relay.start(request.params).catch(() => { relayError = 'START_NOT_CONFIRMED'; }).finally(() => { startingRelay = false; });
        send({ id: request.id, result: { accepted: true } }); return;
      }
      if (request.method === 'relay.get') { send({ id: request.id, result: { tasks: await relay.get(), pending: startingRelay, error: relayError } }); return; }
      if (request.method === 'relay.disable') { send({ id: request.id, result: await relay.disable(request.params?.taskId) }); return; }
      if (request.method === 'relay.check') { await relay.tick(); send({ id: request.id, result: { ok: true } }); return; }
      send({ id: request.id, result: await pool.dispatch(request.method, request.params) });
    } catch { send({ id: request.id, error: { code: -32000, message: 'Codex profile operation failed' } }); }
  }).on('close', close);
  process.once('SIGTERM', close);
}

if (process.argv[1] && pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url) serve();


