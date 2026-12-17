"""One disposable Windows job per stage. EOF on the control pipe cancels the job."""
import ctypes as c
from ctypes import wintypes as w
import json, os, subprocess, sys, threading
from pathlib import Path

class Limits(c.Structure):
    _fields_ = [('time',c.c_int64*2),('flags',w.DWORD),('minimum',c.c_size_t),
                ('maximum',c.c_size_t),('count',w.DWORD),('mask',c.c_size_t),
                ('priority',w.DWORD),('scheduler',w.DWORD)]
class Extended(c.Structure):
    _fields_ = [('limits',Limits),('io',c.c_uint64*6),('memory',c.c_size_t*4)]
class Accounting(c.Structure):
    _fields_ = [('time',c.c_int64*4),('faults',w.DWORD),('total',w.DWORD),
                ('active',w.DWORD),('terminated',w.DWORD)]

def supervisor(interactive=None):
    kernel=c.WinDLL('kernel32',use_last_error=True)
    def api(name,ret,*args):
        f=getattr(kernel,name)
        f.argtypes=args
        f.restype=ret
        return f
    handle=api('CreateJobObjectW',w.HANDLE,c.c_void_p,w.LPCWSTR)(None,None)
    if not handle: raise OSError()
    terminate=api('TerminateJobObject',w.BOOL,w.HANDLE,w.UINT)
    query=api('QueryInformationJobObject',w.BOOL,w.HANDLE,c.c_int,c.c_void_p,w.DWORD,c.c_void_p)
    info=Extended()
    info.limits.flags=0x2000
    if not api('SetInformationJobObject',w.BOOL,w.HANDLE,c.c_int,c.c_void_p,w.DWORD)(handle,9,c.byref(info),c.sizeof(info)):
        raise OSError()
    payload=sys.stdin.buffer.readline(1000000)
    if not payload.endswith(b'\n'): raise ValueError()
    worker=subprocess.Popen([sys.executable,'-I','-B',interactive or __file__,'worker'],stdin=subprocess.PIPE)
    try:
        # Worker blocks on stdin until containment is established.
        if not api('AssignProcessToJobObject',w.BOOL,w.HANDLE,w.HANDLE)(handle,int(worker._handle)):
            raise OSError()
        def cancel():
            if interactive:
                try:
                    while line:=os.read(0,65536):
                        worker.stdin.write(line)
                        worker.stdin.flush()
                except OSError:
                    pass
            else:
                os.read(0,1)
            terminate(handle,90)
        worker.stdin.write(payload)
        if interactive:worker.stdin.flush()
        else:worker.stdin.close()
        threading.Thread(target=cancel,daemon=True).start()
        result=worker.wait()
        # A stock Hermes gateway remains for 10 minutes after chat exits.
        # It belongs only to this turn. Close and verify the whole job before publishing.
        if interactive:
            import time
            terminate(handle,90)
            for _ in range(100):
                stats=Accounting()
                if query(handle,1,c.byref(stats),c.sizeof(stats),None) and not stats.active:break
                time.sleep(.02)
        stats=Accounting()
        if not query(handle,1,c.byref(stats),c.sizeof(stats),None) or stats.active: return 91
        return result
    finally:
        terminate(handle,91)
        if worker.poll() is None: worker.kill()
        worker.wait()

def invoke():
    from contextlib import nullcontext
    data=json.loads(sys.stdin.buffer.readline())
    cmd=data['cmd']
    route=data.get('route')
    connected,failed=threading.Event(),threading.Event()
    ctx=nullcontext((None,lambda pid:None))
    if route:
        sys.path.insert(0,str(Path(__file__).resolve().parent))
        from login_bridge import browser_route
        from proxy_rules import ProxyBook
        revision,config=ProxyBook(route['root']).lookup(route['id'])
        if not config or revision!=route['revision']: return 78
        ctx=browser_route(config,force=True,monitor=(connected,failed))
    env={k:v for k,v in os.environ.items() if not k.upper().endswith('_PROXY')}
    env['NO_PROXY']='localhost,127.0.0.1,::1'
    with ctx as (local,bind):
        if route:
            url='http://127.0.0.1:'+str(local['port'])
            env.update(HTTPS_PROXY=url,HTTP_PROXY=url,ALL_PROXY=url,NO_PROXY='localhost,127.0.0.1,::1')
        with subprocess.Popen(cmd,stdin=subprocess.PIPE,env=env) as cli:
            try:
                bind(cli.pid)
                payload=data['prompt'].encode('utf-8')
                while True:
                    try:
                        cli.communicate(input=payload,timeout=0.5)
                        break
                    except subprocess.TimeoutExpired:
                        payload=None
                        if failed.is_set(): return 78
                if route and (failed.is_set() or not connected.is_set()):return 78
                return cli.returncode
            finally:
                if cli.poll() is None: cli.kill()

if __name__=='__main__':
    try: sys.exit(invoke() if sys.argv[1:]==['worker'] else supervisor())
    except Exception: sys.exit(92)



