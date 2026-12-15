"""Windows. Uses a fake model provider, fresh CODEX_HOME and a rejecting local proxy."""
import psutil
import http.server,os,subprocess,sys,tempfile,threading,unittest,base64,json
from pathlib import Path
provider=Path(__file__).resolve().parents[1]/'hermes-provider'
sys.path.insert(0,str(provider))
from proxy_rules import ProxyBook,codex_route,RouteError

def row(identity,address):
    body=base64.urlsafe_b64encode(json.dumps(dict(email=address)).encode()).decode()
    return dict(id=identity,auth_type='oauth',access_token='fake.'+body+'.fake')

class Routes(unittest.TestCase):
    def setUp(self):
        temp=tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.addCleanup(temp.cleanup)
        self.root=Path(temp.name)
        self.book=ProxyBook(self.root)
        self.auth=self.root/'hermes.json'

    def assign(self,port):
        r=dict(scheme='http',host='127.0.0.1',port=port,username='test',password='fixture-secret')
        return self.book.change('aabbcc',None,r)['revision']

    def test_identity(self):
        revision=self.assign(1234)
        def save(*rows):
            self.auth.write_text(json.dumps(dict(credential_pool={'openai-codex':rows})))
        email='a@example.invalid'
        entry=row('aabbcc',email)
        save(row('123456','other@example.invalid'),entry)
        self.assertEqual(codex_route(self.book,self.auth,email.upper()),
                         dict(configured=True,accountId='aabbcc',revision=revision))
        self.assertFalse(codex_route(self.book,self.auth,'other@example.invalid')['configured'])
        for rows in [(entry,row('112233',email)),(),(row('aabbcc',None),)]:
            save(*rows)
            with self.assertRaises(RouteError):codex_route(self.book,self.auth,email)

    def test_native(self):
        exe=next((Path(os.environ['LOCALAPPDATA'])/'OpenAI/Codex/bin').rglob('codex.exe'))
        events=[]
        received=threading.Event()
        class Handler(http.server.BaseHTTPRequestHandler):
            def log_message(self,*a):pass
            def do_CONNECT(self):
                events.append((self.path,self.headers.get('Proxy-Authorization')))
                self.send_error(403)
                if self.path=='codex-test.invalid:443':received.set()
        with http.server.ThreadingHTTPServer(('127.0.0.1',0),Handler) as server:
            threading.Thread(target=server.serve_forever,daemon=True).start()

            rev=self.assign(server.server_port)
            env={k:v for k,v in os.environ.items() if not k.startswith(('CODEX','OPENAI'))}
            env.update(CODEX_HOME=str(self.root),HTTPS_PROXY='http://127.0.0.1:1',NO_PROXY='*',FIXTURE_KEY='dummy')
            (self.root/'config.toml').write_text('''model_provider="fixture"
[model_providers.fixture]
name="test"
base_url="https://codex-test.invalid/v1"
env_key="FIXTURE_KEY"
wire_api="responses"
request_max_retries=0
stream_max_retries=0
''')
            def invoke(revision):
                return subprocess.Popen([sys.executable,'-I','-B',provider/'codex_window.py',self.root,
                    'aabbcc',revision,exe,'exec','--ephemeral','--skip-git-repo-check','--model','dummy','test'],
                    cwd=self.root,env=env,stdin=subprocess.DEVNULL,stdout=subprocess.PIPE,stderr=subprocess.PIPE)
            try:
                stale=invoke('stale')
                stale.communicate(timeout=10)
                self.assertEqual(stale.returncode,78)
                self.assertFalse(events)
                worker=invoke(rev)
                try:
                    self.assertTrue(received.wait(12))
                finally:
                    if worker.poll() is None:
                        for process in psutil.Process(worker.pid).children(recursive=True):
                            if process.name().lower()=='codex.exe':process.terminate()
                    out,err=worker.communicate(timeout=10)
                self.assertNotIn(b'fixture-secret',out+err)
            finally:server.shutdown()
            expected='Basic '+base64.b64encode(b'test:fixture-secret').decode()
            self.assertIn(('codex-test.invalid:443',expected),events)


if __name__=='__main__':unittest.main()
