import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {createTasks} from '../service/tasks.mjs';
import {createCoordinator} from '../service/coordinator.mjs';
import {coordinatorEndpoint} from '../service/coordinator-ticket.mjs';

const uuid = () => randomUUID();
const groupState = (...groups) => ({get: async () => ({groups})});
const group = (id, accountId) => ({id, name: id, accountIds: [accountId], allowNewTasks: true});

async function taskFixture() {
  const root = await mkdtemp(join(tmpdir(), 'agent-limits-regression-'));
  const groups = groupState(group(uuid(), 'account-a'), group(uuid(), 'account-b'));
  const file = join(root, 'tasks.json');
  const tasks = createTasks({file, groups});
  return {root, groups, tasks};
}

test('task approval refuses a coordinator session from another group', async () => {
  const {tasks, groups} = await taskFixture();
  const state = await groups.get();
  const sessionA = uuid(), sessionB = uuid();
  await tasks.register({sessionId: sessionA, groupId: state.groups[0].id});
  await tasks.register({sessionId: sessionB, groupId: state.groups[1].id});
  await assert.rejects(tasks.owner('task.approve', {
    taskId: 'cross-group', sessionId: sessionB, groupId: state.groups[0].id,
    prompt: 'do work', cwd: process.cwd()
  }));
  const accepted = await tasks.owner('task.approve', {
    taskId: 'same-group', sessionId: sessionB, groupId: state.groups[1].id,
    prompt: 'do work', cwd: process.cwd()
  });
  assert.equal(accepted.groupId, state.groups[1].id);
});

test('coordinator snapshot excludes stopped, exited and unknown sessions', async () => {
  const {root, tasks, groups} = await taskFixture();
  const groupId = (await groups.get()).groups[0].id;
  const sessionId = uuid();
  await tasks.register({sessionId, groupId});
  const launchId = uuid();
  const home = join(root, 'runs', launchId);
  await mkdir(join(root, 'sessions'), {recursive: true});
  await mkdir(home, {recursive: true});
  await writeFile(join(root, 'sessions', `${sessionId}.json`), JSON.stringify({launchId}));
  await writeFile(join(home, 'launch.json'), JSON.stringify({
    pluginCoordinator: true, sessionId, groupId, home,
    coordinatorEndpoint: coordinatorEndpoint(root), coordinatorToken: 'x'.repeat(64)
  }));
  const status = {id: sessionId, owned: true, exitCode: null, status: 'stopped'};
  const coordinator = createCoordinator({
    root, tasks, groups, launcher: {},
    host: async (method) => method === 'sessions.list' ? {sessions: [status]} : {},
  });
  assert.deepEqual((await coordinator.snapshot()).sessions, []);
  status.status = 'mystery';
  assert.deepEqual((await coordinator.snapshot()).sessions, []);
  status.status = 'idle';
  assert.equal((await coordinator.snapshot()).sessions.length, 1);
  coordinator.close();
});
