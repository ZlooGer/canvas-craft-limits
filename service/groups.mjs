import board from '../widget/board.js';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile, rename, lstat, mkdir, rmdir, readdir, unlink } from 'node:fs/promises';
import { dirname, isAbsolute } from 'node:path';

const invalid = () => new Error('Account group operation failed');
export const modelId=value=>typeof value==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,95}$/.test(value)&&!/[\r\n]/.test(value);
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const nameOK = value => typeof value === 'string' && value.trim().length > 0 && value.length <= 60 && !/[\x00-\x1f\x7f]/.test(value);
function validate(state) {
  if (!state || !Array.isArray(state.groups) || state.groups.length > 24) throw invalid();
  const ids = new Set(), names = new Set();
  for (const group of state.groups) {
    for(const key of ['codexModel','claudeModel'])
      if(group?.[key]!==undefined&&!modelId(group[key]))throw invalid();
    if (!group || !uuid.test(group.id) || ids.has(group.id) || !nameOK(group.name) || names.has(group.name) ||
        !Array.isArray(group.accountIds) || group.accountIds.length > 64 || new Set(group.accountIds).size !== group.accountIds.length ||
        group.accountIds.some(id => typeof id !== 'string' || !/^[a-zA-Z0-9-]{1,64}$/.test(id)) ||
        (group.color !== undefined && !['mint', 'lavender', 'blue', 'sand', 'rose'].includes(group.color)) ||
        (group.orientation !== undefined && !['horizontal', 'vertical'].includes(group.orientation)) ||
        (group.allowNewTasks !== undefined && typeof group.allowNewTasks !== 'boolean') ||
        !(group.active === null || group.accountIds.includes(group.active))) throw invalid();
    if(group.workers!==undefined){
      if(!group.workers||Array.isArray(group.workers)||typeof group.workers!=='object')throw invalid();
      for(const [id,entry] of Object.entries(group.workers)){
        if(!group.accountIds.includes(id)||!['codex','hermes'].includes(entry?.mode)||
          typeof entry.role!=='string'||entry.role.length>160||/[\x00-\x1f]/.test(entry.role)||
          typeof entry.enabled!=='boolean')throw invalid();
      }
    }
    ids.add(group.id); names.add(group.name);
  }
  if (!(state.selected === null || ids.has(state.selected))) throw invalid();
  if (state.board !== undefined) {
    const cells = state.board?.cells;
    if (!cells || typeof cells !== 'object' || Array.isArray(cells) || Object.keys(cells).length > 4096 ||
        new Set(Object.values(cells)).size !== Object.keys(cells).length || Object.entries(cells).some(([key, cell]) => {
          const parts = key.split('/');
          return parts.length !== 2 || !(parts[0] === '_' || uuid.test(parts[0])) || !/^[a-zA-Z0-9-]{1,64}$/.test(parts[1]) ||
            !Number.isSafeInteger(cell) || cell < 0 || cell > 4095;
        })) throw invalid();
  }
  return state;
}
export function createGroups(file, inventory) {
  if (!isAbsolute(file) || typeof inventory !== 'function') throw invalid();
  let queue = Promise.resolve();
  async function get() {
    const info = await lstat(file).catch(error => { if (error.code === 'ENOENT') return null; throw invalid(); });
    if (!info) return { selected: null, groups: [] };
    if (!info.isFile() || info.isSymbolicLink() || info.size > 65536) throw invalid();
    return validate(JSON.parse(await readFile(file, 'utf8')));
  }
  async function acquire() {
    const lock = `${file}.lock`, staging = `${lock}-${randomUUID()}`;
    const owner = `owner-${process.pid}-${randomUUID()}`;
    await mkdir(staging);
    let acquired = false;
    try {
      await writeFile(`${staging}/${owner}`, '', { flag: 'wx', mode: 0o600 });
      try { await rename(staging, lock); }
      catch {
        const info = await lstat(lock);
        if (!info.isDirectory() || info.isSymbolicLink()) throw invalid();
        const entries = await readdir(lock);
        if (entries.length > 0) {
          const match = entries.length === 1 && /^owner-([1-9][0-9]*)-([a-f0-9-]{36})$/.exec(entries[0]);
          if (!match || !uuid.test(match[2]) || !Number.isSafeInteger(Number(match[1]))) throw invalid();
          let dead = false;
          try { process.kill(Number(match[1]), 0); } catch (error) { dead = error.code === 'ESRCH'; }
          if (!dead) throw invalid();
          await unlink(`${lock}/${entries[0]}`);
        }
        // Acquired locks are atomically installed nonempty; rmdir cannot steal a replacement live lock.
        await rmdir(lock);
        await rename(staging, lock);
      }
      acquired = true;
      return async () => {
        const retired = `${lock}-released-${randomUUID()}`;
        await rename(lock, retired);
        await unlink(`${retired}/${owner}`).catch(() => {});
        await rmdir(retired).catch(() => {});
      };
    } finally {
      if (!acquired) {
        await unlink(`${staging}/${owner}`).catch(error => { if (error.code !== 'ENOENT') throw error; });
        await rmdir(staging).catch(error => { if (error.code !== 'ENOENT') throw error; });
      }
    }
  }
  // The caller cannot supply a callback through the public group RPC.
  const removeProfile = Symbol('removeProfile');
  function dispatch(method, params = {}) {
    const run = queue.then(async () => {
      if (method === 'group.get' && params?.board !== true) return get();
      await mkdir(dirname(file), { recursive: true });
      const parent = await lstat(dirname(file));
      if (!parent.isDirectory() || parent.isSymbolicLink()) throw invalid();
      const release = await acquire();
      try {
      const state = await get();
      const before = JSON.stringify(state);
      const membershipEdit = (method === 'group.update' && params.accountIds !== undefined &&
        (state.board !== undefined || params.expectedAccountIds !== undefined)) || method === 'group.remove';
      const placementInventory = membershipEdit ? await inventory() : null;

      if (method === 'group.get') {
        const cells = board.cells(state, await inventory());
        if (JSON.stringify(state.board?.cells) === JSON.stringify(cells)) return state;
        state.board = { ...state.board, cells };
      } else if (method === removeProfile || method === 'group.dropCard') {
        // Re-read the placements under the board lock, including the independent card.
        const {accountId, groupId, expectedPlacements} = params;
        if (typeof accountId !== 'string' || !accountId) throw invalid();
        const copies = board.instances(state, [accountId]).filter(i => i.accountId === accountId);
        const keys = copies.map(i => i.key);
        if (expectedPlacements !== undefined && JSON.stringify(expectedPlacements) !== JSON.stringify(keys)) throw invalid();
        const card = copies.find(i => i.groupId === groupId);
        if (method === removeProfile) {
          if (copies.length !== 1 || (groupId !== undefined && !card)) throw invalid();
          await params.remove();
        } else if (params.confirmed !== true || !card || copies.length < 2 || !(await inventory()).includes(accountId)) {
          throw invalid();
        }
        const target = card ?? copies[0];
        const group = state.groups.find(g => g.id === target.groupId);
        if (group) {
          group.accountIds = group.accountIds.filter(id => id !== accountId);
          if (group.active === accountId) group.active = null;
        }
        if (state.board) {
          delete state.board.cells[target.key];
          if (method === removeProfile) {
            for (const key of Object.keys(state.board.cells)) {
              if (key.endsWith('/' + accountId)) delete state.board.cells[key];
            }
          }
        }
        if (JSON.stringify(state) === before) return state;
      } else if (method === 'group.place') {
        const { accountId, sourceGroupId, targetAccountId, targetGroupId, cell, columns, expectedState, expectedCells } = params;
        const available = await inventory();
        const cells = board.cells(state, available);
        const source = state.groups.find(g => g.id === sourceGroupId);
        const sourceKey = board.key(sourceGroupId, accountId);
        if (expectedState !== before || JSON.stringify(expectedCells) !== JSON.stringify(cells) ||
            !Number.isSafeInteger(columns) || columns < 1 || columns > 64 || !Number.isSafeInteger(cell) || cell < 0 || cell > 4095 ||
            !available.includes(accountId) || !Object.hasOwn(cells, sourceKey) ||
            (sourceGroupId === null ? !board.instances(state, available).some(i => i.key === sourceKey) : !source?.accountIds.includes(accountId)) ||
            Object.entries(cells).some(([key,value]) => value === cell && key !== sourceKey)) throw invalid();
        let destination = board.key(null, accountId);
        if (source) {
          // A gesture that started grouped can only detach, never attach elsewhere.
          if (targetAccountId != null || targetGroupId != null || Object.hasOwn(cells, destination)) throw invalid();
          source.accountIds = source.accountIds.filter(id => id !== accountId);
          if (source.active === accountId) source.active = null;
        } else if (targetAccountId != null) {
          const targetKey = board.key(targetGroupId, targetAccountId), targetCell = cells[targetKey];
          let target = state.groups.find(g => g.id === targetGroupId);
          if (targetAccountId === accountId || !available.includes(targetAccountId) || !Object.hasOwn(cells, targetKey) ||
              (targetGroupId === null ? !board.instances(state, available).some(i => i.key === targetKey) : !target?.accountIds.includes(targetAccountId)) ||
              Math.abs(cell % columns - targetCell % columns) + Math.abs(Math.floor(cell / columns) - Math.floor(targetCell / columns)) !== 1 ||
              target?.accountIds.includes(accountId)) throw invalid();
          if (!target) {
            let n = 1; while (state.groups.some(g => g.name === `Группа ${n}`)) n++;
            target = { id: randomUUID(), name: `Группа ${n}`, active: null, color: 'mint', accountIds: [targetAccountId] };
            state.groups.push(target);
            cells[board.key(target.id, targetAccountId)] = targetCell; delete cells[targetKey];
          }
          target.accountIds.push(accountId);
          destination = board.key(target.id, accountId);
        } else if (targetGroupId != null) throw invalid();
        delete cells[sourceKey]; cells[destination] = cell;
        state.board = { cells };
      } else if (method === 'group.drop') {
        if (state.board !== undefined) throw invalid(); // Old windows cannot overwrite the new board without a cell snapshot.
        const { accountId, sourceGroupId, targetGroupId, targetAccountId, orientation, side } = params;
        const available = await inventory();
        const source = state.groups.find(g => g.id === sourceGroupId);
        let target = state.groups.find(g => g.id === targetGroupId);
        if (accountId === targetAccountId || !available.includes(accountId) || !available.includes(targetAccountId) ||
            !['horizontal', 'vertical'].includes(orientation) || !['before', 'after'].includes(side) ||
            (sourceGroupId === null ? state.groups.some(g => g.accountIds.includes(accountId)) : !source?.accountIds.includes(accountId)) ||
            (targetGroupId === null ? state.groups.some(g => g.accountIds.includes(targetAccountId)) : !target?.accountIds.includes(targetAccountId))) throw invalid();
        if (!target) {
          let n = 1; while (state.groups.some(g => g.name === `Группа ${n}`)) n++;
          target = { id: randomUUID(), name: `Группа ${n}`, active: null, color: 'mint', accountIds: [targetAccountId] };
          state.groups.push(target);
        }
        if (source && source !== target) {
          source.accountIds = source.accountIds.filter(id => id !== accountId);
          if (source.active === accountId) source.active = null;
        }
        target.accountIds = target.accountIds.filter(id => id !== accountId);
        target.accountIds.splice(target.accountIds.indexOf(targetAccountId) + (side === 'after' ? 1 : 0), 0, accountId);
        target.orientation = orientation;
      } else if (method === 'group.add') {
        if (!nameOK(params?.name) || state.groups.length >= 24) throw invalid();
        const group = { id: randomUUID(), name: params.name.trim(), accountIds: [], active: null };
        for (const key of ['color', 'orientation']) if (params[key] !== undefined) group[key] = params[key];
        state.groups.push(group);
      } else if (method === 'group.select') {
        if (params?.groupId !== null && !state.groups.some(g => g.id === params?.groupId)) throw invalid();
        state.selected = params.groupId;
      } else {
        const group = state.groups.find(g => g.id === params?.groupId);
        if (!group) throw invalid();
        if(method==='group.assign'){
          const {accountId,mode,role,enabled}=params;
          if(!group.accountIds.includes(accountId)||!['codex','hermes'].includes(mode))throw invalid();
          group.workers={...group.workers,[accountId]:{mode,role,enabled}};
        }else if (method === 'group.update') {
          for(const key of ['codexModel','claudeModel']){
            if(params[key]===undefined)continue;
            if(params[key]==='')delete group[key];
            else if(modelId(params[key]))group[key]=params[key];
            else throw invalid();
          }
          if (params.expectedAccountIds !== undefined && (!Array.isArray(params.expectedAccountIds) ||
              JSON.stringify(params.expectedAccountIds) !== JSON.stringify(group.accountIds))) throw invalid();
          if (params.name !== undefined) { if (!nameOK(params.name)) throw invalid(); group.name = params.name.trim(); }
          for (const key of ['color', 'orientation']) if (params[key] !== undefined) group[key] = params[key];
          if (params.accountIds !== undefined) {
            const available = placementInventory || await inventory();
            if (!Array.isArray(params.accountIds) || params.accountIds.some(id => !available.includes(id) && !group.accountIds.includes(id))) throw invalid();
            group.accountIds = [...params.accountIds];
            if (!group.accountIds.includes(group.active)) group.active = null;
          }
          if (params.allowNewTasks !== undefined) group.allowNewTasks = params.allowNewTasks;
          if (params.active !== undefined) group.active = params.active;
        } else if (method === 'group.remove') {
          if (params.confirmed !== true) throw invalid();
          state.groups = state.groups.filter(g => g !== group);
          if (state.selected === group.id) state.selected = null;
        } else throw invalid();
      }
      for(const g of state.groups)if(g.workers){
        for(const id of Object.keys(g.workers))if(!g.accountIds.includes(id))delete g.workers[id];
      }
      if (membershipEdit) {
        state.board = { cells: board.reconcile(JSON.parse(before), state, placementInventory) };
      }
      validate(state);
      const serialized = JSON.stringify(state);
      if (Buffer.byteLength(serialized, 'utf8') > 65536) throw invalid();
      // Reject a concurrent writer instead of silently losing another window's changes.
      if (JSON.stringify(await get()) !== before) throw invalid();
      await mkdir(dirname(file), { recursive: true });
      const temp = `${file}.${randomUUID()}.tmp`;
      await writeFile(temp, serialized, { flag: 'wx', mode: 0o600 });
      await rename(temp, file);
      const saved = await get();
      if (JSON.stringify(saved) !== JSON.stringify(state)) throw invalid();
      return method === 'group.add' ? saved.groups.at(-1) : saved;
      } finally { await release(); }
    });
    queue = run.catch(() => {});
    return run;
  }
  return { get, dispatch, removeProfile: (accountId, remove, {groupId, expectedPlacements} = {}) =>
    dispatch(removeProfile, {accountId, remove, groupId, expectedPlacements}) };
}

