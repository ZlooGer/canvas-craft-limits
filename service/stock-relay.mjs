import { createRelay } from './relay.mjs';
import { resolve } from 'node:path';

// Own managed workers only; this does not exclude unrelated terminals or editors from the folder.
export function createStockRelay({ host, control, ...options }) {
  const managed = new Set(), reservations = new Map();
  const key = cwd => process.platform === 'win32' ? resolve(cwd).toLowerCase() : resolve(cwd);
  const adapter = async (method, params) => {
    if (method === 'sessions.reserveProject') {
      const cwd = key(params.cwd);
      if ([...reservations].some(([id, folder]) => id !== params.taskId && folder === cwd)) throw new Error('Managed relay already owns the folder');
      reservations.set(params.taskId, cwd); return { reserved: true };
    }
    if (method === 'sessions.releaseProject') { reservations.delete(params.taskId); return { released: true }; }
    if (method === 'sessions.pause') {
      const result = await control.stop(params.sessionId);
      if (result?.stopped !== true || control.status(params.sessionId)?.phase !== 'stopped') throw new Error('Managed worker stop is unconfirmed');
      return { stopped: true };
    }
    if (method === 'sessions.create') {
      const { relayTaskId, ...request } = params;
      if (!reservations.has(relayTaskId)) throw new Error('Managed relay folder is not reserved');
      const result = await host(method, { ...request, environment: { pluginId: 'local.agent-limits', kind: 'codex-relay',
        options: { ...request.launchOptions['local.agent-limits'] } } });
      if (typeof result?.sessionId === 'string') managed.add(result.sessionId);
      return result;
    }
    if (method === 'sessions.send') {
      const started = await control.waitStarted(params.sessionId);
      if (started?.started !== true) throw new Error('Managed worker start is unconfirmed');
      return host(method, params);
    }
    if (method === 'sessions.list') {
      const result = await host(method, params);
      if (!Array.isArray(result?.sessions)) throw new Error('Host sessions are unavailable');
      const isManaged = card => card.owned === true && card.provider === 'codex' &&
        (managed.has(card.id) || card.environment?.pluginId === 'local.agent-limits' && card.environment.kind === 'codex-relay');
      return { sessions: result.sessions.filter(card => params.ownedOnly !== true || isManaged(card))
        .map(card => isManaged(card) && control.status(card.id)?.phase === 'stopped' ? { ...card, exitCode: 0 } : card) };
    }
    throw new Error('Unsupported managed relay operation');
  };
  return createRelay({ ...options, host: adapter });
}
