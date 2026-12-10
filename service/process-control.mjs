import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';

// Ordinary-error control plane, not a sandbox against hostile same-user processes.
export function createProcessControl({ executable = fileURLToPath(new URL('../native/job-control.exe', import.meta.url)) } = {}) {
  const sessions = new Map();
  function owned(id) { const state = sessions.get(id); if (!state) throw new Error('Unknown controlled session'); return state; }
  function notify(s) { for (const check of [...s.waiters]) check(); }
  function fail(s, reason) {
    s.phase = 'failed'; s.error ??= new Error(reason); notify(s);
    void cleanup(s).catch(() => {});
  }
  function cleanup(s) {
    if (s.cleaning) return s.cleaning;
    s.closed = true; notify(s);
    if (!s.child || s.dead) return Promise.resolve();
    s.cleaning = new Promise((resolve, reject) => {
      let timer;
      const finish = error => {
        clearTimeout(timer); s.child.removeListener('close', closed);
        if (error) reject(error); else resolve();
      };
      const closed = () => { s.dead = true; finish(); };
      s.child.once('close', closed);
      // EOF disposes the Job; escalation must still confirm controller exit before release.
      timer = setTimeout(() => {
        timer = setTimeout(() => finish(new Error('Controller cleanup deadline exceeded')), 2000);
        try { s.child.kill(); } catch { finish(new Error('Controller cleanup failed')); }
      }, 2000);
      try { s.child.stdin.end(); } catch { /* The bounded kill/close path remains active. */ }
    }).catch(error => { s.cleaning = null; throw error; });
    return s.cleaning;
  }
  function wait(s, check, milliseconds) {
    return new Promise((resolve, reject) => {
      const finish = () => {
        try { const result = check(); if (result === undefined) return; cleanup(); resolve(result); }
        catch (error) { cleanup(); reject(error); }
      };
      const cleanup = () => { clearTimeout(timer); s.waiters.delete(finish); };
      const timer = setTimeout(() => { fail(s, 'Controller deadline exceeded'); }, milliseconds);
      s.waiters.add(finish); finish();
    });
  }
  function healthy(s) { if (s.error) throw s.error; if (s.closed) throw new Error('Controller closed'); }
  function message(s, m) {
    if (!m || typeof m !== 'object') throw new Error('Invalid controller message');
    if (m.type === 'ready') {
      if (s.ready || s.phase !== 'starting' || m.controllerPid !== s.child.pid || !/^canvastty-job-[a-f0-9]{32}$/.test(m.pipe)) throw new Error('Invalid controller readiness');
      s.ready = m;
    } else if (m.type === 'started') {
      if (!s.ready || s.phase !== 'starting' || m.bound !== true || m.resumed !== true || !Number.isInteger(m.wrapperPid) || m.wrapperPid <= 0 || !Number.isInteger(m.workerPid) || m.workerPid <= 0) throw new Error('Invalid worker readiness');
      s.phase = 'running'; s.started = true;
    } else if (m.type === 'stopped') {
      if (!s.pendingStop || m.reqId !== s.pendingStop || m.terminated !== true || m.activeProcesses !== 0 || m.bound !== true || m.resumed !== true || !s.started) throw new Error('Unmatched or unconfirmed stop');
      s.pendingStop = null; s.phase = 'stopped';
    } else if (m.type === 'exited') {
      if (!s.started) throw new Error('Exit before readiness');
      if (s.phase !== 'stopped' && s.phase !== 'failed') s.phase = 'exited';
    } else if (m.type === 'error') throw new Error('Controller reported failure');
    else if (m.type !== 'rejected') throw new Error('Unknown controller message');
    notify(s);
  }
  async function release(sessionId) {
    const s = owned(sessionId);
    if (!s.releasing) s.releasing = (async () => {
      await cleanup(s);
      if (s.child && !s.dead) throw new Error('Controller stop is unconfirmed');
      sessions.delete(sessionId);
    })().catch(error => { s.releasing = null; throw error; });
    return s.releasing;
  }
  return {
    async wrap({ sessionId, command, args = [] }) {
      if (typeof sessionId !== 'string' || !sessionId || sessions.has(sessionId)) throw new Error('Invalid or already controlled session');
      if (typeof command !== 'string' || !isAbsolute(command) || !Array.isArray(args) || args.some(x => typeof x !== 'string' || x.includes('\0')) || command.includes('\0')) throw new Error('Invalid worker command');
      const s = { phase: 'starting', waiters: new Set(), text: '' };
      sessions.set(sessionId, s);
      try {
        s.child = spawn(executable, ['--controller', '--auto-bind'], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
        s.child.on('error', () => fail(s, 'Controller launch failed'));
        s.child.stdin.on('error', () => { if (!s.closed) fail(s, 'Controller disconnected'); });
        s.child.stderr.resume();
        s.child.stdout.setEncoding('utf8');
        s.child.stdout.on('data', data => {
          if (s.error || s.closed) return;
          try {
            s.text += data;
            if (s.text.length > 65536) throw new Error('Controller response too large');
            for (;;) {
              const n = s.text.indexOf('\n'); if (n < 0) break;
              const line = s.text.slice(0, n); s.text = s.text.slice(n + 1);
              message(s, JSON.parse(line));
            }
          } catch { fail(s, 'Invalid controller response'); }
        });
        s.child.stdout.on('end', () => { if (!s.closed) fail(s, 'Controller EOF'); });
        s.child.on('close', () => { s.dead = true; if (!s.closed) fail(s, 'Controller exited'); });
        const ready = await wait(s, () => { healthy(s); return s.ready; }, 10000);
        return { command: executable, args: ['--wrap', ready.pipe, String(ready.controllerPid), command, ...args], env: {} };
      } catch (error) { if (!s.error) fail(s, 'Controller launch failed'); throw error; }
    },
    async waitStarted(sessionId) {
      const s = owned(sessionId);
      return wait(s, () => { healthy(s); if (s.phase === 'stopped') throw new Error('Worker already stopped'); if (s.started) return { started: true }; }, 15000);
    },
    async stop(sessionId) {
      const s = owned(sessionId); healthy(s);
      if (!s.started) throw new Error('Worker not started');
      if (s.phase === 'stopped') return { stopped: true };
      if (!s.stopping) {
        s.pendingStop = randomUUID();
        s.stopping = wait(s, () => { healthy(s); if (s.phase === 'stopped') return { stopped: true }; }, 7000);
        s.child.stdin.write(JSON.stringify({ op: 'stop', reqId: s.pendingStop }) + '\n');
      }
      return s.stopping;
    },
    status(sessionId) { const s = sessions.get(sessionId); return s ? { phase: s.phase } : null; },
    release,
    async close() { await Promise.all([...sessions.keys()].map(release)); }
  };
}
