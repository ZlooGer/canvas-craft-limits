import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, readFile, realpath } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join, isAbsolute, resolve } from 'node:path';
const run = promisify(execFile);
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const rejected = () => new Error('Checkpoint not verified; successor was not started');
const text = value => typeof value === 'string' && value.trim().length > 0 && value.length <= 16000 && !value.includes('\0');
async function directory(path) { const info = await lstat(path); if (!info.isDirectory() || info.isSymbolicLink()) throw rejected(); }
async function digestFile(cwd, entry) {
  const path = entry?.path;
  if (typeof path !== 'string' || path.length > 1024 || path.includes('\\') || isAbsolute(path) ||
      path.split('/').some(p => !p || p === '.' || p === '..' || p.includes(':')) || path.startsWith('.git/')) throw rejected();
  const pieces = path.split('/'); let parent = cwd;
  for (const piece of pieces.slice(0, -1)) {
    parent = join(parent, piece);
    const info = await lstat(parent).catch(error => { if (error.code === 'ENOENT' && entry.sha256 === null) return null; throw rejected(); });
    if (!info) return;
    if (!info.isDirectory() || info.isSymbolicLink()) throw rejected();
  }
  const file = join(cwd, ...pieces);
  const info = await lstat(file).catch(error => { if (error.code === 'ENOENT') return null; throw rejected(); });
  if (!info) { if (entry.sha256 === null) return; throw rejected(); }
  if (!info.isFile() || info.isSymbolicLink() || !/^[a-f0-9]{64}$/.test(entry.sha256)) throw rejected();
  const hash = createHash('sha256'); for await (const chunk of createReadStream(file)) hash.update(chunk);
  const after = await lstat(file);
  if (hash.digest('hex') !== entry.sha256 || after.size !== info.size || after.mtimeMs !== info.mtimeMs) throw rejected();
}
export async function readCheckpoint(task) {
  try {
    if (!task || !isAbsolute(task.cwd) || ![task.id, task.sessionId, task.nonce].every(id => typeof id === 'string' && uuid.test(id))) throw rejected();
    const cwd = await realpath(task.cwd); await directory(cwd);
    const folder = join(cwd, '.agent-limits', task.id);
    await directory(join(cwd, '.agent-limits')); await directory(folder);
    const file = join(folder, task.stages ? 'checkpoint-' + task.nonce + '.json' : 'checkpoint.json'), info = await lstat(file);
    if (!info.isFile() || info.isSymbolicLink() || info.size > 262144) throw rejected();
    const bytes = await readFile(file), data = JSON.parse(bytes.toString('utf8'));
    if (data.taskId !== task.id || data.sessionId !== task.sessionId || data.nonce !== task.nonce ||
        ![data.summary, data.unfinished, data.next].every(text) || !Array.isArray(data.files) || data.files.length > 2048 ||
        !Array.isArray(data.checks) || data.checks.length > 64 || new Set(data.files.map(f => f.path)).size !== data.files.length) throw rejected();
    const git = async (...args) => (await run('git', ['-c', 'core.fsmonitor=false', '-C', cwd, ...args], { windowsHide: true, timeout: 5000, maxBuffer: 1048576 })).stdout;
    // shortcut: automatic relay accepts Git repository roots only; add a separate non-Git verifier before supporting other folders.
    if (resolve((await git('rev-parse', '--show-toplevel')).trim()) !== resolve(cwd)) throw rejected();
    const head = (await git('rev-parse', 'HEAD')).trim();
    if (data.gitHead !== head) throw rejected();
    const status = await git('status', '--porcelain=v1', '-z', '--untracked-files=all');
    const changed = [], rows = status.split('\0').filter(Boolean);
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i], path = row.slice(3);
      if (!path.startsWith('.agent-limits/')) changed.push(path);
      if (row[0] === 'R' || row[0] === 'C') i++;
    }
    if (changed.some(path => !data.files.some(f => f.path === path))) throw rejected();
    for (const entry of data.files) await digestFile(cwd, entry);
    for (const check of data.checks) {
      if (!text(check.command) || !['PASS', 'FAIL', 'NOT_RUN'].includes(check.result) ||
          (check.result !== 'NOT_RUN' && !data.files.some(f => f.path === check.log && f.sha256 !== null))) throw rejected();
    }
    if (!(await readFile(file)).equals(bytes) || (await git('rev-parse', 'HEAD')).trim() !== head ||
        await git('status', '--porcelain=v1', '-z', '--untracked-files=all') !== status) throw rejected();
    return { data, path: file, sha256: createHash('sha256').update(bytes).digest('hex') };
  } catch { throw rejected(); }
}
