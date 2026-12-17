import {randomUUID} from 'node:crypto';
import {join,resolve} from 'node:path';
import {mkdir,realpath,writeFile,rename,stat} from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {homedir} from 'node:os';
import {atomic,read,check} from './persistent.mjs';

const pluginId='local.agent-limits', kind='codex-orchestrator';
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const same=(a,b)=>typeof a==='string'&&typeof b==='string'&&resolve(a).toLowerCase()===resolve(b).toLowerCase();
const unavailable='Сессия оркестратора недоступна. Запустите её из вкладки «Команда».';
const run = promisify(execFile);
const pluginRoot = fileURLToPath(new URL('../',import.meta.url));
const dependencies = join(homedir(),'.cache','codex-runtimes','codex-primary-runtime','dependencies');
const installed = {
  companion: join(pluginRoot,'codex','agent_limits_mcp.py'),
  adapter: join(pluginRoot,'service','persistent-mcp.mjs'),
  python: join(dependencies,'python','python.exe'),
  node: join(dependencies,'node','bin','node.exe'),
};

async function preflight({companion,adapter,python,node}) {
  const file = path => stat(path).then(info => info.isFile() && info.size > 0, () => false);
  check(await file(companion) && await file(adapter),
    'В плагине отсутствуют файлы MCP. Установите полный комплект с codex/agent_limits_mcp.py и service/persistent-mcp.mjs.');
  const options = {windowsHide:true, timeout:5000, maxBuffer:65536};
  const pythonError = 'Не удалось запустить Python для MCP. Проверьте python/python.exe в среде Codex по инструкции codex/README.md.';
  const nodeError = 'Не удалось запустить Node.js для MCP. Проверьте node/bin/node.exe в среде Codex по инструкции codex/README.md.';
  check(await file(python), pythonError);
  check(await file(node), nodeError);
  await Promise.all([
    run(python,['-I','-B','-c','import sys; compile(open(sys.argv[1],"rb").read(),sys.argv[1],"exec")',companion],options)
      .catch(()=>check(false,pythonError)),
    run(node,['--check',adapter],options).catch(()=>check(false,nodeError)),
  ]);
}

export function orchestrator({data,authority,host,routes,executable,mcp=installed}){
  const base=join(data,'persistent','cli'),tickets=new Map();
  const path=id=>{check(uuid.test(id),unavailable);return join(base,id)};
  async function launch({cwd,lead,members}){
    const ticketId=randomUUID(),ticket={cwd,lead,members};
    await routes.runtime().catch(()=>check(false,'Не найдено окружение Hermes для подключения ведущего.'));
    await executable().catch(()=>check(false,'Не найден исполняемый файл Codex CLI.'));
    await preflight(mcp);
    tickets.set(ticketId,ticket);
    // CanvasTTY acknowledges card creation before asking for environment.prepare.
    const expiry=setTimeout(()=>tickets.delete(ticketId),60000);expiry.unref();
    let step='Создание карточки';
    try{
      const answer=await host('sessions.create',{provider:'codex',profile:'normal',cwd,title:'Codex · Оркестратор',
        environment:{pluginId,kind,options:{ticketId}}});
      check(uuid.test(answer?.sessionId)&&(!ticket.sessionId||ticket.sessionId===answer.sessionId),unavailable);
      ticket.expected=answer.sessionId;
      step='Проверка карточки';
      const cards=await host('sessions.list',{ownedOnly:true});
      check(cards.sessions?.some(c=>c.id===answer.sessionId&&c.owned===true&&c.provider==='codex'&&same(c.cwd,cwd)),unavailable);
      return {created:true,sessionId:answer.sessionId,count:members.length};
    }catch(error){
      if(!ticket.expected)tickets.delete(ticketId);
      check(false,error.public||step+' · '+(error.hostProblem||'Нет ответа CanvasTTY. Проверьте карточки перед повтором.'));
    }
  }
  async function directory(dir,create=false){
    if(create)await mkdir(dir,{recursive:true});
    check(same(await realpath(dir),dir),unavailable);
  }
  async function prepare(p){
    const ticket=tickets.get(p.options?.ticketId);
    check(p.provider==='codex'&&ticket&&!ticket.sessionId&&(!ticket.expected||ticket.expected===p.sessionId)&&same(ticket.cwd,p.cwd),unavailable);
    const sessionId=p.sessionId,root=path(sessionId),home=join(root,'home');
    ticket.sessionId=sessionId;
    tickets.delete(p.options.ticketId);
    await directory(base,true);await mkdir(root);await directory(root);
    await mkdir(home);
    const {cwd,lead,members}=ticket;
    const saved={sessionId,key:randomUUID(),cwd,lead,members,authority};
    const {companion,python}=mcp;
    const config=[
      ...(lead.model?['model = '+JSON.stringify(lead.model)]:[]),
      '[windows]','sandbox = "unelevated"',
      '[mcp_servers.AgentLimits]','command = '+JSON.stringify(python),
      'args = '+JSON.stringify(['-I','-B',companion,'--cli',sessionId]),
      'required = true','startup_timeout_sec = 25','tool_timeout_sec = 7500',
      '[mcp_servers.AgentLimits.env]','CODEX_HOME = '+JSON.stringify(home),''
    ];
    await writeFile(join(home,'config.toml'),config.join('\n'),{flag:'wx'});
    await writeFile(join(home,'AGENTS.md'),[
      '# Team orchestration',
      'For this project the user selected this Codex as orchestrator. On project work check AgentLimits persistent_status first.',
      'Use persistent_open and persistent_delegate when independent work benefits from concurrency. Keep simple work local.',
      'Submit the batch in one persistent_delegate call. It waits and returns results. Never poll for progress. Use wait=false only if you have independent work, then persistent_status(wait=true) once.',
      'In functions.exec use // @exec: {"yield_time_ms":7500000} as the first line for waiting calls. If yielded, resume the same cell with a long wait.',
      'Choose the plan, implementation and team size for quality and speed. Own architecture, integration and final testing. Check resetLocal and dependencies. Allow automatic resumption when practical.',
      'For drafts inspect only pending files. Decide if persistent_handoff of a distinct remaining stage is faster. Never rotate accounts or replay a blocked request.',
      'Use results and stageRoot + files. Review only new changes and affected dependencies. No repeated full reads, images or whole-project tests per milestone. Confirm reviewed stages with persistent_apply reviews [{name,reviewId}]. Run final integration checks before persistent_finish.',
      'Respect explicit instructions to work alone. Never claim a job started without confirmation.'
    ].join('\n'),{flag:'wx'});
    await atomic(join(root,'binding.json'),saved);
    return {ref:{sessionId},label:'Codex · Оркестратор'};
  }
  async function handle(method,p){
    try{
      check(p.kind===kind,unavailable);
      if(method==='canvastty.environment.prepare')return await prepare(p);
      const id=p.sessionId,root=path(id),file=join(root,'binding.json'),home=join(root,'home');
      check(p.ref?.sessionId===id,unavailable);
      await directory(root);await directory(home);
      const saved=await read(file);
      check(saved.sessionId===id&&saved.lead.mode==='codex',unavailable);
      if(method==='canvastty.environment.release'){
        if(p.keepData===false)await rename(file,join(root,'closed.json'));
        return null;
      }
      if(method==='canvastty.environment.describe')return {label:'Codex · Оркестратор'};
      if(method==='canvastty.environment.resume')return {ok:true};
      if(method==='canvastty.environment.wrap'){
        check(p.provider==='codex'&&same(saved.cwd,p.cwd),unavailable);
        const helper=fileURLToPath(new URL('../hermes-provider/orchestrator.py',import.meta.url));
        const args=['-I','-B',helper,data,id,await executable()];
        if(p.args?.[0]==='resume'&&uuid.test(p.args[1]))args.push('resume',p.args[1]);
        return {command:await routes.runtime(),args,env:{CODEX_HOME:home}};
      }
      throw Error();
    }catch{
      return method==='canvastty.environment.resume'?{stopped:{reason:unavailable}}:{refuse:{reason:unavailable}};
    }
  }
  async function status(id){
    const root=path(id);
    const cards=await host('sessions.list',{ownedOnly:true});
    const card=cards.sessions?.find(c=>c.id===id&&c.owned===true&&c.provider==='codex');
    if(!card)return 'closed';
    const result=await read(join(root,'status.json')).catch(()=>null);
    if(card.status==='failed'||result?.state==='failed')return 'failed';
    if(['exited','closed','stopped'].includes(card.status))return 'closed';
    return result?.state||'starting';
  }
  return {launch,handle,status};
}
