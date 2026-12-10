import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { createStockRelay } from '../service/stock-relay.mjs';

import { readFile } from 'node:fs/promises';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { runInNewContext } from 'node:vm';
import { isAbsolute } from 'node:path';
import { createCodexPool } from '../service/codex.mjs';
import { createProcessControl } from '../service/process-control.mjs';

const artifacts = fileURLToPath(new URL('../../.artifacts/github-review-services/', import.meta.url));
async function fixture(t, cards = []) {
  await mkdir(artifacts, { recursive: true });
  const root = await mkdtemp(join(artifacts, 'fixture-'));
  const accounts = [{ id: 'default', number: 1, status: 'READY', fiveHour: 10, weekly: 10 },
    { id: randomUUID(), number: 2, status: 'READY', fiveHour: 10, weekly: 10 }];
  const group = { id: randomUUID(), accountIds: accounts.map(a => a.id) };
  const calls = [], phases = new Map();
  const control = {
    status: id => phases.has(id) ? { phase: phases.get(id) } : null,
    waitStarted: async () => ({ started: true }),
    stop: async id => { calls.push(['stop', id]); phases.set(id, 'stopped'); return { stopped: true }; },
  };
  const relay = createStockRelay({ root: join(root, 'state'), control,
    inventory: async () => ({ accounts, freshForMs: 120000 }), groups: async () => ({ groups: [group] }),
    verify: async () => ({ path: join(root, 'checkpoint.json'), sha256: 'a'.repeat(64) }),
    host: async (method, params) => {
      calls.push([method, params]);
      if (method === 'sessions.list') return { sessions: structuredClone(cards) };
      if (method === 'sessions.send') return { sent: true };
      if (method === 'sessions.create') {
        const id = randomUUID(); phases.set(id, 'running');
        cards.push({ id, cwd: params.cwd, owned: true, provider: 'codex', exitCode: null,
          environment: { pluginId: 'local.agent-limits', kind: 'codex-relay' } });
        return { sessionId: id };
      }
      throw new Error('Unexpected host operation');
    } });
  return { root, accounts, cards, calls, relay, start: () => relay.start({ cwd: root, title: 'Review', task: 'Synthetic task', requirements: 'No external effects', groupId: group.id }) };
}

test('P1: foreign active sessions block initial launch and handoff without being stopped', async t => {
  for (const provider of ['codex', 'hermes', 'terminal']) {
    const f = await fixture(t);
    f.cards.push({ id: randomUUID(), cwd: f.root, owned: false, provider, exitCode: null });
    await assert.rejects(f.start());
    assert.equal(f.calls.filter(([m]) => m === 'sessions.create' || m === 'stop').length, 0);
  }
  const f = await fixture(t);
  f.cards.push({ id: randomUUID(), cwd: f.root, owned: false, provider: 'codex', exitCode: 0 });
  assert.equal((await f.start()).phase, 'running', 'Exited foreign card must not block launch');
  const foreign = { id: randomUUID(), cwd: f.root, owned: false, provider: 'hermes', exitCode: null };
  f.cards.unshift(foreign);
  f.accounts[0].fiveHour = 95;
  await f.relay.tick();
  assert.equal((await f.relay.get())[0].phase, 'checkpoint');
  await f.relay.tick();
  assert.equal((await f.relay.get())[0].phase, 'blocked', 'Foreign worker blocks successor');
  assert.equal(f.calls.filter(([m]) => m === 'sessions.create').length, 1);
  assert.deepEqual(f.calls.filter(([m]) => m === 'stop').map(([, id]) => id), [f.cards[2].id]);
  assert.equal(foreign.exitCode, null);
});

test('P2: both quota windows transfer at 95 and block unknown limits', async t => {
  for (const window of ['fiveHour', 'weekly']) {
    const f = await fixture(t); await f.start();
    f.accounts[0][window] = 94.999;
    await f.relay.tick(); assert.equal((await f.relay.get())[0].phase, 'running');
    f.accounts[0][window] = 95;
    await f.relay.tick(); assert.equal((await f.relay.get())[0].phase, 'checkpoint', window);
    assert.equal(f.calls.filter(([m]) => m === 'sessions.send').length, 2);
    await f.relay.tick(); assert.equal((await f.relay.get())[0].phase, 'running');
    assert.equal(f.calls.filter(([m]) => m === 'sessions.create').length, 2);
  }
  for (const window of ['fiveHour', 'weekly']) for (const value of [null, undefined, NaN, Infinity, '95']) {
    const f = await fixture(t); await f.start(); f.accounts[0][window] = value;
    await f.relay.tick(); const [task] = await f.relay.get();
    assert.equal(task.phase, 'blocked'); assert.equal(task.code, 'LIMITS_UNKNOWN');
    assert.equal(f.calls.filter(([m]) => m === 'sessions.send').length, 1);
    assert.equal(f.calls.filter(([m]) => m === 'stop').length, 0);
  }
});

// Real module body, synthetic OS process/timer boundary: never launches an agent or desktop.
async function syntheticControl({ throwSpawn = false } = {}) {
  const source = (await readFile(new URL('../service/process-control.mjs', import.meta.url), 'utf8'))
    .replace(/^import .*;\r?\n/gm, '').replaceAll('import.meta.url', JSON.stringify(new URL('../service/process-control.mjs', import.meta.url).href))
    .replace('export function createProcessControl', 'function createProcessControl');
  const timers = new Map(), events = [];
  const child = new EventEmitter();
  child.pid = 12345;
  child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
  child.stdin.end = () => { events.push('end'); };
  child.kill = () => { events.push('kill'); return true; };
  const factory = runInNewContext(source + '\ncreateProcessControl', {
    spawn: (_command, _args, options) => {
      assert.equal(options.windowsHide, true);
      if (throwSpawn) throw new Error('Synthetic spawn failure');
      return child;
    }, randomUUID, isAbsolute, fileURLToPath, URL,
    setTimeout: (callback, delay) => { const id = {}; timers.set(id, { callback, delay }); return id; },
    clearTimeout: id => timers.delete(id),
  });
  return { control: factory({ executable: join(artifacts, 'synthetic-controller.exe') }), child, timers, events,
    expire: () => { const [id, timer] = [...timers].sort((a, b) => a[1].delay - b[1].delay)[0] ?? [];
      assert.ok(timer, 'Expected a bounded cleanup timer'); timers.delete(id); timer.callback(); return timer.delay; } };
}

test('P3: launch failures clean up boundedly and environment.release retains unconfirmed state for retry', async () => {
  const s = await syntheticControl();
  const wrapping = s.control.wrap({ sessionId: 'failed', command: process.execPath });
  s.child.stdout.write('invalid JSON\n');
  await assert.rejects(wrapping, /Invalid controller response/);
  assert.deepEqual(s.events, ['end'], 'Failure must automatically initiate cleanup');
  assert.equal(s.control.status('failed').phase, 'failed');
  await assert.rejects(s.control.stop('failed'));
  await assert.rejects(s.control.wrap({ sessionId: 'failed', command: process.execPath }));
  const releasing = s.control.release('failed');
  const rejected = assert.rejects(releasing, /cleanup|stop|deadline/i);
  const first = s.expire(); assert.deepEqual(s.events, ['end', 'kill']);
  const second = s.expire(); assert.ok(first + second <= 4500, 'Release must finish within host release budget');
  await rejected;
  assert.equal(s.control.status('failed').phase, 'failed', 'Unconfirmed exit must retain failed state');
  s.child.emit('close', null, 'SIGTERM');
  await s.control.release('failed'); assert.equal(s.control.status('failed'), null);
  assert.equal(s.timers.size, 0);

  const sync = await syntheticControl({ throwSpawn: true });
  await assert.rejects(sync.control.wrap({ sessionId: 'sync', command: process.execPath }), /Synthetic spawn failure/);
  assert.equal(sync.control.status('sync').phase, 'failed');
  await sync.control.release('sync'); assert.equal(sync.control.status('sync'), null);

  // Actual codex caller with isolated synthetic account metadata and a missing executable.
  const f = await fixture(); const home = join(f.root, 'home'); await mkdir(home);
  const control = createProcessControl({ executable: join(f.root, 'missing-controller.exe') });
  const pool = createCodexPool({ root: join(f.root, 'pool'), defaultHome: home, control,
    probe: async () => ({ status: 'READY', fiveHour: 10, weekly: 10 }) });
  await pool.refresh();
  const sessionId = randomUUID(), kind = 'codex-relay';
  const prepared = await pool.dispatch('canvastty.environment.prepare', { sessionId, provider: 'codex', kind, cwd: f.root, options: { accountId: 'default' } });
  assert.equal(prepared.ref.accountId, 'default');
  const binding = await pool.prepare({ provider: 'codex', chosen: true, sessionId, environment: { pluginId: 'local.agent-limits', kind } });
  const wrapped = await pool.dispatch('canvastty.environment.wrap', { sessionId, kind, ref: prepared.ref,
    provider: 'codex', command: process.execPath, args: [], env: binding.env, cwd: f.root });
  assert.ok(wrapped.refuse);
  assert.equal(control.status(sessionId).phase, 'failed');
  assert.ok((await pool.dispatch('canvastty.environment.resume', { sessionId, kind, ref: prepared.ref })).stopped);
  assert.equal(await pool.dispatch('canvastty.environment.release', { sessionId, kind, ref: prepared.ref }), null);
  assert.equal(control.status(sessionId), null);
  assert.equal((await pool.prepare({ provider: 'codex', chosen: true, sessionId,
    environment: { pluginId: 'local.agent-limits', kind } })).env.CODEX_HOME, home);
  await control.close();
});
