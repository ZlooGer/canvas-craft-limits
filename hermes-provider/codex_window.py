"""Supervise one Codex process. Only the loopback address crosses into its environment."""
from pathlib import Path
import os
import subprocess
import sys

sys.path.insert(0,str(Path(__file__).resolve().parent))
from login_bridge import browser_route
from proxy_rules import ProxyBook


def run(root,identity,revision,exe,*args):
    if not Path(exe).is_absolute() or Path(exe).name.lower()!='codex.exe':
        raise ValueError()
    current,route=ProxyBook(root).lookup(identity)
    if not route or current!=revision:
        raise ValueError()
    with browser_route(route,force=True) as (local,bind):
        url='http://127.0.0.1:'+str(local['port'])
        env={k:v for k,v in os.environ.items() if not k.upper().endswith('_PROXY')}
        env.update(HTTP_PROXY=url,HTTPS_PROXY=url,ALL_PROXY=url,NO_PROXY='localhost,127.0.0.1,::1')
        with subprocess.Popen([exe,*args],env=env) as child:
            try:
                bind(child.pid)
                if args in [('app-server','--listen','stdio://'),('logout',)]:
                    return child.wait(timeout=13)
                while True:
                    try:return child.wait()
                    except KeyboardInterrupt:continue  # The attached CLI handles console Ctrl+C.
            finally:
                if child.poll() is None:child.terminate()


if __name__=='__main__':
    try:sys.exit(run(*sys.argv[1:]))
    except Exception:
        print('Codex proxy unavailable. Refresh account settings.',file=sys.stderr)
        sys.exit(78)
