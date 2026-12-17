"""Default browser or isolated Chrome window for Hermes' native loopback PKCE login."""
import contextlib
import dataclasses
import html
import io
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import threading
from types import SimpleNamespace
sys.path.insert(0,str(Path(__file__).resolve().parent))
import proxy_rules as rules
from login_bridge import browser_route


def options(profile,route):
    args=['--user-data-dir='+str(profile),'--no-first-run','--no-default-browser-check',
          '--disable-background-networking','--disable-extensions','--disable-quic',
          '--incognito','--new-window']
    if route is None:
        return args+['--no-proxy-server']
    rules.validate(route)
    if route['username']:raise rules.RouteError('invalid')
    host=route['host']
    if ':' in host: host='['+host+']'
    return args+['--proxy-server='+route['scheme']+'://'+host+':'+str(route['port'])]


def save(creds,book,route):
    from hermes_cli import auth_commands as ac
    provider='openai-codex'
    pool=ac.load_pool(provider)
    class BoundPool:
        def entries(self):
            return pool.entries()
        def add_entry(self,entry):
            if any(row.id==entry.id for row in pool.entries()) or book.lookup(entry.id)[0]:
                raise rules.RouteError('collision')
            # Publish the route before Hermes makes the new credential available.
            if route is not None:
                book.change(entry.id,None,route)
            saved=pool.add_entry(entry)
            if saved.id!=entry.id or book.lookup(entry.id)[1]!=route:
                raise rules.RouteError('store')
            return saved
    spec=ac._OAUTH_ADD_SPECS[provider]
    ac._OAUTH_ADD_SPECS[provider]=dataclasses.replace(spec,login=lambda _:creds)
    try:
        return ac._add_credential(SimpleNamespace(label=None),provider,BoundPool(),'oauth')
    finally:
        ac._OAUTH_ADD_SPECS[provider]=spec


def reconnect(auth,book,identity,binding):
    import time
    from authority import Authority, _claims, _pairs
    path=auth._auth_file_path()
    authority=Authority.capture(path,[identity])
    previous=authority._row(authority._rows(path),identity)
    principal=_claims(previous['access_token'])[0]
    if principal!=dict(authority._pins)[identity]:raise rules.RouteError('store')
    def commit(creds):
        tokens=creds['tokens']
        access,refresh=tokens['access_token'],tokens['refresh_token']
        current,_,expiry=_claims(access)
        if current!=principal or expiry<=time.time()+30 or not isinstance(refresh,str) or not refresh.strip():
            raise rules.RouteError('invalid')
        with auth._auth_store_lock(timeout_seconds=30,target_path=path):
            original=path.read_bytes()
            data=json.loads(original.decode('utf-8-sig'),object_pairs_hook=_pairs)
            row=authority._row(data['credential_pool']['openai-codex'],identity)
            if any(row.get(k)!=previous.get(k) for k in ('access_token','refresh_token')):
                raise rules.RouteError('store')
            if any(row.get(k) not in (None,'','https://chatgpt.com/backend-api/codex','https://chatgpt.com/backend-api/codex/')
                   for k in ('base_url','inference_base_url')):
                raise rules.RouteError('invalid')
            updated=dict(access_token=access,refresh_token=refresh,last_refresh=creds['last_refresh'])
            singleton=data.get('providers',{}).get('openai-codex',{})
            mirror=singleton.get('tokens',{})
            if all(mirror.get(k)==row.get(k) for k in ('access_token','refresh_token')):
                mirror.update(updated)
                singleton['last_refresh']=creds['last_refresh']
            row.update(updated,expires_at_ms=int(expiry*1000))
            if str(row.get('last_status','')).lower() not in ('parked','limited','exhausted','rate_limited') and str(row.get('last_error_code'))!='429':
                for key in ('last_status','last_status_at','last_error_code','last_error_reason','last_error_message','last_error_reset_at'):
                    row.pop(key,None)
            if book.lookup(identity)!=binding or path.is_symlink() or path.read_bytes()!=original:
                raise rules.RouteError('store')
            auth._save_auth_store(data,target_path=path)
    return commit


def run(root,home,project,request):
    tag=request['tag']
    if not re.fullmatch(r'Hermes-[0-9a-f-]{36}',tag): raise ValueError()
    book=rules.ProxyBook(root)
    binding=None
    if 'accountId' in request:
        identity=request['accountId']
        if set(request)!={'tag','accountId'} or not re.fullmatch('[a-fA-F0-9]{6,64}',identity):raise ValueError()
        binding=book.lookup(identity)
        route=binding[1]
    else:
        identity=None
        route=request['route']
        if route is None and request.get('direct') is not True: raise ValueError()
    if route is not None:rules.validate(route)
    chrome=None
    if route is not None:
        if os.environ.get('ProgramFiles'):
            chrome=Path(os.environ['ProgramFiles'])/'Google/Chrome/Application/chrome.exe'
        else:
            # CanvasTTY services may not inherit ProgramFiles. Only trust machine registration.
            import winreg
            try:
                chrome=Path(winreg.QueryValue(winreg.HKEY_LOCAL_MACHINE,
                    r'SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\chrome.exe'))
            except OSError:
                raise rules.RouteError('chrome') from None
        if not chrome.is_absolute() or chrome.name.lower()!='chrome.exe' or not chrome.is_file():
            raise rules.RouteError('chrome')
    book.load()
    sys.path.insert(0,project)
    os.environ['HERMES_HOME']=home
    from hermes_cli import auth,auth_codex as codex,auth_codex_browser as br
    if auth._auth_file_path().resolve()!=(Path(home)/'auth.json').resolve():raise ValueError()
    commit=reconnect(auth,book,identity,binding) if identity else None
    if route is not None:rules.test_route(route)
    with tempfile.TemporaryDirectory(prefix='hermes-signin-',ignore_cleanup_errors=True) as temp, \
         browser_route(route) as (browser,bind):
        path=Path(temp)
        opened=False
        def post(url,*,failure,**kwargs):
            if url!='https://auth.openai.com/oauth/token':raise ValueError()
            with rules.client(route,20) as c:
                return c.post(url,**kwargs)
        # Adapt only this short-lived worker. Hermes still validates state and handles PKCE.
        codex._codex_login_post=post
        child=None
        def launch(url):
            nonlocal child,opened
            if not url.startswith('https://auth.openai.com/oauth/authorize?'):raise SystemExit(2)
            if opened:return True
            if route is None:
                os.startfile(url)
                opened=True
                print('OPENED',file=sys.__stdout__,flush=True)
                return True
            if chrome is None or browser is None:raise rules.RouteError('chrome')
            args=options(path/'profile',browser)
            page=path/'start.html'
            safe=html.escape(url,quote=True)
            page.write_text(f'''<!doctype html><meta charset="utf-8"><title>{tag}</title>
              <meta name="referrer" content="no-referrer">
              <meta http-equiv="refresh" content="9;url={safe}">
              <style>body{{background:#202321;color:#eee;font:16px system-ui;padding:7%}}
              a{{color:#8edbc3}}</style><h2>Вход в Hermes</h2>
              <p>Открываем страницу авторизации OpenAI через 9 секунд.</p>
              <a href="{safe}">Перейти сейчас</a>''',encoding='utf8')
            child=subprocess.Popen([str(chrome),*args,page.as_uri()],stdin=subprocess.DEVNULL,
                                   stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
            bind(child.pid)
            opened=True
            print('OPENED',file=sys.__stdout__,flush=True)
            return True
        br.webbrowser=SimpleNamespace(open=launch)
        br._can_open_graphical_browser=lambda:True
        serve=br._serve_loopback_callback
        done=threading.Event()
        def wait(server,result,**kwargs):
            if child is None:
                server.server_close()
                raise rules.RouteError('chrome')
            def watch():
                while not done.wait(.35):
                    if child.poll() is not None:
                        if not result.get('code'):result['error']='closed'
                        return
            threading.Thread(target=watch,daemon=True).start()
            return serve(server,result,**kwargs)
        if route is not None:br._serve_loopback_callback=wait
        try:
            creds=br._codex_browser_login(open_browser=True,timeout_seconds=300)
            if not opened:raise ValueError()
            if commit:commit(creds)
            else:save(creds,book,route)
        finally:
            done.set()
            if child and child.poll() is None:
                child.terminate()
                child.wait(timeout=5)


if __name__=='__main__':
    try:
        with contextlib.redirect_stdout(io.StringIO()),contextlib.redirect_stderr(io.StringIO()):
            run(*sys.argv[1:],json.loads(sys.stdin.buffer.read(16384)))
    except rules.RouteError as exc:
        print(str(exc) if str(exc) in ('chrome','unreachable','invalid','store') else 'failed')
        sys.exit(1)
    except BaseException:
        sys.exit(1)
