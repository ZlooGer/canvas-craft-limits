'use strict';
// Shared placement vocabulary: a cell is a responsive row-major slot, not a queue position.
(() => {
  const key = (groupId, accountId) => `${groupId || '_'}/${accountId}`;
  function instances(state, ids) {
    const result = [], assigned = new Set();
    for (const group of state.groups) for (const id of group.accountIds) {
      result.push({ key: key(group.id, id), accountId: id, groupId: group.id }); assigned.add(id);
    }
    for (const id of [...new Set(ids)].sort()) if (!assigned.has(id) || Object.hasOwn(state.board?.cells || {}, key(null, id))) {
      result.push({ key: key(null, id), accountId: id, groupId: null });
    }
    return result.sort((a, b) => a.accountId.localeCompare(b.accountId) || a.key.localeCompare(b.key));
  }
  function cells(state, ids) {
    const result = { ...state.board?.cells }, used = new Set(Object.values(result));
    let next = 0;
    for (const item of instances(state, ids)) if (!Object.hasOwn(result, item.key)) {
      while (used.has(next)) next++;
      result[item.key] = next; used.add(next);
    }
    return result;
  }
  function edges(slots, columns) {
    const map = new Map();
    for (const slot of new Set(slots)) {
      const x = slot % columns, y = Math.floor(slot / columns);
      const points = [[x,y],[x+1,y],[x+1,y+1],[x,y+1]];
      for (let i=0;i<4;i++) {
        const a=points[i], b=points[(i+1)%4], forward=JSON.stringify([a,b]), reverse=JSON.stringify([b,a]);
        if (map.has(reverse)) map.delete(reverse); else map.set(forward,[a,b]);
      }
    }
    return [...map.values()];
  }
  // Follow oriented union boundaries. Right turns keep diagonal-only cells in separate loops.
  function contours(slots, columns, width, height, gapX, gapY, tab=null) {
    const remaining = edges([...new Set(slots)].sort((a,b) => a-b), columns), loops = [];
    const same = (a,b) => a[0] === b[0] && a[1] === b[1];
    const direction = (a,b) => [Math.sign(b[0]-a[0]), Math.sign(b[1]-a[1])];
    while (remaining.length) {
      const first = remaining.shift(), points = [first[0], first[1]];
      while (!same(points[0], points.at(-1))) {
        const last = points.at(-1), before = points.at(-2), [dx,dy] = direction(before,last);
        const candidates = remaining.map((edge,index) => ({edge,index})).filter(({edge}) => same(edge[0],last));
        candidates.sort((a,b) => {
          const rank = ({edge}) => { const [x,y] = direction(...edge); return dx*y-dy*x === 1 ? 0 : dx*x+dy*y === 1 ? 1 : 2; };
          return rank(a)-rank(b);
        });
        if (!candidates.length) throw new Error('Unclosed board boundary');
        const next = remaining.splice(candidates[0].index,1)[0]; points.push(next[1]);
      }
      points.pop();
      const corners = points.filter((p,i) => {
        const a = direction(points[(i+points.length-1)%points.length],p), b = direction(p,points[(i+1)%points.length]);
        return !same(a,b);
      });
      const insetX = Math.max(0,gapX/2-9), insetY = Math.max(0,gapY/2-9);
      const polygon = corners.map((p,i) => {
        const a = direction(corners[(i+corners.length-1)%corners.length],p), b = direction(p,corners[(i+1)%corners.length]);
        return [p[0]*(width+gapX)-gapX/2-(a[1]+b[1])*insetX,
          p[1]*(height+gapY)-gapY/2+(a[0]+b[0])*insetY];
      });
      // Extend the top boundary of the first component. Shared edges stay
      // internal, so even an L-shaped group uses a single uninterrupted stroke.
      if(tab){
        const index=corners.findIndex(([x,y])=>x===tab.col&&y===tab.row);
        if(index!==-1){
          const [x,y]=polygon[index], end=polygon[(index+1)%polygon.length];
          if(end[0]>x&&end[1]===y){
            const top=y-tab.height,right=Math.min(x+tab.width,end[0]);
            polygon[index]=[x,top];
            if(end[0]-right<1)end[1]=top;
            else polygon.splice(index+1,0,[right,top],[right,y]);
          }
        }
      }
      const round = polygon.map((p,i) => {
        const prev = polygon[(i+polygon.length-1)%polygon.length], next = polygon[(i+1)%polygon.length];
        const a = Math.hypot(prev[0]-p[0],prev[1]-p[1]), b = Math.hypot(next[0]-p[0],next[1]-p[1]);
        const radius = Math.min(tab?8:16,a/2,b/2);
        return {p, before:p.map((v,j) => v+(prev[j]-v)*radius/a), after:p.map((v,j) => v+(next[j]-v)*radius/b)};
      });
      const pair = p => p.map(n => Number(n.toFixed(3))).join(' ');
      loops.push(`M${pair(round[0].after)} ` + round.slice(1).concat(round[0]).map(c => `L${pair(c.before)} Q${pair(c.p)} ${pair(c.after)}`).join(' ') + ' Z');
    }
    return loops;
  }
  function reconcile(previous, next, ids) {
    const wanted = new Set(instances({ ...next, board: { cells: {} } }, ids).map(i => i.key));
    const placed = cells(previous, ids);
    for (const old of instances(previous, ids)) if (old.groupId && !wanted.has(old.key)) {
      const independent = key(null, old.accountId);
      if (!Object.hasOwn(placed, independent)) placed[independent] = placed[old.key];
      delete placed[old.key];
    }
    for (const item of instances({ ...next, board: { cells: {} } }, ids)) if (item.groupId && !Object.hasOwn(placed, item.key)) {
      const independent = key(null, item.accountId);
      if (Object.hasOwn(placed, independent)) { placed[item.key] = placed[independent]; delete placed[independent]; }
    }
    return cells({ ...next, board: { cells: placed } }, ids);
  }
  const api = { key, instances, cells, edges, contours, reconcile };
  if (typeof module !== 'undefined') module.exports = api;
  else window.AgentLimitsBoard = api;
})();
