import { realpath, stat } from 'node:fs/promises';
import { isAbsolute } from 'node:path';

const pluginId = 'local.agent-limits';
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const fail = () => new Error('Independent Codex terminal creation is unconfirmed');

// Creation acknowledges a card, not provider readiness or prompt delivery. Never automatically replay it.
export async function launchTerminal(pool, host, params) {
  const { cwd, title, accountId, groupId } = params ?? {};
  if (typeof cwd !== 'string' || cwd.length > 4096 || !isAbsolute(cwd) || /[\x00-\x1f\x7f]/.test(cwd) ||
      typeof title !== 'string' || !title.trim() || title.length > 60 || /[\x00-\x1f\x7f]/.test(title) ||
      (accountId !== 'default' && (typeof accountId !== 'string' || !uuid.test(accountId))) ||
      (groupId !== undefined && (typeof groupId !== 'string' || !uuid.test(groupId)))) throw fail();
  const folder = await realpath(cwd);
  if (!(await stat(folder)).isDirectory()) throw fail();
  const options = { accountId, ...(groupId ? { groupId } : {}) };
  const ready = await pool.prepare({ provider: 'codex', chosen: true, environment: { pluginId, kind: 'codex-account' }, options });
  if (!ready?.env?.CODEX_HOME) throw fail();
  const result = await host('sessions.create', { provider: 'codex', profile: 'normal', cwd: folder, title: title.trim(),
    environment: { pluginId, kind: 'codex-account', options }, launchOptions: { [pluginId]: options } });
  if (typeof result?.sessionId !== 'string' || !uuid.test(result.sessionId)) throw fail();
  const current = await host('sessions.list', { ownedOnly: true });
  const card = current?.sessions?.find(card => card.id === result.sessionId);
  if (!card || card.owned !== true || card.provider !== 'codex' || card.cwd !== folder) throw fail();
  return { sessionId: result.sessionId, created: true };
}
