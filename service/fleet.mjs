import {createServer} from 'node:net';
import {join,resolve,relative,isAbsolute} from 'node:path';
import {mkdir,realpath,readdir,lstat,unlink} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {homedir} from 'node:os';
import {atomic,read,hash,engine,check,publicWorker} from './persistent.mjs';
import {checkRoot} from './team-work.mjs';
import {driver} from './persistent-run.mjs';
import {createGroups} from './groups.mjs';
import {createProxyService} from './proxy-service.mjs';

const key=p=>resolve(p).toLowerCase();
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const contains=(a,b)=>{const d=relative(a,b);return !d||(!d.startsWith('..')&&!isAbsolute(d))};
// The provider reports seconds, all scheduler deadlines are epoch milliseconds.
function quotaWindows(row){
  const pairs=[['fiveHour',row?.Session],['weekly',row?.Weekly]];
  const known=pairs.every(([,r])=>Number.isFinite(r?.[0])&&r[0]>=0&&r[0]<=100);
  const remaining=known?Object.fromEntries(pairs.map(([k,r])=>[k,100-r[0]])):null;
  const resets=Object.fromEntries(pairs.map(([k,r])=>[k,Number.isSafeInteger(r?.[1])&&r[1]>0&&r[1]<253402300800?r[1]*1000:null]));
  const limitedBy=pairs.filter(([,r])=>r?.[0]===100).map(([k])=>k);
  const resetAt=known&&limitedBy.length&&limitedBy.every(k=>resets[k])?Math.max(...limitedBy.map(k=>resets[k])):null;
  return {remaining,resets,limitedBy,resetAt};
}
async function lock(name){
  const server=createServer(socket=>socket.destroy());
  await new Promise((ok,no)=>{
    server.once('error',()=>no(Object.assign(Error('BUSY'),{public:'Ресурс занят другой сессией.'})));
    server.listen('\\\\.\\pipe\\agent-limits-'+hash(name),ok);
  });
  server.unref();return ()=>server.close();
}
export function fleet({data,install,home=install,executable,routes,desktopEmail,deviceRun,blocked=async()=>false,launcher,cliSession}){
  routes??=createProxyService({dataDir:data,install,home,known:()=>false});
  const groups=createGroups(join(data,'hermes-groups.json'),async()=>{throw Error('READ_ONLY')});
  const base=join(data,'persistent'),grants=join(base,'desktop'),conversations=join(base,'chats');
  const run=deviceRun||driver({data,install,routes,authority:join(home,'auth.json'),executable});
  const file=id=>{check(uuid.test(id),'Unknown chat');return join(conversations,id,'state.json')};
  const cliFile=id=>{check(uuid.test(id),'Некорректная сессия');return join(base,'cli',id,'binding.json')};
  const permission=cwd=>cliSession?cliFile(cliSession):join(grants,hash(key(cwd))+'.json');
  let current,opening=false,limits,checking;
  const pendingRequests=new Map();
  async function init(){
    await mkdir(conversations,{recursive:true});await mkdir(grants,{recursive:true});
    for(const dir of [base,grants,conversations])check(key(await realpath(dir))===key(dir),'Storage link');
  }
  async function quota(force=false){
    if(force||checking||!limits||Date.now()-limits.time>60000||limits.deadline<=Date.now()){
      const start=Date.now();
      checking??=routes.usage().then(rows=>{
        const resets=rows.flatMap(r=>[r.Session,r.Weekly]).filter(x=>x?.[0]>=100&&x[1]*1000>start);
        limits={rows,time:start,deadline:Math.min(...resets.map(x=>x[1]*1000))};
      }).finally(()=>{checking=null});
      await checking;
    }
    return limits.rows;
  }
  function needsProbe(w){
    return w.nativeUntil>0&&w.nativeUntil<=Date.now()&&!(limits?.time>=w.nativeUntil);
  }
  function updateQuota(w,rows){
    Object.assign(w,quotaWindows(rows.find(r=>r.id===w.id)));
    if(!w.nativeUntil)return;
    if(limits?.time>=w.nativeUntil){
      delete w.nativeUntil;delete w.nativeReset;
      return;
    }
    if(!w.limitedBy.length){
      w.limitedBy=['native'];w.resetAt=w.nativeReset;
    }else if(w.nativeReset&&w.resetAt)w.resetAt=Math.max(w.nativeReset,w.resetAt);
  }
  async function roster(ids,lead,desktop=false){
    check(Array.isArray(ids)&&ids.length&&new Set(ids).size===ids.length,'Выберите группу');
    const [saved,accounts]=await Promise.all([groups.get(),routes.members()]);
    const email=desktop?await desktopEmail():null;
    if(desktop)check(email,'Вход основного Codex не подтверждён');
    const members=[],seen=new Set();
    for(const [index,group] of ids.entries()){
      const g=saved.groups.find(g=>g.id===group);
      check(g&&g.allowNewTasks!==false,'Включите приём задач в настройках группы');
      for(const id of g.accountIds){
        const a=accounts.find(a=>a.id===id);
        const choice=g.workers?.[id]??{mode:'codex',role:'',enabled:true};
        if(!a?.principal||!choice.enabled||email&&a.email?.toLowerCase()===email.toLowerCase())continue;
        check(!seen.has(a.principal),'Один аккаунт выбран два раза');
        seen.add(a.principal);
        const handle=!desktop&&id===lead?'lead':'w'+(members.length+1);
        if(handle==='lead')check(choice.mode==='codex'&&a.available,'Выберите доступный Codex');
        members.push({id,group,handle,team:index+1,mode:choice.mode,role:choice.role,model:g.codexModel,
          principal:a.principal,revision:a.revision,availability:a.available?'READY':'UNAVAILABLE'});
      }
    }
    check(desktop?members.length:members.some(m=>m.handle==='lead'),'Нет подходящего участника');
    return members;
  }
  async function refresh(members,force=false){
    const [inventory,settings,rows]=await Promise.all([routes.members(),groups.get(),quota(force||members.some(needsProbe))]);
    for(const w of members){
      const account=inventory.find(a=>a.id===w.id),group=settings.groups.find(g=>g.id===w.group);
      const choice=group?.workers?.[w.id]??{mode:'codex',role:'',enabled:true};
      const valid=group?.accountIds.includes(w.id)&&group.allowNewTasks!==false&&choice.enabled&&
        choice.mode===w.mode&&choice.role===w.role&&group.codexModel===w.model&&
        account?.principal===w.principal&&account.revision===w.revision;
      updateQuota(w,rows);
      w.availability=!valid?'CHANGED':!w.remaining?'UNKNOWN':w.limitedBy.length?'LIMITED':account.available?'READY':'UNAVAILABLE';
    }
  }
  async function project(cwd){
    await checkRoot(cwd);
    const path=await realpath(cwd);
    for(const protectedDir of [data,home,join(homedir(),'.codex'),join(data,'../../plugins')])
      check(!contains(path,protectedDir)&&!contains(protectedDir,path),'Выберите папку проекта отдельно от настроек');
    check(!await blocked(path),'Папка занята другой задачей');
    return path;
  }
  async function verify(w,force=false){
    if(current?.s.desktop)await confirm(current.s);
    const [inventory,settings,rows]=await Promise.all([routes.members(),groups.get(),quota(force||needsProbe(w))]);
    const a=inventory.find(a=>a.id===w.id),g=settings.groups.find(g=>g.id===w.group);
    const choice=g?.workers?.[w.id]??{mode:'codex',role:'',enabled:true};
    check(g?.accountIds.includes(w.id)&&g.allowNewTasks!==false&&choice.enabled&&choice.mode===w.mode&&choice.role===w.role&&g.codexModel===w.model,'Группа изменилась. Откройте новый чат.');
    check(a?.principal===w.principal&&a.revision===w.revision,'Изменилась привязка аккаунта или прокси');
    updateQuota(w,rows);
    if(!w.remaining)throw Object.assign(Error('LIMITS'),{unconfirmed:true,public:'Лимиты не подтверждены'});
    if(w.limitedBy.length){
      w.availability='LIMITED';
      throw Object.assign(Error('WAIT'),{wait:true,resetAt:w.resetAt||0});
    }
    check(a.available,'Обновите вход в аккаунт');
    w.availability='READY';
    if(current?.s.desktop)await confirm(current.s);
  }
  async function confirm(s){
    const grant=await read(permission(s.cwd)).catch(()=>null);
    check(grant&&grant.key===s.grant&&key(grant.cwd)===key(s.cwd),'Нет доступа к проекту из чата Codex');
  }
  async function load(s,fresh){
    if(current?.s.id===s.id&&current.locked)return current;
    check(!opening&&!current?.engine.busy()&&!current?.engine.pending(),'Сначала остановите активную работу или ожидание лимита');
    opening=true;
    let release;
    try{
      if(current?.locked)current.release();current=null;
      release=await lock('project:'+key(s.cwd));
      await project(s.cwd);
      const root=join(conversations,s.id);
      if(fresh)await mkdir(root);
      check(key(await realpath(root))===key(root),'Storage link');
      if(!fresh){
        const stored=await read(file(s.id));
        check(stored.id===s.id&&stored.cwd===s.cwd&&stored.grant===s.grant,'Chat changed');
        s=stored;
      }
      const e=engine({root,state:s,run,verify,refresh,recheck:w=>verify(w,true),save:v=>atomic(file(s.id),v),acquire:w=>lock('principal:'+w.principal)});
      if(fresh)await atomic(file(s.id),s);else await e.recover();
      current={engine:e,s,locked:true,release};
      return current;
    }catch(error){release?.();throw error}
    finally{opening=false}
  }
  function create(cwd,members,goal,grant,id=randomUUID()){
    check(typeof goal==='string'&&goal.trim()&&goal.length<=12000,'Введите задачу');
    return load({id,cwd,members,goal,desktop:!!grant,grant,state:'ACTIVE',at:Date.now(),jobs:[],chat:[]},true);
  }
  const jobRows=(chat,external=false)=>chat.jobs.slice(-60).map(({name,worker,state,progress,summary,reason,resetAt,checkAt,handoff,checkpoint})=>({
    name,worker,state:state==='RUNNING'&&!external&&current?.s.id!==chat.id?'PAUSED':state,
    mode:chat.members.find(w=>w.handle===worker)?.mode,progress,summary:summary?.slice(0,350),reason,resetAt,checkAt,
    previousWorker:handoff?.from,saved:['WAIT','PAUSED'].includes(state)?checkpoint?.files?.length:undefined}));
  async function summary(id){
    if(current?.locked&&!current.engine.busy()&&current.s.state==='COMPLETE'){current.release();current.locked=false}
    const chat=current?.s.id===id?current.s:await read(file(id));
    check(!chat.desktop,'Откройте проект в Codex');
    const {state,progress,reason,resetAt,verification,goal,cwd}=chat;
    const leadState=chat.leadState==='RUNNING'&&current?.s.id!==id?'PAUSED':chat.leadState;
    return {id,state,leadState,progress,reason,resetAt,verification,goal,cwd,
      jobs:jobRows(chat),
      chat:chat.chat.slice(-30),busy:current?.s.id===id&&(current.engine.busy()||current.engine.pending())};
  }
  async function dispatch(method,p={}){
    await init();
    check(!cliSession,'Use the CLI interface');
    if(method==='fleet.terminal'){
      let step='Проверка папки проекта';
      try{
        const cwd=await project(p.cwd);
        step='Проверка группы и аккаунта';
        const rosterForCli=await roster(p.groups,p.lead);
        const lead=rosterForCli.find(w=>w.handle==='lead');
        const members=rosterForCli.filter(w=>w!==lead).map((w,i)=>({...w,handle:'w'+(i+1)}));
        check(lead&&launcher,'Для запуска выберите аккаунт Codex.');
        step='Запуск терминала';
        return await launcher.launch({cwd,lead,members});
      }catch(e){
        const problem=e.public||step+' · '+(e.code||e.name||'Недоступно');
        await atomic(join(base,'cli-last-error.json'),{at:Date.now(),problem}).catch(()=>{});
        throw Object.assign(Error(),{public:problem});
      }
    }
    if(method==='fleet.monitor'){
      check(typeof p.cwd==='string'&&isAbsolute(p.cwd),'Укажите папку проекта.');
      const grant=await read(p.sessionId?cliFile(p.sessionId):permission(p.cwd)).catch(()=>null);
      const terminal=p.sessionId&&launcher?.status?await launcher.status(p.sessionId):undefined;
      if(!grant||key(grant.cwd)!==key(p.cwd))return {connected:false,terminal};
      let latest=null;
      for(const id of await readdir(conversations)){
        if(!uuid.test(id))continue;
        const chat=await read(file(id)).catch(()=>null);
        if(chat?.desktop&&chat.grant===grant.key&&key(chat.cwd)===key(grant.cwd)&&(!latest||latest.at<chat.at))latest=chat;
      }
      return {connected:true,count:grant.members.length,state:latest?.state,terminal,jobs:latest?jobRows(latest,true):[]};
    }
    if(method==='fleet.list'){
      const rows=[];
      for(const id of await readdir(conversations)){
        if(!uuid.test(id))continue;
        const s=await read(file(id)).catch(()=>null);
        if(s&&!s.desktop)rows.push({id,at:s.at,title:s.goal.slice(0,68),state:s.state});
      }
      return {history:rows.sort((a,b)=>b.at-a.at),active:current?.s.id};
    }
    if(method==='fleet.grant'){
      if(p.revoke){check(isAbsolute(p.cwd),'Укажите папку');await unlink(permission(p.cwd)).catch(e=>{if(e.code!=='ENOENT')throw e});return {count:0}}
      const cwd=await project(p.cwd);const members=await roster(p.groups,null,true);
      const previous=await read(permission(cwd)).catch(()=>null);
      if(previous?.cwd===cwd&&JSON.stringify(previous.members)===JSON.stringify(members))return {count:members.length};
      await atomic(permission(cwd),{key:randomUUID(),cwd,members});return {count:members.length};
    }
    if(method==='fleet.new'){
      const cwd=await project(p.cwd);
      if(p.requestId){
        const previous=await read(file(p.requestId)).catch(e=>{if(e.code!=='ENOENT')throw e});
        if(previous){
          check(!previous.desktop&&previous.cwd===cwd&&previous.goal===p.text,'Запрос уже использован. Проверьте историю.');
          return {id:previous.id,duplicate:true};
        }
      }
      const members=await roster(p.groups,p.lead);
      const record=await create(cwd,members,p.text,undefined,p.requestId);
      await record.engine.chat(p.text,false,p.requestId);
      return {id:record.s.id};
    }
    if(method==='fleet.get')return summary(p.id);
    const s=await read(file(p.id));
    check(!s.desktop&&s.id===p.id,'Unknown chat');
    if(method==='fleet.stop'){
      if(current?.s.id===s.id)await current.engine.stop();
      return {ok:true};
    }
    check(method==='fleet.send','Unknown chat operation');
    const record=await load(s,false);
    return record.engine.chat(p.text,false,p.requestId);
  }
  async function desktop(cwd,method,args,signal){
    await init();
    const grant=await read(permission(cwd)).catch(()=>null);
    if(!grant||key(grant.cwd)!==key(cwd))return {state:'DISABLED',instructions:'Only enabled in a project explicitly connected in Agent Limits. Work locally.'};
    if(cliSession){
      check(grant.sessionId===cliSession&&key(process.env.CODEX_HOME||'')===key(join(base,'cli',cliSession,'home')),'Сессия CLI не совпадает');
    }
    if(method==='persistent_open'){
      if(args.id){
        const s=await read(file(args.id));
        check(s.id===args.id&&s.desktop&&key(s.cwd)===key(cwd)&&s.grant===grant.key,'Not authorized');
        await load(s,false);
      }else{
        check(!current||current.s.state==='COMPLETE','Resume the active goal first');
        await create(await project(cwd),grant.members,args.goal,grant.key);
      }
    }
    if(!current){
      await refresh(grant.members);
      const history=[];
      for(const id of await readdir(conversations)){
        if(!uuid.test(id))continue;
        const s=await read(file(id)).catch(()=>null);
        if(s?.grant===grant.key)history.push({id,goal:s.goal.slice(0,240),state:s.state});
      }
      return {state:'READY',history,workers:grant.members.map(publicWorker)};
    }
    check(current.s.desktop&&current.s.grant===grant.key,'Grant changed');
    const record=current;
    const result={id:record.s.id,...await record.engine.call(method==='persistent_open'?'persistent_status':method,args,signal)};
    if(args.wait){check(record===current,'Goal changed');await confirm(record.s)}
    if(result.state==='COMPLETE'&&current.locked){current.release();current.locked=false}
    return result;
  }
  async function shutdown(){await current?.engine.stop({shutdown:true});if(current?.locked)current.release();current=null}
  function once(method,p){
    if(!p?.requestId)return dispatch(method,p);
    check(uuid.test(p.requestId),'Неверный номер запроса');
    if(!pendingRequests.has(p.requestId))pendingRequests.set(p.requestId,
      dispatch(method,p).finally(()=>pendingRequests.delete(p.requestId)));
    return pendingRequests.get(p.requestId);
  }
  return {dispatch:once,desktop,shutdown,busy:()=>current?.engine.busy()||current?.engine.pending()};
}
