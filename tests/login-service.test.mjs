import {test} from 'node:test';
import {mkdtemp, readdir} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
const {createProxyService}=await import(pathToFileURL(resolve(process.env.PROXY_TEST_PLUGIN||'.','service/proxy-service.mjs')));
test('worker refuses incomplete credentials before browser or account creation',async()=>{
 const dataDir=await mkdtemp(resolve('.artifacts/login-test-'));
 const p=createProxyService({dataDir,home:dataDir,install:join(process.env.LOCALAPPDATA,'hermes'),known:()=>false});
 const route={scheme:'socks5',host:'127.0.0.1',port:1234,username:'foo',password:''};
 let opened=false;
 const state=await p.login({tag:'Hermes-'+randomUUID(),direct:false,route},()=>opened=true);
 assert.equal(state,'invalid');
 assert.equal(opened,false);
 assert.equal((await readdir(dataDir)).includes('auth.json'),false);
});
