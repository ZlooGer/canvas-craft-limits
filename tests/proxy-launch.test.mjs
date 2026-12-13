import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {join,resolve} from 'node:path';
import {readFile,writeFile,mkdir,mkdtemp} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {promisify} from 'node:util';
import {execFile} from 'node:child_process';
import {createServer} from 'node:net';
const load=name=>import(pathToFileURL(resolve(process.env.PROXY_TEST_PLUGIN||'.','service',name+'.mjs')));
const {createProxyService}=await load('proxy-service');
const {createHermesLaunch}=await load('hermes-launch');
test('real launch helper and proxy service share one route without copying secrets',async()=>{
 const dataDir=await mkdtemp(resolve('.artifacts/launch-'));
 const install=join(process.env.LOCALAPPDATA,'hermes');
 const group={name:'fixture',accountIds:['aaa111'],id:randomUUID(),active:null};
 const home=join(dataDir,'fixture-home');await mkdir(home);
 const authority=join(home,'auth.json');
 const payload={'https://api.openai.com/auth':{chatgpt_account_id:'fictional'},sub:'X',iss:'fixture',exp:Math.floor(Date.now()/1000)+3600};
 const access_token='fixture.'+Buffer.from(JSON.stringify(payload)).toString('base64url')+'.fixture';
 await writeFile(authority,JSON.stringify({credential_pool:{'openai-codex':[{id:'aaa111',access_token,auth_type:'oauth'}]}}));
 const svc=createProxyService({dataDir,install,home,known:id=>id==='aaa111'});
 const root=join(dataDir,'hermes-launches');
 const config={root,authority,groups:{get:async()=>({groups:[group]})},executable:join(install,'bin/hermes.exe')};
 const launcher=createHermesLaunch(config);
 const sessionId=randomUUID();
 const {ref}=await launcher.environment('prepare',{kind:'hermes-group',provider:'hermes',options:{groupId:group.id},sessionId,cwd:home});
 const pack=join(root,'runs',ref.launchId,'plugins/model-providers/agent-limits');
 const record=JSON.parse(await readFile(join(pack,'binding.json'),'utf8'));
 assert.equal(record.proxy_store,dataDir);
 assert.ok(!(await readFile(join(pack,'binding.json'),'utf8')).includes(access_token));
 const claims=[];
 const server=createServer(socket=>{
   socket.once('data',data=>{
     claims.push(data.toString('utf8'));
     socket.end('HTTP/1.1 407 Proxy Authentication Required\r\nContent-Length: 0\r\n\r\n');
   });
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 try{
   const route={scheme:'http',host:'127.0.0.1',port:server.address().port,username:'fixture',password:'fake-password'};
   await assert.rejects(svc.call('proxy.set',{accountId:'bbb222',revision:null,route}));
   const value=await svc.call('proxy.set',{accountId:'aaa111',revision:null,route});
   assert.equal(value.configured,true);
   assert.ok(!JSON.stringify(value).includes(route.password));
   assert.deepEqual(await svc.call('proxy.test',{accountId:'aaa111',revision:value.revision}),{error:'unreachable'});
   assert.equal(claims.length,1);const rows=await svc.usage();assert.equal(claims.length,2);
   assert.equal(rows[0].proxyIssue,true);
   const python=process.env.PROXY_TEST_PYTHON;
   const source=[
    "import sys,types,json,pathlib,httpx,socket",
    "pkg=types.ModuleType('fixture');pkg.__path__=[sys.argv[1]];sys.modules['fixture']=pkg",
    "from fixture.authority import Authority;from fixture.renewal import Renewal",
    "from fixture.proxy_rules import ProxyBook",
    "from fixture.guarded_client import BoundTransport,BoundRefusal,BASE",
    "v=json.loads((pathlib.Path(sys.argv[1])/'binding.json').read_text('utf8'))",
    "auth=Authority.restore(v['principal_binding'])",
    "with httpx.Client(transport=BoundTransport(Renewal(auth,pathlib.Path(v['refresh_state'])),routes=ProxyBook(v['proxy_store'])),trust_env=False) as c:",
    " try:c.post(BASE+'/responses',json={})",
    " except BoundRefusal as e:assert 'No available route' in str(e)",
    " else:raise AssertionError()"
   ].join('\n');
   await promisify(execFile)(python,['-I','-B','-c',source,pack],{timeout:15000,windowsHide:true});
   assert.equal(claims.length,3);
   for(const line of claims){
    assert.ok(line.startsWith('CONNECT chatgpt.com:443 '));
    assert.ok(!line.includes(access_token));
   }
 }finally{server.close();}
});
