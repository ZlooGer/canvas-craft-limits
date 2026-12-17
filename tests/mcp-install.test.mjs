import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdir,mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir,homedir} from 'node:os';
import {join,resolve} from 'node:path';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {once} from 'node:events';
import {orchestrator} from '../service/orchestrator.mjs';

const deps=join(homedir(),'.cache','codex-runtimes','codex-primary-runtime','dependencies');
const paths={
  companion:resolve('codex/agent_limits_mcp.py'), adapter:resolve('service/persistent-mcp.mjs'),
  python:join(deps,'python','python.exe'),node:join(deps,'node','bin','node.exe'),
};
async function fixture(t){
  const root=await mkdtemp(join(tmpdir(),'limits-mcp-'));
  t.after(()=>rm(root,{recursive:true,force:true,maxRetries:3}));
  return root;
}

for(const [part,expected] of [['companion',/MCP/],['adapter',/MCP/],['node',/Node/],['python',/Python/]]) {
  test('missing '+part+' stops the CLI before sessions.create',async t=>{
    const data=await fixture(t);
    const config=join(data,'config.toml');
    await writeFile(config,'# existing Desktop configuration');
    let calls=0;
    const cli=orchestrator({data,host:async()=>{calls++},routes:{runtime:async()=>'python.exe'},
      executable:async()=>'codex.exe',mcp:{...paths,[part]:join(data,'missing')}});
    await assert.rejects(cli.launch({cwd:data,lead:{},members:[]}),e=>expected.test(e.public));
    assert.equal(calls,0);
    assert.equal(await readFile(config,'utf8'),'# existing Desktop configuration');
  });
}

for (const mode of ['Desktop','CLI']) test(mode+' stdio: complete tool list and disconnected project', {timeout:20000},async t=>{
  const root=await fixture(t);
  const session=randomUUID();
  const args=['-I','-B',paths.companion];
  if(mode==='CLI')args.push('--cli',session);
  const cwd=join(root,'Проверка');
  await mkdir(cwd);
  const env={...process.env,APPDATA:join(root,'roaming'),LOCALAPPDATA:join(root,'local'),
    CODEX_HOME:join(root,'codex'),HERMES_HOME:join(root,'hermes')};
  const child=spawn(paths.python,args,{env,cwd,windowsHide:true,stdio:['pipe','pipe','inherit']});
  const exit=once(child,'exit');
  t.after(()=>{if(child.exitCode===null)child.kill()});
  const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]();
  let id=0;
  async function rpc(method,params={}){
    child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:++id,method,params})+'\n');
    const reply=JSON.parse((await lines.next()).value);
    assert.equal(reply.id,id);
    assert.equal(reply.error,undefined);
    return reply.result;
  }
  const init=await rpc('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'Тест',version:'1'}});
  assert.equal(init.serverInfo.version,JSON.parse(await readFile('canvastty.plugin.json','utf8')).version);
  child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
  const {tools}=await rpc('tools/list');
  assert.equal(tools.length,12);
  for(const [name,field] of [['persistent_apply','reviews'],['persistent_inspect','full']]){
    assert.ok(tools.find(t=>t.name===name)?.inputSchema.properties[field]);
  }
  const reply=await rpc('tools/call',{name:'persistent_status',arguments:{}});
  assert.equal(JSON.parse(reply.content[0].text).state,'DISABLED');
  child.stdin.end();
  assert.equal((await exit)[0],0);
});
