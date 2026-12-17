"""Attach the stock Codex TUI to this card's private, authenticated local app-server."""
import ctypes as c
from ctypes import wintypes as w
from contextlib import nullcontext
import hashlib, json, os, secrets, subprocess, sys, time, uuid
from pathlib import Path
import psutil
from websockets.sync.client import connect
sys.path.insert(0,str(Path(__file__).resolve().parent))
from background import Extended
from persistent_host import check, Stop
from login_bridge import browser_route
from proxy_rules import ProxyBook
from authority import Authority

def status(root,state):
    dest=root/'status.json'
    tmp=root/(str(uuid.uuid4())+'.tmp')
    try:
        with tmp.open('x',encoding='utf-8') as f:json.dump(dict(state=state),f)
        tmp.replace(dest)
    except OSError:pass

def own_job():
    # Keep the server and its descendants in a disposable job if CanvasTTY closes the PTY.
    k=c.WinDLL('kernel32',use_last_error=True)
    k.CreateJobObjectW.restype=w.HANDLE
    job=k.CreateJobObjectW(None,None)
    check(job,'JOB')
    info=Extended()
    info.limits.flags=0x2000
    check(k.SetInformationJobObject(w.HANDLE(job),9,c.byref(info),c.sizeof(info)),'JOB')
    return k,job

def listen(child):
    process=psutil.Process(child.pid)
    for _ in range(120):
        check(child.poll() is None,'SERVER')
        for s in process.net_connections(kind='tcp4'):
            if s.status==psutil.CONN_LISTEN and s.laddr.ip=='127.0.0.1':
                return 'ws://127.0.0.1:'+str(s.laddr.port)
        time.sleep(.1)
    raise Stop('PORT')

def rpc(ws,num,name,**params):
    ws.send(json.dumps(dict(id=num,method=name,params=params)))
    deadline=time.monotonic()+50
    while True:
        reply=json.loads(ws.recv(timeout=max(0,deadline-time.monotonic())))
        if reply.get('id')==num and 'method' not in reply:
            check('result' in reply,name)
            return reply['result']

def session(ws,grant):
    rpc(ws,1,'initialize',clientInfo=dict(name='agent_limits_cli',version='2.12.0'),capabilities=dict(experimentalApi=True))
    ws.send(json.dumps(dict(method='initialized')))
    token=grant()
    rpc(ws,2,'account/login/start',type='chatgptAuthTokens',**token)
    account=rpc(ws,3,'account/read',refreshToken=False)
    check((account.get('account') or {}).get('type') in ('chatgpt','chatgptAuthTokens'),'AUTH')
    data=rpc(ws,4,'account/rateLimits/read')
    limits=(data.get('rateLimitsByLimitId') or {}).get('codex') or data['rateLimits']
    check(all((limits.get(k) or {}).get('usedPercent',100)<100 for k in ('primary','secondary')),'LIMIT')
    return token

def monitor(ws,client,grant,token):
    while client.poll() is None:
        try:
            event=json.loads(ws.recv(timeout=.6))
        except (TimeoutError,KeyboardInterrupt):
            continue
        if 'id' not in event or 'method' not in event:continue
        if event['method']=='account/chatgptAuthTokens/refresh':
            fresh=grant()
            check(fresh['accessToken']!=token['accessToken'] and fresh['chatgptAccountId']==token['chatgptAccountId'],'REAUTH')
            ws.send(json.dumps(dict(id=event['id'],result=fresh)))
            token=fresh
        else:ws.send(json.dumps(dict(id=event['id'],error=dict(code=-32601,message='Unsupported request'))))
    return client.returncode

def run(data,sid,exe,*args,probe=None):
    check(str(uuid.UUID(sid))==sid and Path(exe).is_absolute() and Path(exe).name.lower()=='codex.exe','CLI')
    check(not args or (len(args)==2 and args[0]=='resume' and str(uuid.UUID(args[1]))==args[1]),'ARGS')
    root=Path(data)/'persistent'/'cli'/sid
    home=root/'home'
    file=root/'binding.json'
    check(file.resolve()==file and home.resolve()==home and home.is_dir(),'HOME')
    saved=json.loads(file.read_text(encoding='utf-8'))
    check(sid==saved['sessionId'] and Path.cwd()==Path(saved['cwd']) and Path.cwd().resolve()==Path.cwd(),'PROJECT')
    lead=saved['lead']
    check(lead['mode']=='codex','LEAD')
    account=lead['id']
    book=ProxyBook(data)
    auth=Authority(Path(saved['authority']),[(account,lead['principal'])])
    revision,route=book.lookup(account)
    check(revision==lead['revision'],'ROUTE')
    def grant():
        check(file.exists() and book.lookup(account)[0]==revision,'ROUTE')
        try:cred=auth.credential(account)
        except Exception:raise Stop('REAUTH')
        return dict(accessToken=cred.key,chatgptAccountId=cred.account)
    ctx=browser_route(route,force=True) if route else nullcontext((None,lambda pid:None))
    with ctx as (local,bind):
        kernel,job=own_job()
        env={k:v for k,v in os.environ.items() if not k.upper().endswith('_PROXY') and not k.upper().startswith(('OPENAI_','CODEX_','ELECTRON_'))}
        env.update(CODEX_HOME=str(home),NO_PROXY='localhost,127.0.0.1,::1')
        if local:
            proxy='http://127.0.0.1:'+str(local['port'])
            env.update(HTTPS_PROXY=proxy,HTTP_PROXY=proxy,ALL_PROXY=proxy)
        secret=secrets.token_urlsafe(48)
        digest=hashlib.sha256(secret.encode()).hexdigest()
        cmd=[exe,'app-server','--listen','ws://127.0.0.1:0','--ws-auth','capability-token','--ws-token-sha256',digest]
        server=client=None
        try:
            server=subprocess.Popen(cmd,env=env,stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,creationflags=subprocess.CREATE_NO_WINDOW)
            check(kernel.AssignProcessToJobObject(w.HANDLE(job),w.HANDLE(int(server._handle))),'JOB')
            bind(server.pid)
            endpoint=listen(server)
            with connect(endpoint,additional_headers={'Authorization':'Bearer '+secret},proxy=None,
                         open_timeout=10,close_timeout=1,max_size=16_777_216) as ws:
                check(server.poll() is None and listen(server)==endpoint,'PORT')
                token=session(ws,grant)
                if probe:return probe(ws,endpoint,secret,env)
                print('Codex · Оркестратор  |  Участников без ведущего: '+str(len(saved['members'])),flush=True)
                client=subprocess.Popen([exe,'--remote',endpoint,'--remote-auth-token-env','LOCAL_TEAM_CONNECTION',*args],
                    env=dict(env,LOCAL_TEAM_CONNECTION=secret))
                status(root,'ready')
                return monitor(ws,client,grant,token)
        finally:
            if client and client.poll() is None:client.terminate()
            if server and server.poll() is None:server.terminate()
            kernel.CloseHandle(w.HANDLE(job))
            if server:server.wait(timeout=5)

if __name__=='__main__':
    folder=Path(sys.argv[1])/'persistent'/'cli'/str(uuid.UUID(sys.argv[2]))
    status(folder,'starting')
    try:
        code=run(*sys.argv[1:])
        status(folder,'closed' if code==0 else 'failed')
        sys.exit(code)
    except Exception as e:
        status(folder,'failed')
        code=str(e) if isinstance(e,Stop) else type(e).__name__
        print('Codex: не удалось запустить оркестратор ('+code+'). Проверьте вход, лимиты и подключение ведущего.',file=sys.stderr)
        sys.exit(78)
