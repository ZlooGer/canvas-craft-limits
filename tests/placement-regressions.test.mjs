import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, writeFile, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {createCodexPool} from '../service/codex.mjs';
import board from '../widget/board.js';

async function fixture(t, ids) {
  const root = await mkdtemp(join(tmpdir(), 'placement-'));
  t.after(() => rm(root, {recursive:true, force:true}));
  const defaultHome = join(root, 'home');
  await mkdir(defaultHome);
  let logouts = 0;
  const pool = () => createCodexPool({root, defaultHome,
    logout:async()=>{logouts++}, probe:async()=>({status:'SIGNED_OUT'})});
  const file = join(root, 'groups.json');
  const placements = groups => groups.map(id => board.key(id, 'default')).sort((a,b) => a.localeCompare(b));
  const setup = async groups => writeFile(file, JSON.stringify({
    selected:null,
    groups:groups.filter(Boolean).map(id => ({
      id, name:id, accountIds:['default'], active:'default',
      workers:{default:{mode:'codex',role:'tests',enabled:true}}
    })),
    board:{cells:Object.fromEntries(placements(groups).map((key,i) => [key,i]))}
  }));
  await setup(ids);
  return {pool, setup, placements, logouts:()=>logouts, read:async()=>JSON.parse(await readFile(file))};
}

for (const [label, ids] of [
  ['two groups', [randomUUID(),randomUUID()]],
  ['group and free card', [randomUUID(),null]],
  ['free card and group', [null,randomUUID()]],
]) test('drop the selected placement only, then remove the last profile: '+label, async t => {
  const f = await fixture(t,ids);
  const params = {accountId:'default',confirmed:true,groupId:ids[0],expectedPlacements:f.placements(ids)};
  const first = f.pool();
  await assert.rejects(first.dispatch('profile.remove',params));
  await first.dispatch('group.dropCard',params);
  assert.equal(f.logouts(),0);
  const reopened = f.pool();
  const saved = await reopened.dispatch('group.get');
  const remaining = f.placements([ids[1]]);
  assert.deepEqual(board.instances(saved,['default']).map(item=>item.key),remaining);
  assert.equal((await reopened.get()).accounts.length,1);
  await assert.rejects(reopened.dispatch('group.dropCard',params));
  await assert.rejects(reopened.dispatch('profile.remove',params));
  assert.equal(f.logouts(),0);
  await reopened.dispatch('profile.remove',{...params,groupId:ids[1],expectedPlacements:remaining});
  assert.equal(f.logouts(),1);
  assert.deepEqual((await f.pool().get()).accounts,[]);
  const final = await f.read();
  assert.deepEqual(final.board.cells,{});
  for (const group of final.groups) {
    assert.deepEqual(group.accountIds,[]);
    assert.equal(group.active,null);
    assert.deepEqual(group.workers,{});
  }
});

test('reject a stale confirmation when the second placement changes but the count stays the same', async t => {
  const ids = [randomUUID(),randomUUID()];
  const f = await fixture(t,ids);
  const pool = f.pool();
  await pool.dispatch('group.get');
  await f.setup([ids[0],null]);
  const before = await f.read();
  await assert.rejects(pool.dispatch('group.dropCard',{
    accountId:'default',confirmed:true,groupId:ids[0],expectedPlacements:f.placements(ids)
  }));
  assert.deepEqual(await f.read(),before);
  assert.equal(f.logouts(),0);
});

test('moving the last profile to a different group invalidates the logout confirmation', async t => {
  const ids = [randomUUID()];
  const f = await fixture(t,ids);
  await f.setup([randomUUID()]);
  await assert.rejects(f.pool().dispatch('profile.remove',{
    accountId:'default',confirmed:true,groupId:ids[0],expectedPlacements:f.placements(ids)
  }));
  assert.equal(f.logouts(),0);
});
