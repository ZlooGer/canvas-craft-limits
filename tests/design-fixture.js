'use strict';
// Synthetic preview only: no native services, sign-ins or agent launches.
(() => {
  const accounts = Array.from({ length: 6 }, (_, i) => ({ id: `demo-${i + 1}`, label: `demo-${i + 1}`, email: `account-${i + 1}@example.invalid`, name: `Аккаунт ${i + 1}`, number: i + 1, position: i + 1, fiveHour: [0, 12, 31, 4, 0, 82][i], weekly: [18, 35, 57, 8, 24, 91][i], status: 'READY', active: i === 0 }));
  const initial = () => ({ selected: 'group-a', groups: [{ id: 'group-a', name: 'Группировка A', accountIds: accounts.slice(0, 4).map(a => a.id) }, { id: 'group-b', name: 'Группировка B', accountIds: ['demo-5'] }] });
  const stores = {}, tasks = JSON.parse(localStorage.getItem('design-relay-tasks') || '[]');
  const saveTasks = () => localStorage.setItem('design-relay-tasks', JSON.stringify(tasks));
  window.designAccounts = accounts;
  window.designCalls = [];
  window.CanvasTTYPlugin = {
    onContext: () => {}, request: async () => ({ appearance: { locale: 'ru' } }),
    storage: { get: async key => JSON.parse(localStorage.getItem('design-' + key) || 'null'), set: async (key, value) => localStorage.setItem('design-' + key, JSON.stringify(value)) },
    service: { request: async (service, method, params = {}) => {
      window.designCalls.push({ service, method, params });
      const state = stores[service] ??= JSON.parse(localStorage.getItem('design-groups-' + service) || 'null') || initial();
      if (method === 'settings.legacy') return {};
      if (method === 'integration.status') return { status: 'configured' };
      if (method.startsWith('usage.')) return { status: 'ok', accounts, orderKnown: true, freshForMs: 300000, lastSuccess: 1796630400000 };
      if (method === 'relay.get') return { tasks: structuredClone(tasks), pending: Boolean(window.designPendingAfterStart && tasks.length) };
      if (method === 'relay.start') { tasks.push({ id: `task-${tasks.length + 1}`, groupId: params.groupId, baseTitle: params.title, code: 'RUNNING', phase: 'running', history: [] }); saveTasks(); return { ok: true }; }
      if (method === 'relay.disable') { const task = tasks.find(t => t.id === params.taskId); task.code = window.designFailRelease ? 'RELEASE_NOT_CONFIRMED' : 'DISABLED'; task.phase = 'disabled'; saveTasks(); return { ok: true }; }
      if (method === 'group.get') {
        if (params.board) {
          const cells = window.AgentLimitsBoard.cells(state, accounts.map(a=>a.id));
          if (JSON.stringify(state.board?.cells) !== JSON.stringify(cells)) { state.board = { ...state.board, cells }; localStorage.setItem('design-groups-' + service, JSON.stringify(state)); }
        }
        return structuredClone(state);
      }
      if (method.startsWith('group.')) {
        if (window.designFail) throw new Error('Synthetic failure');
        const draft = structuredClone(state);
        if (method === 'group.select') draft.selected = params.groupId;
        if (method === 'group.add') draft.groups.push({ id: `group-${draft.groups.length + 1}`, name: params.name, accountIds: [] });
        if (method === 'group.update') {
          const group = draft.groups.find(g => g.id === params.groupId);
          if (params.expectedAccountIds !== undefined && (!Array.isArray(params.expectedAccountIds) ||
              JSON.stringify(params.expectedAccountIds) !== JSON.stringify(group.accountIds))) throw new Error('Synthetic membership conflict');
          for (const key of ['name', 'color', 'orientation', 'active']) if (params[key] !== undefined) group[key] = params[key];
          if (params.accountIds !== undefined) { group.accountIds = [...params.accountIds]; if (!group.accountIds.includes(group.active)) group.active = null; }
        }
        if (method === 'group.place') {
          const b = window.AgentLimitsBoard, ids = accounts.map(a => a.id), cells = b.cells(state, ids);
          const { accountId, sourceGroupId, targetAccountId, targetGroupId, cell, columns } = params;
          const sourceKey = b.key(sourceGroupId, accountId), source = draft.groups.find(g => g.id === sourceGroupId);
          if (params.expectedState !== JSON.stringify(state) || JSON.stringify(params.expectedCells) !== JSON.stringify(cells) ||
              !ids.includes(accountId) || !Object.hasOwn(cells, sourceKey) || !Number.isSafeInteger(cell) || cell < 0 || cell > 4095 ||
              !Number.isSafeInteger(columns) || columns < 1 || Object.entries(cells).some(([k,v])=>v===cell&&k!==sourceKey)) throw new Error('Synthetic placement conflict');
          let destination = b.key(null,accountId);
          if (source) {
            if (targetAccountId != null || targetGroupId != null || !source.accountIds.includes(accountId) || Object.hasOwn(cells,destination)) throw new Error('Synthetic detach conflict');
            source.accountIds=source.accountIds.filter(id=>id!==accountId);if(source.active===accountId)source.active=null;
          } else if (targetAccountId != null) {
            const targetKey=b.key(targetGroupId,targetAccountId),targetCell=cells[targetKey];let target=draft.groups.find(g=>g.id===targetGroupId);
            if (!ids.includes(targetAccountId) || accountId===targetAccountId || !Object.hasOwn(cells,targetKey) || target?.accountIds.includes(accountId) ||
                Math.abs(cell%columns-targetCell%columns)+Math.abs(Math.floor(cell/columns)-Math.floor(targetCell/columns))!==1) throw new Error('Synthetic adjacency conflict');
            if (!target) { let n=1;while(draft.groups.some(g=>g.id===`spatial-${n}`||g.name===`Группа ${n}`))n++;target={id:`spatial-${n}`,name:`Группа ${n}`,color:'mint',active:null,accountIds:[targetAccountId]};draft.groups.push(target);cells[b.key(target.id,targetAccountId)]=targetCell;delete cells[targetKey]; }
            target.accountIds.push(accountId);destination=b.key(target.id,accountId);
          }
          delete cells[sourceKey];cells[destination]=cell;draft.board={cells};
        }
        if (method === 'group.drop') {
          const { accountId, sourceGroupId, targetGroupId, targetAccountId, orientation, side } = params;
          const source = draft.groups.find(g => g.id === sourceGroupId);
          let target = draft.groups.find(g => g.id === targetGroupId);
          if (!['horizontal', 'vertical'].includes(orientation) || !['before', 'after'].includes(side) || accountId === targetAccountId ||
            !accounts.some(a => a.id === accountId) || !accounts.some(a => a.id === targetAccountId) ||
            (sourceGroupId === null ? draft.groups.some(g => g.accountIds.includes(accountId)) : !source?.accountIds.includes(accountId)) ||
            (targetGroupId === null ? draft.groups.some(g => g.accountIds.includes(targetAccountId)) : !target?.accountIds.includes(targetAccountId))) throw new Error('Invalid synthetic drop');
          if (!target) {
            let n = 1; while (draft.groups.some(g => g.name === `Группа ${n}` || g.id === `spatial-${n}`)) n++;
            target = { id: `spatial-${n}`, name: `Группа ${n}`, active: null, color: 'mint', accountIds: [targetAccountId] }; draft.groups.push(target);
          }
          if (source && source !== target) { source.accountIds = source.accountIds.filter(id => id !== accountId); if (source.active === accountId) source.active = null; }
          target.accountIds = target.accountIds.filter(id => id !== accountId);
          target.accountIds.splice(target.accountIds.indexOf(targetAccountId) + (side === 'after' ? 1 : 0), 0, accountId); target.orientation = orientation;
        }
        if (method === 'group.remove' && params.confirmed) { draft.groups = draft.groups.filter(g => g.id !== params.groupId); if (draft.selected === params.groupId) draft.selected = null; }
        if ((method === 'group.update' && params.accountIds !== undefined && (state.board || params.expectedAccountIds)) || method === 'group.remove')
          draft.board = { cells: window.AgentLimitsBoard.reconcile(state, draft, accounts.map(a=>a.id)) };
        if (draft.groups.length > 24 || draft.groups.some(g => g.accountIds.length > 64 || new Set(g.accountIds).size !== g.accountIds.length ||
            (g.color !== undefined && !['mint', 'lavender', 'blue', 'sand', 'rose'].includes(g.color)) ||
            (g.orientation !== undefined && !['horizontal', 'vertical'].includes(g.orientation)))) throw new Error('Invalid synthetic group');
        localStorage.setItem('design-groups-' + service, JSON.stringify(draft));
        stores[service] = draft;
        return { ok: true };
      }
      throw new Error('Preview does not execute this action');
    } }
  };
})();
