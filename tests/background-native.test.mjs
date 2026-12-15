import {test} from 'node:test';
import {createServer} from 'node:http';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';
import {command,runCLI} from '../service/background-cli.mjs';

test('Codex exec inside job, disposable CODEX_HOME, local responses only',{skip:!process.env.BG_TEST_CODEX},async t=>{
  const cwd=await mkdtemp(resolve('.artifacts/native-'));
  const home=await mkdtemp(resolve('.artifacts/home-'));
  t.after(async()=>{for(const path of [cwd,home])await rm(path,{recursive:true,force:true,maxRetries:3})});
  execFileSync('git',['-C',cwd,'init','-q'],{windowsHide:true});
  const result='Проверено локально\nDONE 123';
  let hit=0,model;
  const server=createServer((req,res)=>{
    let body='';
    req.on('data',chunk=>body+=chunk);
    req.on('end',()=>{if(body)model=JSON.parse(body).model});
    if(req.method!=='POST'||!req.url.includes('responses')){res.writeHead(404);res.end();return}
    hit++;
    res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache'});
    const item={id:'msg_1',type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:result,annotations:[]}]};
    const response={id:'resp_1',object:'response',created_at:1700000000,model:'fixture',status:'completed',output:[item],usage:{input_tokens:1,output_tokens:1,total_tokens:2}};
    for(const row of [{type:'response.created',response:{...response,status:'in_progress',output:[]}},
      {type:'response.output_item.added',item:{...item,content:[],status:'in_progress'},output_index:0},
      {type:'response.output_text.delta',item_id:item.id,output_index:0,content_index:0,delta:result},
      {type:'response.output_item.done',item,output_index:0},{type:'response.completed',response}]){
      res.write('event: '+row.type+'\ndata: '+JSON.stringify(row)+'\n\n');
    }
    res.end();
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  t.after(()=>server.close());
  await writeFile(join(home,'config.toml'),[
    'model_provider="fixture"','model="gpt-5.4"','[model_providers.fixture]','name="Local fixture"','experimental_bearer_token="dummy"',
    'base_url="http://127.0.0.1:'+server.address().port+'/v1"','wire_api="responses"','request_max_retries=0','stream_max_retries=0'
  ].join('\n'));
  const output=[];
  const answer=await runCLI({cwd,home,cmd:command(process.env.BG_TEST_CODEX,'codex',false,'gpt-6.1-sol'),python:process.env.PROXY_TEST_PYTHON,
    provider:'codex',signal:AbortSignal.timeout(60000),emit:(k,s)=>output.push(s),prompt:'Offline fixture.'});
  assert.equal(hit,1);assert.equal(model,'gpt-6.1-sol');assert.equal(answer,result);assert.match(output.join(''),/Проверено/);
});
test('Codex job uses the selected local proxy and stops on a stale revision',{skip:!process.env.BG_TEST_CODEX},async t=>{
  const dir=await mkdtemp(resolve('.artifacts/route-'));
  t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:3}));
  const home=join(dir,'profile'),cwd=join(dir,'repo');
  const {mkdir}=await import('node:fs/promises');
  await mkdir(home);await mkdir(cwd);
  execFileSync('git',['-C',cwd,'init','-q'],{windowsHide:true});
  const targets=[];
  const server=createServer();
  server.on('connect',(req,socket)=>{
    targets.push(req.url);socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>server.close());
  const python=process.env.PROXY_TEST_PYTHON;
  const revision=execFileSync(python,['-I','-B','-c',[
    'import sys','sys.path.insert(0,sys.argv[1])','from proxy_rules import ProxyBook',
    'r=dict(scheme="http",host="127.0.0.1",port=int(sys.argv[3]),username="demo",password="demo")',
    'print(ProxyBook(sys.argv[2]).change("aabbcc",None,r)["revision"])'
  ].join(';'),resolve('hermes-provider'),dir,String(server.address().port)],{windowsHide:true,encoding:'utf8'}).trim();
  await writeFile(join(home,'config.toml'),[
    'model_provider="fixture"','model="fixture"','[model_providers.fixture]','name="Local fixture"','experimental_bearer_token="dummy"',
    'base_url="https://bg-test.invalid/v1"','wire_api="responses"','request_max_retries=0','stream_max_retries=0'
  ].join('\n'));
  const invoke=rev=>runCLI({cwd,home,cmd:command(process.env.BG_TEST_CODEX,'codex',false),python,
    provider:'codex',route:{root:dir,id:'aabbcc',revision:rev},signal:AbortSignal.timeout(16000),emit:()=>{},prompt:'Offline fixture.'});
  await assert.rejects(invoke('stale'),/PROXY/);assert.equal(targets.length,0);
  await assert.rejects(invoke(revision),/PROXY/);
  assert.ok(targets.includes('bg-test.invalid:443'));
});
