/** Run from an unpacked Windows distribution. Never use live profile data as test fixtures. */
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdir,readFile,stat} from 'node:fs/promises';
import {join,resolve,delimiter} from 'node:path';
import {homedir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {createProxyService} from '../service/proxy-service.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));
process.chdir(root);
const manifest=JSON.parse(await readFile('canvastty.plugin.json','utf8'));
const entries=[...manifest.contributions,...manifest.services].map(item=>item.entry);
for(const path of [...entries,'codex/agent_limits_mcp.py','service/persistent-mcp.mjs','codex/config.example.toml']){
  assert.ok((await stat(path)).isFile(),path);
}
const work=resolve('.artifacts');
await mkdir(work,{recursive:true});
const env={...process.env,TEST_BROWSER:process.env.TEST_BROWSER||'msedge',
  GIT_CONFIG_GLOBAL:'NUL',GIT_CONFIG_NOSYSTEM:'1',
  PYTHONDONTWRITEBYTECODE:'1',HERMES_DISABLE_LAZY_INSTALLS:'1',
  CODEX_HOME:join(work,'test-codex'),HERMES_HOME:join(work,'test-hermes')};
delete env.PROXY_TEST_PLUGIN;
env.NODE_PATH=[env.NODE_PATH,join(homedir(),'.cache','codex-runtimes','codex-primary-runtime','dependencies','node','node_modules')]
  .filter(Boolean).join(delimiter);
function run(executable,args){
  const result=spawnSync(executable,args,{env,windowsHide:true,encoding:'utf8',timeout:240000,maxBuffer:8*1024*1024});
  if(result.error)throw result.error;
  if(result.status!==0){
    process.stdout.write(result.stdout);
    process.stderr.write(result.stderr);
    throw Error('Release verification failed for '+args.join(' '));
  }
  return result.stdout;
}
function suite(label,files,minimum){
  const args=['--test','--test-reporter=tap','--test-concurrency=2',...files.map(f=>'tests/'+f)];
  const output=run(process.execPath,args);
  const passed=Number(output.match(/^# pass (\d+)/m)?.[1]);
  assert.ok(passed>=minimum && /^# skipped 0$/m.test(output) && /^# todo 0$/m.test(output),label+' incomplete');
  console.log(label,passed,'passed');
}
suite('PR #5',[
  'persistent.test.mjs','remove-profile.test.mjs','login-service.test.mjs','stages.test.mjs',
  'relay-safety.test.mjs','i18n.test.cjs','background-sandbox.test.cjs','login-sandbox.test.cjs',
  'card-delete.test.cjs','login-ui.test.cjs'
],74);
suite('Team',['team.test.mjs','team-pipe.test.mjs','coordinator-regressions.test.mjs'],12);
suite('Installation and recovery',[
  'placement-regressions.test.mjs','mcp-install.test.mjs','journal-reopen.test.cjs','hermes-remove.test.mjs'
],13);
const python=await createProxyService({dataDir:work,install:join(env.LOCALAPPDATA,'hermes'),
  home:env.HERMES_HOME,known:()=>false}).runtime();
for(const script of ['tests/test_login.py','tests/test_reauth.py']){
  process.stdout.write(run(python,['-I','-B',script]));
}
console.log('Verified Agent Limits',manifest.version);
