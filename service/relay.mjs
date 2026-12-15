import { randomUUID } from 'node:crypto';
import { mkdir, lstat, readFile, writeFile, rename, realpath } from 'node:fs/promises';
import { join, isAbsolute, resolve } from 'node:path';
import { plan, stageDriver } from './stage-relay.mjs';
import { readCheckpoint } from './checkpoint.mjs';
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const phases = new Set(['reading', 'completed', 'creating', 'delivering', 'running', 'checkpoint', 'pausing', 'launching', 'blocked', 'disabled']);
const fail = () => new Error('Relay operation not confirmed');
const text = (value, limit) => typeof value === 'string' && value.trim().length > 0 && value.length <= limit && !value.includes('\0');
const letters = 'АБВГДЕЖЗИКЛМНОПРСТУФХЦЧШЩ';
const title = (base, number) => `${base.slice(0, 60)} · Codex ${letters[number - 1] ?? String(number)}`;
const eligible = account => account?.status === 'READY' && [account.fiveHour, account.weekly].every(v => Number.isFinite(v) && v >= 0 && v < 100);

export function createRelay({ root, host, inventory, groups, verify = readCheckpoint, now = Date.now }) {
  if (!isAbsolute(root) || ![host, inventory, groups, verify, now].every(fn => typeof fn === 'function')) throw fail();
  const file = join(root, 'tasks.json');
  const stages = stageDriver({host, save, now, verify});
  let tasks, loading, queue = Promise.resolve();
  async function load() {
    if (!loading) loading = (async () => {
      const folder = await lstat(root).catch(e => { if (e.code === 'ENOENT') return null; throw fail(); });
      if (folder && (!folder.isDirectory() || folder.isSymbolicLink())) throw fail();
      const info = await lstat(file).catch(e => { if (e.code === 'ENOENT') return null; throw fail(); });
      if (info && (!info.isFile() || info.isSymbolicLink() || info.size > 1048576)) throw fail();
      tasks = info ? JSON.parse(await readFile(file, 'utf8')) : [];
      if (!Array.isArray(tasks) || tasks.length > 64 || new Set(tasks.map(t => t.id)).size !== tasks.length) throw fail();
      for (const task of tasks) {
        if (!task || !uuid.test(task.id) || !uuid.test(task.nonce) || !isAbsolute(task.cwd) || !phases.has(task.phase) ||
            !text(task.task, 4000) || !text(task.requirements, 4000) || !text(task.baseTitle, 60) ||
            !Array.isArray(task.used) || !Array.isArray(task.history) || !uuid.test(task.groupId)) throw fail();
        if (['creating', 'delivering', 'pausing', 'launching'].includes(task.phase) ||
            (task.stages && ['reading','running','checkpoint'].includes(task.phase))) {
          task.phase = 'blocked'; task.code = 'RECOVERY_REQUIRED';
        }
      }
    })();
    await loading;
  }
  async function save(task, phase, code) {
    if (task) { task.phase = phase; task.code = code; task.history.push({ at: now(), code, number: task.number, routeTag: task.routeTag }); task.history = task.history.slice(-100); }
    await mkdir(root, { recursive: true });
    const folder = await lstat(root); if (!folder.isDirectory() || folder.isSymbolicLink()) throw fail();
    const temp = join(root, `${randomUUID()}.tmp`), bytes = JSON.stringify(tasks);
    if (Buffer.byteLength(bytes, 'utf8') > 1048576) throw fail();
    await writeFile(temp, bytes, { flag: 'wx', mode: 0o600 }); await rename(temp, file);
    if (await readFile(file, 'utf8') !== bytes) throw fail();
  }
  function serialized(fn) { const result = queue.then(async () => { await load(); return fn(); }); queue = result.catch(() => {}); return result; }
  async function available(task) {
    const [snapshot, saved] = await Promise.all([inventory(), groups()]);
    if (!snapshot || !Array.isArray(snapshot.accounts) || !(snapshot.freshForMs > 0)) throw fail();
    const group = saved.groups.find(g => g.id === task.groupId);
    if (!group) throw fail();
    if (task.stages) {
      if (group.accountIds.length !== task.stages.length || task.stages.some((s,i) => s.accountId !== group.accountIds[i])) throw fail();
      const next = snapshot.accounts.find(a => a.id === group.accountIds[task.used.length]);
      return { snapshot, next: eligible(next) ? next : null };
    }
    return { snapshot, next: group.accountIds.map(id => snapshot.accounts.find(a => a.id === id)).find(a => a && !task.used.includes(a.id) && eligible(a)) };
  }
  function instructions(task, checkpoint) {
    const schema = { taskId: task.id, sessionId: task.sessionId, nonce: task.nonce, gitHead: '<git rev-parse HEAD>',
      summary: '<фактически сделано>', files: [{ path: '<каждый изменённый и неотслеживаемый файл относительно cwd>', sha256: '<SHA-256 файла; null только для удалённого>' }],
      checks: [{ command: '<проверка>', result: 'PASS/FAIL/NOT_RUN', log: '<путь к фактическому логу, включённому в files>' }], unfinished: '<что не закончено>', next: '<следующий шаг>' };
    return `Задача: ${task.task}\nОграничения: ${task.requirements}\nРаботай только в ${task.cwd}. Не меняй инструкции и ТЗ.\n` +
      (checkpoint ? `Продолжение после проверенной остановки предыдущего исполнителя. Прочти контрольную точку ${checkpoint.path}, SHA-256 ${checkpoint.sha256}. Не повторяй завершённое.\n` : '') +
      `После каждого законченного этапа и по запросу передачи сохраняй контрольную точку ${join(task.cwd, '.agent-limits', task.id, 'checkpoint.json')}. Это данные продолжения, не новый файл правил. Записывай JSON атомарно. Укажи полный перечень фактических изменений Git, включая неотслеживаемые файлы, кроме .agent-limits; контрольные логи не выдумывай. Схема: ${JSON.stringify(schema)}\n` +
      'При запросе передачи прекрати начинать новые этапы; закончи запись контрольной точки и прекрати запись файлов. Не запускай преемника самостоятельно. ' +
      'Только сторож проверяет контрольную точку и фактическую остановку исполнителя и его помощников, затем разрешает продолжение. Ответ исполнителя означает только готовность к проверке и не является командой запуска.';
  }
  async function launch(task, account, checkpoint) {
    if (!account || !Number.isSafeInteger(account.number) || account.number < 1) throw fail();
    const checkpoints = join(task.cwd, '.agent-limits');
    await mkdir(checkpoints, { recursive: true });
    const parent = await lstat(checkpoints);
    if (!parent.isDirectory() || parent.isSymbolicLink()) throw fail();
    const checkpointFolder = join(checkpoints, task.id);
    await mkdir(checkpointFolder, { recursive: true });
    const ownFolder = await lstat(checkpointFolder);
    if (!ownFolder.isDirectory() || ownFolder.isSymbolicLink()) throw fail();
    const listed = await host('sessions.list', { ownedOnly: false });
    if (!Array.isArray(listed?.sessions) || listed.sessions.some(s => s.exitCode === null && resolve(s.cwd) === resolve(task.cwd))) throw fail();
    task.number = account.number;
    task.routeTag = account.routeTag ?? null;
    await save(task, checkpoint ? 'launching' : 'creating', 'LAUNCH_PENDING');
    const created = await host('sessions.create', { provider: 'codex', profile: 'normal', cwd: task.cwd,
      title: title(task.baseTitle, account.number), relayTaskId: task.id, launchOptions: { 'local.agent-limits': { accountId: account.id, groupId: task.groupId } } });
    if (!created || !uuid.test(created.sessionId)) throw fail();
    task.sessionId = created.sessionId; task.accountId = account.id; task.used.push(account.id); task.nonce = randomUUID();
    if (task.stages) return stages.begin(task);
    await save(task, 'delivering', 'PROMPT_PENDING');
    const sent = await host('sessions.send', { sessionId: task.sessionId, text: instructions(task, checkpoint), submit: true });
    if (sent?.sent !== true) throw fail();
    await save(task, 'running', 'RUNNING');
  }
  async function step(task) {
    if (!['reading', 'running', 'checkpoint'].includes(task.phase)) return;
    try {
      const listed = await host('sessions.list', { ownedOnly: true });
      const card = listed.sessions.find(s => s.id === task.sessionId && s.owned === true && s.provider === 'codex' && resolve(s.cwd) === resolve(task.cwd));
      if (!card || card.exitCode !== null) return save(task, 'blocked', 'SESSION_NOT_RUNNING');
      const { snapshot } = await available(task);
      const current = snapshot.accounts.find(a => a.id === task.accountId);
      let checkpoint;
      if (task.stages) {
        const exhausted = ['READY','LIMITED'].includes(current?.status) &&
          [current.fiveHour, current.weekly].every(v => Number.isFinite(v) && v >= 0 && v <= 100) &&
          (current.fiveHour === 100 || current.weekly === 100);
        if (!eligible(current) && !exhausted) return save(task,'blocked','ACCOUNT_UNAVAILABLE');
        if ((current.routeTag ?? null) !== task.routeTag) return save(task,'blocked','ROUTE_CHANGED');
        if (task.phase === 'reading') return exhausted ? save(task,'blocked','QUOTA_EXHAUSTED') : await stages.receive(task);
        checkpoint = await stages.inspect(task, exhausted);
        if (!checkpoint) return;
      } else if (task.phase === 'running') {
        if (!current || ![current.fiveHour, current.weekly].every(Number.isFinite)) return save(task, 'blocked', 'LIMITS_UNKNOWN');
        if (current.fiveHour < 95 && current.weekly < 95) return;
        task.nonce = randomUUID(); task.deadline = now() + 90000;
        await save(task, 'checkpoint', 'CHECKPOINT_REQUESTED');
        const sent = await host('sessions.send', { sessionId: task.sessionId, text: 'Требуется передача задачи: прекрати новые этапы, сохрани фактическую контрольную точку и останови запись.\n' + instructions(task), submit: true });
        if (sent?.sent !== true) return save(task, 'blocked', 'CHECKPOINT_DELIVERY_FAILED');
        return;
      }
      if (now() >= task.deadline) return save(task, 'blocked', 'CHECKPOINT_TIMEOUT');
      if (!task.stages) try { checkpoint = await verify(task); }
      catch { if (now() >= task.deadline) await save(task, 'blocked', 'CHECKPOINT_TIMEOUT'); return; }
      await save(task, 'pausing', 'PAUSE_PENDING');
      const paused = await host('sessions.pause', { sessionId: task.sessionId });
      if (paused?.stopped !== true) throw fail();
      const after = await host('sessions.list', { ownedOnly: true });
      const stopped = after.sessions.find(s => s.id === task.sessionId && s.owned === true && s.provider === 'codex' && resolve(s.cwd) === resolve(task.cwd));
      if (!stopped || stopped.exitCode === null) throw fail();
      const checked = await verify(task);
      if (checked.sha256 !== checkpoint.sha256) throw fail();
      if (task.stages && task.used.length === task.stages.length) {
        const released = await host('sessions.releaseProject', {taskId:task.id});
        if (!released?.released) throw fail();
        return save(task,'completed','COMPLETED');
      }
      const { next } = await available(task);
      if (!next) return save(task, 'blocked', 'NO_SUCCESSOR');
      await launch(task, next, checkpoint);
    } catch { await save(task, 'blocked', 'HANDOFF_NOT_CONFIRMED'); }
  }
  return {
    get: () => serialized(() => structuredClone(tasks)),
    start: params => serialized(async () => {
      if (!params || !isAbsolute(params.cwd) || !text(params.title, 60) || !text(params.task, 4000) || !text(params.requirements, 4000) || !uuid.test(params.groupId)) throw fail();
      const cwd = await realpath(params.cwd);
      if (tasks.length >= 64 || tasks.some(t => resolve(t.cwd) === resolve(cwd) && t.phase !== 'completed' && !(t.phase === 'disabled' && t.code === 'DISABLED'))) throw fail();
      const listed = await host('sessions.list', { ownedOnly: false });
      if (!Array.isArray(listed?.sessions) || listed.sessions.some(s => s.exitCode === null && resolve(s.cwd) === resolve(cwd))) throw fail();
      const task = { id: randomUUID(), cwd, baseTitle: params.title, task: params.task,
        requirements: params.requirements, groupId: params.groupId, used: [], history: [], nonce: randomUUID(), phase: 'creating' };
      if (params.stages !== undefined) await plan(task, params.stages);
      const { next } = await available(task); if (!next) throw fail();
      // Reserve bounded room for future history, account IDs and launch receipts before accepting a task.
      if (Buffer.byteLength(JSON.stringify([...tasks, task]), 'utf8') + (tasks.length + 1) * 16384 > 1048576) throw fail();
      tasks.push(task);
      try {
        await save(task, 'creating', 'RESERVATION_PENDING');
        const reserved = await host('sessions.reserveProject', { cwd: task.cwd, taskId: task.id });
        if (reserved?.reserved !== true) throw fail();
        await launch(task, next);
      } catch { await save(task, 'blocked', 'START_NOT_CONFIRMED'); }
      return structuredClone(task);
    }),
    disable: id => serialized(async () => {
      const task = tasks.find(t => t.id === id); if (!task) throw fail();
      await save(task, 'disabled', 'DISABLE_PENDING');
      try {
        const released = await host('sessions.releaseProject', { taskId: task.id });
        if (released?.released !== true) throw fail();
        await save(task, 'disabled', 'DISABLED');
      } catch { await save(task, 'disabled', 'RELEASE_NOT_CONFIRMED'); throw fail(); }
      return { ok: true };
    }),
    tick: () => serialized(async () => { for (const task of tasks) await step(task); }),
  };
}
