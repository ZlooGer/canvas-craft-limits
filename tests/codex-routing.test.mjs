import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, writeFile, rm} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {createServer} from 'node:http';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {createCodexPool} from '../service/codex.mjs';
import {createProxyService} from '../service/proxy-service.mjs';

test('installed app-server reads local fixture identity, then uses the shared Windows route for limits',
  {skip: process.platform!=='win32' || !process.env.PROXY_TEST_PYTHON},async t=>{
  const dir=await mkdtemp(resolve('.artifacts/route-'));
  t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:250}));
  const seen=[];
  const server=createServer();
  server.on('connect',(req,socket)=>{
    seen.push(req.url);
    socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>server.close());
  const routes=createProxyService({dataDir:dir,install:join(process.env.LOCALAPPDATA,'hermes'),home:dir,known:()=>true});
  const email='local@example.invalid', accountId='abc123';
  const claims={email,exp:Math.floor(Date.now()/1000)+3600,sub:'fixture',iss:'https://example.invalid',
    'https://api.openai.com/auth':{chatgpt_account_id:'fixture',chatgpt_plan_type:'plus'}};
  const token='e30.'+Buffer.from(JSON.stringify(claims)).toString('base64url')+'.ZmFrZQ';
  const fake={auth_mode:'chatgpt',tokens:{access_token:token,id_token:token,refresh_token:'fixture',account_id:'fixture'},
    last_refresh:new Date().toISOString(),credential_pool:{'openai-codex':[{auth_type:'oauth',id:accountId,access_token:token}]}};
  await writeFile(join(dir,'auth.json'),JSON.stringify(fake));
  await writeFile(join(dir,'config.toml'),'cli_auth_credentials_store = "file"\nchatgpt_base_url="https://codex-limits.invalid/backend-api"\n');
  const saved=await routes.call('proxy.set',{accountId,revision:null,route:{scheme:'http',host:'127.0.0.1',
    port:server.address().port,username:'',password:''}});
  assert.equal((await routes.route(email)).revision,saved.revision);
  assert.equal(await routes.emailFor(createHash('sha256').update(email).digest('hex')),email);
  const pool=createCodexPool({root:join(dir,'profiles'),defaultHome:dir,routes});
  const [result]=(await pool.refresh()).accounts;
  assert.equal(result.email,email);
  assert.equal(result.routeTag,saved.revision.slice(0,8));
  assert.equal(result.status,'UNKNOWN');
  assert.ok(seen.includes('codex-limits.invalid:443'));
});
