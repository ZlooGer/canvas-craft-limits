import {createHash} from 'node:crypto';
const uuid=/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const types=new Set(['created','restored','status','exited','closed']);
const clean=(value,fallback)=>typeof value==='string'&&value.trim()?value.replace(/[\p{Cc}\p{Cf}]/gu,' ').trim().slice(0,100):fallback;
export function createTerminalNotifications({host,notify,report=()=>{},setTimer=setTimeout,clearTimer=clearTimeout,delayMs=1000}){
 const states=new Map(),buffer=[];let closed=false,ready=false,starting=null,sent=0,failed=0;
 function cancel(state){if(state?.timer!==undefined){clearTimer(state.timer);delete state.timer}}
 function valid(s){return s&&uuid.test(s.id)&&typeof s.status==='string'&&typeof s.provider==='string'}
 function seed(s){const state={...s,terminated:s.exitCode!==null&&s.exitCode!==undefined||['done','failed'].includes(s.status)};states.set(s.id,state);return state}
 function deliver(kind,s){
  if(closed)return;
  const body=kind==='idle'?'Остановился и ожидает следующую команду. Это не подтверждение выполнения всей задачи.':kind==='closed'?'Терминал закрыт во время работы.':kind==='unavailable'?'Терминал недоступен. Проверьте его состояние в CanvasTTY.':`Процесс терминала завершился${Number.isSafeInteger(s.exitCode)?` (код ${s.exitCode})`:''}.`;
  const note={kind,title:clean(s.title,clean(s.provider,'Терминал')),body,tag:createHash('sha256').update(s.id).digest('hex').slice(0,16)};
  void Promise.resolve().then(()=>closed?null:notify(note)).then(result=>{if(result)sent++},()=>{failed++;if(!closed)report('windows-notification-failed')});
 }
 function apply(event){
  const s=event?.session;if(!types.has(event?.type)||!valid(s))return;
  let previous=states.get(s.id);
  if(event.type==='created'||event.type==='restored'){cancel(previous);seed(s);return}
  if(event.type==='closed'){
   if(!previous)return;const active=previous.status==='working'||previous.timer!==undefined;cancel(previous);states.delete(s.id);
   if(active&&!previous.terminated)deliver('closed',s);return;
  }
  if(previous&&previous.startedAt!==undefined&&s.startedAt!==undefined&&previous.startedAt!==s.startedAt){cancel(previous);seed(s);return}
  if(!previous)previous=seed({...s,status:'unknown',exitCode:null});
  const exited=event.type==='exited'||s.status==='done'||Number.isSafeInteger(s.exitCode);
  if(exited){
   cancel(previous);if(!previous.terminated&&s.status!=='failed'&&!(Number.isSafeInteger(s.exitCode)&&s.exitCode!==0))deliver('exited',s);
   states.set(s.id,{...s,terminated:true});return;
  }
  if(previous.status===s.status)return;
  cancel(previous);const state={...s,terminated:s.status==='failed'};states.set(s.id,state);
  // CanvasTTY already handles failed and needs_approval; do not send a second toast.
  if(s.status==='unavailable'){deliver('unavailable',s);return}
  if(s.status==='idle'&&previous.status==='working'){
   state.timer=setTimer(()=>{delete state.timer;if(!closed&&states.get(s.id)===state&&state.status==='idle')deliver('idle',state)},delayMs);
   state.timer?.unref?.();
  }
 }
 return {
  start(){
   if(starting)return starting;if(closed)return Promise.resolve();
   starting=(async()=>{try{const snapshot=await host('sessions.subscribe',{ownedOnly:false});if(closed)return;for(const s of snapshot?.sessions||[])if(valid(s))seed(s);ready=true;for(const event of buffer.splice(0))apply(event)}catch{buffer.length=0;if(!closed)report('terminal-notifications-subscription-failed')}})();return starting;
  },
  observe(event){if(closed)return;if(!ready){if(buffer.length<512)buffer.push(event);else report('terminal-notifications-startup-overflow');return}apply(event)},
  status:()=>({subscribed:ready&&!closed,tracked:states.size,sent,failed}),
  close(){closed=true;buffer.length=0;for(const state of states.values())cancel(state);states.clear()}
 };
}
