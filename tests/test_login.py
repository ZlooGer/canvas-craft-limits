"""All OAuth responses simulated. Only temporary Hermes home and fake identities."""
import os,sys,json,uuid,tempfile,contextlib,io
from pathlib import Path
from unittest.mock import patch
from urllib.parse import urlparse,parse_qs
import html,re
import httpx
root=Path(__file__).resolve().parents[1]
package=Path(os.environ.get('PROXY_TEST_PLUGIN',root))/'hermes-provider'
sys.path.insert(0,str(package))
import login_window as login
project=Path(os.environ['LOCALAPPDATA'])/'hermes/hermes-agent'
sys.path.insert(0,str(project))
with tempfile.TemporaryDirectory(dir=root/'.artifacts',ignore_cleanup_errors=True) as temp:
    home=Path(temp).resolve()
    os.environ.update(HERMES_HOME=str(home),USERPROFILE=str(home),HOME=str(home),HERMES_DISABLE_LAZY_INSTALLS='1')
    (home/'auth.json').write_text('{"credential_pool":{"openai-codex":[]}}')
    from hermes_cli import auth,auth_codex_browser as br
    assert auth._auth_file_path().resolve()==home/'auth.json'
    route=dict(scheme='http',host='127.0.0.1',port=8282,username='sampleuser',password='never-display')
    tag='Hermes-'+str(uuid.uuid4())
    before=(home/'auth.json').read_bytes()
    def fake_login(**kwargs):
        assert br.webbrowser.open('https://auth.openai.com/oauth/authorize?fixture')
        return {'fixture':True}
    with patch.dict(os.environ,ProgramFiles=str(home/'absent')), patch.object(os,'startfile') as start, patch.object(br,'_codex_browser_login',fake_login), patch.object(login,'save') as saved:
        login.run(str(home),str(home),str(project),dict(tag=tag,direct=True,route=None))
        start.assert_called_once_with('https://auth.openai.com/oauth/authorize?fixture')
        saved.assert_called_once()
    with patch.dict(os.environ,ProgramFiles=str(home/'absent')), \
         patch.object(login.subprocess,'Popen') as spawn, patch.object(login.rules,'test_route') as probe:
        for candidate,expected in [(dict(route,password=''),'invalid'),(dict(route,username=''),'invalid'),(route,'chrome')]:
            try:login.run(str(home),str(home),str(project),dict(tag=tag,direct=False,route=candidate))
            except login.rules.RouteError as exc:assert str(exc)==expected,(str(exc),expected)
            else:raise AssertionError('missing Chrome accepted')
        spawn.assert_not_called()
        probe.assert_not_called()
        assert (home/'auth.json').read_bytes()==before
    try:login.options(home,dict(route,scheme='socks5'))
    except login.rules.RouteError as exc:assert str(exc)=='invalid'
    else:raise AssertionError()
    seen=[]
    def mockpost(request):
        assert request.url==httpx.URL('https://auth.openai.com/oauth/token')
        assert b'code_verifier=' in request.content
        seen.append('post')
        return httpx.Response(200,json={'access_token':'fixture-only','refresh_token':'mock-refresh'})
    def client(r,t):
        assert r==route
        return httpx.Client(transport=httpx.MockTransport(mockpost))
    class Window:
        def __init__(self,args,**kwargs):
            assert all(route[k] not in str(args) for k in ('username','password'))
            self.pid=os.getpid()
            assert any(a.startswith('--proxy-server=http://127.0.0.1:') and not a.endswith(':8282') for a in args)
            assert '--incognito' in args and '--no-proxy-server' not in args
            page=Path.from_uri(args[-1]).read_text('utf8')
            assert '<title>'+tag+'</title>' in page
            link=html.unescape(re.search(r'href="([^"]+)',page)[1])
            seen.append(parse_qs(urlparse(link).query)['state'][0])
        def terminate(self):seen.append('closed')
        def poll(self):return None
        def wait(self,timeout):pass
    def callback(server,result,**kwargs):
        server.server_close()
        return dict(state=seen[0],code='mock')
    with patch.object(br,'_bind_loopback_callback_server') as bind,patch.object(br,'_serve_loopback_callback',callback), \
         patch.object(login.rules,'test_route') as test,patch.object(login.rules,'client',client), \
         patch.object(login.subprocess,'Popen',Window),contextlib.redirect_stdout(io.StringIO()):
        bind.return_value.server_address=('127.0.0.1',1455)
        # CanvasTTY starts plugin services without ProgramFiles.
        fake=home/'Google/Chrome/Application/chrome.exe'
        fake.parent.mkdir(parents=True)
        fake.touch()
        with patch.dict(os.environ,ProgramFiles=str(home)):
            login.run(str(home),str(home),str(project),dict(tag=tag,direct=False,route=route))
        test.assert_called_once_with(route)
    assert seen[1:]==['post','closed']
    entries=json.loads((home/'auth.json').read_text('utf8'))['credential_pool']['openai-codex']
    assert len(entries)==1 and entries[0]['access_token']=='fixture-only'
    assert login.rules.ProxyBook(home).lookup(entries[0]['id'])[1]==route
    assert route['password'] not in (home/'auth.json').read_text('utf8')
    print('PASS native Hermes PKCE with simulated browser, loopback and token reply. Real isolated pool and DPAPI binding.')
