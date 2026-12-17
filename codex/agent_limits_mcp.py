"""Project-scoped stdio MCP companion for local.agent-limits. No account IDs or launch records leave the process."""
import json,sys,os,hashlib,uuid
from pathlib import Path
# MCP stdio uses UTF-8 even when Windows pipes default to the system code page.
sys.stdin.reconfigure(encoding='utf-8')
sys.stdout.reconfigure(encoding='utf-8')
root=Path(os.environ['APPDATA'])/'canvastty/plugin-data/local.agent-limits'
cli=None
if len(sys.argv)>1:
 if len(sys.argv)!=3 or sys.argv[1]!='--cli' or str(uuid.UUID(sys.argv[2]))!=sys.argv[2]:raise SystemExit(2)
 cli=sys.argv[2]
def guidance():
 # Report only an exact local match. The service revalidates the grant on every operation.
 try:
  here=str(Path.cwd()).lower()
  folder=root/'persistent'
  source=folder/'cli'/cli/'binding.json' if cli else folder/'desktop'/(hashlib.sha256(here.encode()).hexdigest()+'.json')
  if source.resolve()!=source or source.stat().st_size>1_048_576:raise ValueError()
  grant=json.loads(source.read_text(encoding='utf-8'))
  if grant['cwd'].lower()!=here or not grant.get('key'):raise ValueError()
  count=len(grant['members'])
  return (f'This project has a connected team ({count} workers). You are the orchestrator. On project tasks first call persistent_status. '
          'Use persistent_open and persistent_delegate for useful parallel work. Submit one batch, wait for the returned results, never poll. '
          'In functions.exec set the first line to // @exec: {"yield_time_ms":7500000} for long calls. If yielded, resume the same cell. '
          'Review only new changes via stageRoot and files, use persistent_apply reviews [{name,reviewId}] to confirm exact stages. No repeated checks of unchanged work. Check resetLocal. Never rotate accounts.')
 except (OSError,ValueError,TypeError,KeyError,AttributeError):
  return 'Project team unavailable here. Work locally. Check persistent_status if the user connects this folder.'
def load(name):
 f=root/('hermes-'+name+'.json')
 if f.is_symlink() or f.stat().st_size>8_388_608:raise ValueError()
 return json.loads(f.read_text(encoding='utf-8-sig'))
def status(name):
 groups=load('groups')['groups']
 if name=='agent_groups':
  rows=[]
  for i,g in enumerate(groups,1):
   members=set(g['accountIds'])
   unique=bool(members) and all(not members.intersection(h['accountIds']) for h in groups if h is not g)
   rows.append(dict(group=i,accounts=len(members),independent=unique,accepts_tasks=unique and g.get('allowNewTasks') is True))
  return dict(groups=rows,max_workers=max([0]+[sum(r['accepts_tasks'] for r in rows if r!=owner) for owner in rows if owner['independent']]))
 if name=='agent_task_status':
  data=load('tasks')
  counts={}
  for task in data['tasks']:
   state=task.get('state')
   if state not in ('READY','RUNNING','DISPATCHING','UNCERTAIN','DONE','FAILED','CANCELED','WAIT'):state='OTHER'
   counts[state]=counts.get(state,0)+1
  return dict(tasks=counts,team_grants=sum(bool(s.get('grant')) for s in data['sessions']))
 raise ValueError()
tools={'agent_groups':'Inspect available independent account groups and parallel worker capacity in CanvasTTY Agent Limits. No dispatch.','agent_task_status':'Count Agent Limits tasks by state and team grants, without prompts or identities.'}
import subprocess,threading,itertools
# Keep the stdio loop responsive to ping/cancellation while jobs are running.
# Only this loop starts Node or writes to it. Its reader handles replies by id.
bridge=None
numbers=itertools.count(1)
pending={}
lock=threading.Lock()
write_lock=threading.Lock()
def reply(i,value=None,error=None):
 out=dict(jsonrpc='2.0',id=i)
 if error:out['error']=error
 else:out['result']=value
 with write_lock:print(json.dumps(out),flush=True)
def unavailable(i):
 reply(i,error=dict(code=-32603,message='Agent Limits data unavailable or invalid'))
def definitions(items):
 base=[dict(name=k,description=v,inputSchema={'type':'object','properties':{},'additionalProperties':False},annotations={'readOnlyHint':True}) for k,v in tools.items()]
 for item in items:
  if item.get('name')=='persistent_status':
   item['annotations']={'readOnlyHint':True,'destructiveHint':False,'idempotentHint':True}
 return dict(tools=base+items)
def responses(proc):
 try:
  for line in proc.stdout:
   msg=json.loads(line)
   with lock:item=pending.pop(msg['seq'],None)
   if item is None:continue
   _,i,listing=item
   try:reply(i,definitions(msg['value']) if listing else msg['value'])
   except (ValueError,TypeError,AttributeError,KeyError):unavailable(i)
 except (ValueError,KeyError,TypeError,OSError):pass
 finally:
  with lock:
   lost=[pending.pop(k) for k,v in list(pending.items()) if v[0] is proc]
  for _,i,listing in lost:
   if listing:reply(i,definitions([]))
   else:unavailable(i)
def send(proc,data):
 proc.stdin.write(json.dumps(data)+'\n')
 proc.stdin.flush()
def request(i,data,listing=False):
 global bridge
 if bridge is None or bridge.poll() is not None:
  # The bundled server and adapter always come from the same package.
  # Existing Desktop configs can still point at an external copy.
  folder=Path(__file__).resolve().parent
  plugin=folder.parent if folder.name=='codex' else root.parents[1]/'plugins/local.agent-limits'
  script=plugin/'service/persistent-mcp.mjs'
  node=Path.home()/'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin/node.exe'
  if not node.is_file() or not script.is_file():raise ValueError()
  bridge=subprocess.Popen([node,script]+([cli] if cli else []),stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,
      encoding='utf-8',creationflags=subprocess.CREATE_NO_WINDOW)
  threading.Thread(target=responses,args=(bridge,),daemon=False).start()
 seq=next(numbers)
 with lock:pending[seq]=(bridge,i,listing)
 try:send(bridge,dict(data,seq=seq))
 except OSError:
  with lock:pending.pop(seq,None)
  raise
for line in sys.stdin:
 i=None
 try:
  r=json.loads(line)
  if not isinstance(r,dict):continue
  if r.get('method')=='notifications/cancelled':
   key=r['params']['requestId']
   with lock:
    seq=next((k for k,v in pending.items() if v[1]==key),None)
    entry=pending.pop(seq,None)
   if entry:send(entry[0],dict(cancel=seq))
   continue
  if 'id' not in r:continue
  i=r['id']
  method=r.get('method')
  if method=='initialize':reply(i,dict(protocolVersion=r['params']['protocolVersion'],capabilities={'tools':{}},serverInfo=dict(name='AgentLimits',version='2.12.1'),instructions=guidance()))
  elif method=='ping':reply(i,{})
  elif method=='tools/list':
   try:request(i,dict(list=True),True)
   except (OSError,ValueError):reply(i,definitions([]))
  elif method=='tools/call' and r['params']['name'] in tools and not r['params'].get('arguments'):
   reply(i,dict(content=[dict(type='text',text=json.dumps(status(r['params']['name'])))]))
  elif method=='tools/call' and r['params']['name'].startswith('persistent_'):
   request(i,dict(name=r['params']['name'],arguments=r['params'].get('arguments') or {}))
  else:reply(i,error=dict(code=-32601,message='Unsupported request'))
 except (KeyError,ValueError,OSError,TypeError,AttributeError):unavailable(i)
if bridge is not None:
 try:bridge.stdin.close()
 except OSError:pass
