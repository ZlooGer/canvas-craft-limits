"""One bound Codex app-server or Hermes chat turn. No secrets in the JSONL control protocol."""
import json, os, sys, subprocess, threading, queue, re, time
from pathlib import Path
from contextlib import nullcontext
HERE = Path(__file__).resolve().parent
sys.path.insert(0,str(HERE))
from background import supervisor

def emit(**event):
    print(json.dumps(event,ensure_ascii=True),flush=True)

class Stop(Exception): pass

def check(ok,code):
    if not ok: raise Stop(code)

def hermes(p,auth,book):
    from launch_home import prepare
    from bootstrap import build_launch
    home=Path(p['home'])
    marker=home/'session.json'
    if marker.exists():
        info=json.loads(marker.read_text())
    else:
        info=prepare(home/'profiles',dict(id=p['group'],accountIds=[p['account']]),auth.path,proxy_store=p['data'])
        (Path(info['home'])/'.persistent-worker').touch(exist_ok=False)
        marker.write_text(json.dumps(info))
    profile=Path(info['home'])
    check(profile.parent==home/'profiles' and not profile.is_symlink(),'HOME')
    cmd,env=build_launch(profile,Path(p['install'])/'bin/hermes.exe')
    check(book.lookup(p['account'])[0]==p['revision'],'ROUTE')
    # Only the declared text snapshot is supplied. No terminal or general file tools.
    cmd=cmd[:-3]+['chat']
    cmd+=['--query-file','-','--oneshot','--format','stream-json','-t','todo']
    if p.get('thread'):cmd+=['--resume',p['thread']]
    result=None
    with subprocess.Popen(cmd,env=env,cwd=home,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL) as child:
        child.stdin.write(p['prompt'].encode('utf-8'))
        child.stdin.close()
        for line in child.stdout:
            try:e=json.loads(line)
            except ValueError:continue
            if e['type']=='text':emit(progress=e['text'][:600])
            if e['type']=='result':result=e
        check(child.wait()==0 and result and not result.get('exit_code'),'HERMES')
    sid=result['session_id']
    check(re.fullmatch(r'[\w.-]{1,160}',sid) and (not p.get('thread') or p['thread']==sid),'SESSION')
    emit(thread=sid)
    emit(final=result['text'])

def codex(p,auth,book,route):
    from login_bridge import browser_route
    account=p['account']
    def grant():
        check(book.lookup(account)[0]==p['revision'],'ROUTE')
        cred=auth.credential(account)
        return dict(accessToken=cred.key,chatgptAccountId=cred.account)
    ctx=browser_route(route,force=True) if route else nullcontext((None,lambda pid:None))
    with ctx as (local,bind):
        env={k:v for k,v in os.environ.items() if not k.upper().endswith('_PROXY')}
        env.update(CODEX_HOME=p['home'],NO_PROXY='localhost,127.0.0.1,::1')
        if local:
            proxy='http://127.0.0.1:'+str(local['port'])
            env.update(HTTPS_PROXY=proxy,HTTP_PROXY=proxy,ALL_PROXY=proxy)
        check(Path(p['exe']).name.lower()=='codex.exe' and Path(p['exe']).is_absolute(),'CLI')
        cmd=[p['exe'],'app-server','--listen','stdio://','-c','windows.sandbox="unelevated"']
        with subprocess.Popen(cmd,env=env,cwd=p['cwd'],stdin=subprocess.PIPE,stdout=subprocess.PIPE,
                              stderr=subprocess.DEVNULL) as child:
            try:
                bind(child.pid)
                session(p,child,grant,book)
            finally:
                child.stdin.close()
                try:child.wait(timeout=2)
                except subprocess.TimeoutExpired:child.kill()

def reset_time(value):
    limits=(value.get('rateLimitsByLimitId') or {}).get('codex') or value.get('rateLimits') or {}
    windows=[limits.get(k) or {} for k in ('primary','secondary')]
    check({w.get('windowDurationMins') for w in windows}=={300,10080},'LIMITS')
    check(all(isinstance(w.get('usedPercent'),(int,float)) and 0<=w['usedPercent']<=100 for w in windows),'LIMITS')
    blocked=[w for w in windows if w['usedPercent']>=100]
    if not blocked:return None
    if any(not isinstance(w.get('resetsAt'),int) or w['resetsAt']<=0 for w in blocked):return 0
    return max(w['resetsAt'] for w in blocked)*1000

def session(p,child,grant,book):
    events=queue.Queue(256)
    def feed(stream,control):
        try:
            while line:=stream.readline(8_388_608):
                if not line.endswith(b'\n'):
                    if len(line)>=8_388_608:events.put((control,Stop('MESSAGE_TOO_LARGE')))
                    break
                events.put((control,json.loads(line)))
        finally:events.put((control,None))
    for src,ctrl in ((child.stdout,False),(sys.stdin.buffer,True)):
        threading.Thread(target=feed,args=(src,ctrl),daemon=True).start()
    def send(**r):
        child.stdin.write(json.dumps(r).encode()+b'\n')
        child.stdin.flush()
    def request(n,name,**params):send(id=n,method=name,params=params)
    def message(text):return [dict(type='text',text=text)]
    request(1,'initialize',clientInfo=dict(name='agent_limits',version='2.12.1'),capabilities=dict(experimentalApi=True))
    thread=turn=final=None
    step='INIT'
    pending={}
    while True:
        try:ctrl,r=events.get(timeout=15 if step=='RESET' else 7350 if pending else 180 if turn else 80)
        except queue.Empty:
            if step=='RESET':emit(wait=0);return
            raise Stop('TIMEOUT')
        if step=='RESET' and (r is None or isinstance(r,Stop)):emit(wait=0);return
        if isinstance(r,Stop):raise r
        check(r is not None,'CLOSED')
        i=r.get('id')
        m=r.get('method')
        args=r.get('params') or {}
        if ctrl:
            if 'reply' in r and r['reply'] in pending:
                send(id=pending.pop(r['reply']),result=dict(success=r['ok'],contentItems=[dict(type='inputText',text=r['text'])]))
            elif 'note' in r and turn:
                request('note-'+r['key'],'turn/steer',threadId=thread,expectedTurnId=turn,input=message(r['note']))
            elif 'note' in r:emit(note=r['key'],accepted=False)
            continue
        if m and i is not None:
            if m=='item/tool/call' and thread and args.get('threadId')==thread and p.get('tools'):
                key=str(i)
                pending[key]=i
                emit(call=key,name=args['tool'],args=args['arguments'])
            elif m=='account/chatgptAuthTokens/refresh':
                # The owning login must have supplied a new generation. Never fall back to another account.
                fresh=grant()
                check(fresh['accessToken']!=original and args.get('previousAccountId') in (None,fresh['chatgptAccountId']),'REAUTH')
                send(id=i,result=fresh)
            else:send(id=i,error=dict(code=-32601,message='Not authorized'))
        elif i is not None:
            if i==6 and step=='RESET':
                try:deadline=reset_time(r.get('result') or {})
                except (Stop,TypeError,AttributeError):deadline=0
                emit(wait=deadline or 0)
                return
            if str(i).startswith('note-'):
                emit(note=i[5:],accepted='error' not in r)
                continue
            info=(r.get('error') or {}).get('data')
            if i in (4,5) and isinstance(info,dict) and info.get('codexErrorInfo')=='usageLimitExceeded':
                step='RESET'
                request(6,'account/rateLimits/read')
                continue
            check('error' not in r,step)
            value=r['result']
            if i==1:
                send(method='initialized')
                step='AUTH'
                data=grant()
                original=data['accessToken']
                request(2,'account/login/start',type='chatgptAuthTokens',**data)
            elif i==2:
                step='LIMITS'
                request(3,'account/rateLimits/read')
            elif i==3:
                deadline=reset_time(value)
                if deadline is not None:
                    emit(wait=deadline)
                    return
                step='SESSION'
                opts=dict(cwd=p['cwd'],approvalPolicy='never',sandbox='workspace-write' if p['write'] else 'read-only',
                          developerInstructions=p['rules'])
                if p.get('model'):opts['model']=p['model']
                # Resume the same native context without echoing the full history (including images).
                if p.get('thread'):request(4,'thread/resume',threadId=p['thread'],excludeTurns=True,**opts)
                else:request(4,'thread/start',ephemeral=False,dynamicTools=p.get('tools',[]),**opts)
            elif i==4:
                thread=value['thread']['id']
                check(not p.get('thread') or p['thread']==thread,'SESSION')
                emit(thread=thread)
                check(book.lookup(p['account'])[0]==p['revision'],'ROUTE')
                step='TURN'
                request(5,'turn/start',threadId=thread,input=message(p['prompt']))
            elif i==5:
                turn=value['turn']['id']
                emit(started=True)
        elif thread and args.get('threadId')==thread:
            if m=='item/completed':
                item=args['item']
                if item['type']=='agentMessage':
                    final=item['text']
                    emit(progress=final[:700])
                elif item['type'] in ('commandExecution','fileChange','collabAgentToolCall'):
                    emit(activity=item['type'],status=item.get('status'))
            if m=='turn/completed' and args['turn']['id']==turn:
                result=args['turn']
                if result['status']!='completed':
                    code=(result.get('error') or {}).get('codexErrorInfo')
                    if code=='usageLimitExceeded':
                        step='RESET'
                        request(6,'account/rateLimits/read')
                        continue
                    raise Stop(code if code in ('unauthorized','contextWindowExceeded','serverOverloaded','badRequest') else 'TURN')
                check(final and not pending,'INCOMPLETE')
                emit(final=final)
                return

def run():
    from authority import Authority
    from proxy_rules import ProxyBook
    p=json.loads(sys.stdin.buffer.readline())
    book=ProxyBook(p['data'])
    source=Path(p['authority'])
    auth=Authority(source,[(p['account'],p['principal'])])
    revision,route=book.lookup(p['account'])
    check(revision==p['revision'],'ROUTE')
    try:auth.credential(p['account'])
    except Exception:raise Stop('REAUTH')
    if p['mode']=='hermes':hermes(p,auth,book)
    else:codex(p,auth,book,route)

if __name__=='__main__':
    if sys.argv[1:]==['worker']:
        try:run()
        except Stop as e:emit(error=str(e))
        except Exception as e:emit(error='HOST_'+type(e).__name__)
        # Blocking readers on Windows pipes are daemon threads. All children have exited.
        os._exit(0)
    sys.exit(supervisor(__file__))
