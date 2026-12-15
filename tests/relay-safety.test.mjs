import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, writeFile, readFile, rm} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {randomUUID, createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {createRelay} from '../service/relay.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
async function fixture(t, staged, count = 2) {
  const folder = await mkdtemp(resolve('.artifacts/relay-safety-'));
  t.after(() => rm(folder, {recursive:true, force:true}));
  const cwd = join(folder, 'work'), root = join(folder, 'state');
  const git = (...args) => execFileSync('git', args, {cwd:folder, windowsHide:true, encoding:'utf8'}).trim();
  git('init', '-q', cwd);
  git('-C', cwd, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'base', '--allow-empty');
  const gitHead = git('-C', cwd, 'rev-parse', 'HEAD');
  const progress = Buffer.from('synthetic completed stage\n');
  await writeFile(join(cwd, 'progress.txt'), progress);
  const groupId = randomUUID(), sessions = [], calls = [];
  const accounts = Array.from({length:count}, (_, i) => ({id:randomUUID(), number:i+1, status:'READY', fiveHour:0, weekly:0}));
  let now = 0;
  const host = async (method, params) => {
    calls.push({method, params});
    if (method === 'sessions.list') return {sessions};
    if (method === 'sessions.reserveProject') return {reserved:true};
    if (method === 'sessions.releaseProject') return {released:true};
    if (method === 'sessions.create') {
      assert.ok(sessions.every(s => s.exitCode !== null));
      const id = randomUUID();
      sessions.push({id, cwd, owned:true, provider:'codex', exitCode:null});
      return {sessionId:id};
    }
    if (method === 'sessions.send') return {sent:true};
    if (method === 'sessions.pause') {
      sessions.find(s => s.id === params.sessionId).exitCode = 0;
      return {stopped:true};
    }
    throw Error('Unexpected host operation: ' + method);
  };
  const options = {root, host, now:() => now, inventory:async () => ({accounts, freshForMs:2000}),
    groups:async () => ({groups:[{id:groupId, accountIds:accounts.map(a => a.id)}]})};
  const relay = createRelay(options);
  let task = await relay.start({cwd, title:'fixture', task:'synthetic task', requirements:'offline only', groupId,
    ...(staged ? {stages:accounts.map(a => ({accountId:a.id, goal:'stage '+a.number}))} : {})});
  const file = kind => join(cwd, '.agent-limits', task.id, kind + (staged ? '-'+task.nonce : '') + '.json');
  const tick = async () => {await relay.tick(); [task] = await relay.get(); return task;};
  async function ack() {
    const previousSha256 = task.previous ? hash(await readFile(join(cwd, '.agent-limits', task.id, 'checkpoint-'+task.previous.nonce+'.json'))) : null;
    await writeFile(file('ack'), JSON.stringify({briefSha256:hash(await readFile(file('brief'))), previousSha256}));
    return tick();
  }
  async function checkpoint(outcome = 'done') {
    await writeFile(file('checkpoint'), JSON.stringify({taskId:task.id, sessionId:task.sessionId, nonce:task.nonce, gitHead,
      summary:'completed fixture work', unfinished:'remaining fixture work', next:'continue remaining only',
      files:[{path:'progress.txt', sha256:hash(progress)}], checks:[],
      ...(staged ? {steps:1, alignment:'matches fixture goal', outcome} : {})}));
  }
  return {relay, options, accounts, calls, ack, checkpoint, tick, file, root, get task() {return task;},
    setNow:value => {now = value;}, count:method => calls.filter(c => c.method === method).length};
}

for (const staged of [false, true]) for (const offset of [-1, 0, 1]) for (const count of staged ? [1, 2] : [2]) {
  test(`${staged ? 'staged' : 'legacy'} checkpoint deadline ${offset}, ${count} accounts`, async t => {
    const f = await fixture(t, staged, count);
    if (staged) await f.ack();
    else {f.accounts[0].fiveHour = 95; await f.tick();}
    await f.checkpoint();
    f.setNow(f.task.deadline + offset);
    const task = await f.tick();
    if (offset < 0) {
      assert.equal(task.phase, staged ? count === 1 ? 'completed' : 'reading' : 'running');
      assert.equal(f.count('sessions.pause'), 1);
    } else {
      assert.equal(task.phase, 'blocked');
      assert.equal(task.code, 'CHECKPOINT_TIMEOUT');
      assert.equal(f.count('sessions.create'), 1);
      assert.equal(f.count('sessions.pause'), 0);
      assert.equal(f.count('sessions.releaseProject'), 0);
      assert.ok(!task.history.some(e => e.code === 'COMPLETED'));
      await f.tick();
      assert.equal(f.count('sessions.create'), 1);
    }
  });
}

for (const window of ['fiveHour', 'weekly']) for (const outcome of [null, 'continue', 'done']) {
  test(`staged exhausted ${window}, checkpoint ${outcome}: preserve progress without unverified handoff`, async t => {
    const f = await fixture(t, true, 3);
    await f.ack();
    await f.checkpoint('done');
    await f.tick();
    await f.ack();
    const before = structuredClone(f.task);
    const priorBytes = await readFile(join(before.cwd, '.agent-limits', before.id, 'checkpoint-'+before.previous.nonce+'.json'));
    if (outcome) await f.checkpoint(outcome);
    f.accounts[1][window] = 100;
    f.accounts[1].status = 'LIMITED';
    const task = await f.tick();
    assert.deepEqual(task.used.slice(0, 2), before.used);
    assert.equal(await readFile(join(before.cwd, 'progress.txt'), 'utf8'), 'synthetic completed stage\n');
    assert.deepEqual(await readFile(join(before.cwd, '.agent-limits', before.id, 'checkpoint-'+before.previous.nonce+'.json')), priorBytes);
    assert.ok(task.history.some(e => e.code === 'STAGE_RUNNING' && e.number === 1));
    if (outcome === 'done') {
      assert.equal(task.phase, 'reading');
      assert.equal(task.number, 3);
      assert.equal(task.previous.nonce, before.nonce);
      await f.ack();
      assert.equal(f.task.number, 3);
      const prompts = f.calls.filter(c => c.method === 'sessions.send').map(c => c.params.text);
      assert.ok(prompts.at(-1).includes('stage 3'));
    } else {
      assert.equal(task.phase, 'blocked');
      assert.equal(task.code, 'QUOTA_EXHAUSTED');
      assert.equal(f.count('sessions.create'), 2);
      assert.equal(f.count('sessions.send'), 4);
      assert.equal(task.previous.nonce, outcome ? before.nonce : before.previous.nonce);
      const saved = JSON.parse(await readFile(join(f.root, 'tasks.json'), 'utf8'))[0];
      assert.deepEqual(saved, JSON.parse(JSON.stringify(task)));
      const restored = createRelay(f.options);
      await restored.tick();
      assert.equal((await restored.get())[0].code, 'QUOTA_EXHAUSTED');
      assert.equal(f.count('sessions.create'), 2);
    }
  });
}

test('exhausted stage with invalid checkpoint never starts a successor', async t => {
  const f = await fixture(t, true);
  await f.ack();
  await f.checkpoint();
  await writeFile(join(f.task.cwd, 'progress.txt'), 'unreported fixture change');
  f.accounts[0].fiveHour = 100;
  f.accounts[0].status = 'LIMITED';
  const task = await f.tick();
  assert.equal(task.code, 'INVALID_CHECKPOINT');
  assert.equal(f.count('sessions.create'), 1);
  assert.equal(f.count('sessions.pause'), 0);
});

test('exhausted stage waiting for ack never sends work permission', async t => {
  const f = await fixture(t, true);
  f.accounts[0].weekly = 100;
  f.accounts[0].status = 'LIMITED';
  assert.equal((await f.ack()).code, 'QUOTA_EXHAUSTED');
  assert.equal(f.count('sessions.send'), 1);
  assert.equal(f.count('sessions.create'), 1);
});

for (const window of ['fiveHour', 'weekly']) {
  test(`legacy exhausted ${window} hands off only verified progress`, async t => {
    const f = await fixture(t, false);
    f.accounts[0][window] = 100;
    f.accounts[0].status = 'LIMITED';
    assert.equal((await f.tick()).phase, 'checkpoint');
    assert.equal(f.count('sessions.create'), 1);
    await f.checkpoint();
    assert.equal((await f.tick()).number, 2);
    assert.equal(await readFile(join(f.task.cwd, 'progress.txt'), 'utf8'), 'synthetic completed stage\n');
    assert.match(f.calls.filter(c => c.method === 'sessions.send').at(-1).params.text, /Не повторяй завершённое/);
  });
}

test('quota and unavailable account reasons explain safe manual continuation', async () => {
  const source = await readFile(new URL('../widget/widget.js', import.meta.url), 'utf8');
  const definition = source.match(/const relayReasons = (\{[\s\S]*?\n\});/)[1];
  const reasons = Function('t', 'return ('+definition+')')(s => s);
  for (const code of ['QUOTA_EXHAUSTED', 'ACCOUNT_UNAVAILABLE']) {
    assert.equal(typeof reasons[code], 'string', code);
    assert.match(reasons[code], /контрольн/);
    assert.match(reasons[code], /продолж/);
    assert.match(reasons[code], /не повтор/i);
  }
  assert.match(reasons.QUOTA_EXHAUSTED, /квот|лимит/);
  assert.match(reasons.QUOTA_EXHAUSTED, /сброс/);
});
