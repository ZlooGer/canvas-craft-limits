import {test} from 'node:test';
import {mkdtemp,readFile,writeFile,rm,symlink,unlink,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomBytes} from 'node:crypto';
import assert from 'node:assert/strict';
import {createHermesReader} from '../service/hermes.mjs';

test('installed Hermes auth remove removes only the requested synthetic credential',async t=>{
  const root=await mkdtemp(join(tmpdir(),'limits-hermes-remove-'));

  const cli=createHermesReader(root);
  // Borrow the installed dependency environment only. The profile and auth store stay disposable.
  const installs=join(process.env.LOCALAPPDATA,'hermes','installs');
  if (await stat(installs).then(s=>s.isDirectory(),()=>false)) {
    const link=join(root,'installs');
    await symlink(installs,link,'junction');
    t.after(()=>unlink(link));
  }
  t.after(()=>rm(root,{recursive:true,force:true,maxRetries:3}));
  // The test runner isolates this file in a child process.
  const original=process.env;
  process.env={...original,HOME:root,USERPROFILE:root,CODEX_HOME:join(root,'codex'),HERMES_DISABLE_LAZY_INSTALLS:'1'};
  t.after(()=>{process.env=original});
  for(const name of Object.keys(process.env))if(/(?:AUTH_TOKEN|API_KEY|ACCESS_TOKEN|REFRESH_TOKEN)$/.test(name))delete process.env[name];
  const file=join(root,'auth.json');
  const ids=[randomBytes(6).toString('hex'),randomBytes(6).toString('hex')];
  const entries=ids.map((id,i)=>({id,label:'fixture-'+i,auth_type:'oauth',source:'manual',priority:i,
    access_token:'synthetic-'+i,refresh_token:'mock-'+i}));
  await writeFile(file,JSON.stringify({credential_pool:{'openai-codex':entries}}),{flag:'wx'});
  const list=async()=>[...(await cli.order()).keys()];
  // Do not invoke removal unless this CLI sees exactly the two random fixture IDs.
  const before=await list();
  assert.ok(before.length===2 && ids.every(id=>before.includes(id)),'Hermes did not load the isolated fixture');
  await cli.remove(ids[0]);
  assert.deepEqual(await list(),ids.slice(1));
  assert.deepEqual(JSON.parse(await readFile(file,'utf8')).credential_pool['openai-codex'].map(r=>r.id),ids.slice(1));
});
