import sys,importlib.util,types,tempfile,json,time,base64,os,unittest,threading,socketserver,ssl,socket,datetime
from contextlib import contextmanager,nullcontext
from unittest.mock import patch
from pathlib import Path
import httpx
from cryptography import x509
from cryptography.hazmat.primitives import serialization,hashes
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.x509.oid import NameOID
ROOT=Path(__file__).resolve().parents[1]
PACKAGE=Path(sys.argv.pop(1)).resolve() if len(sys.argv)>1 and not sys.argv[1].startswith('-') else ROOT/'hermes-provider'
hermes=Path(os.environ['LOCALAPPDATA'])/'hermes/hermes-agent'
sys.path.insert(0,str(hermes))
fake=types.ModuleType('fixture');fake.__path__=[str(PACKAGE)];sys.modules['fixture']=fake
from fixture import proxy_rules as pr
from fixture.guarded_client import BoundTransport,BoundRefusal,BASE
from fixture.renewal import Renewal,RenewalUnavailable
from fixture.authority import Authority
A,B,C='aaa111','bbb222','ccc333'
def route(port=8888,scheme='http'):
    return dict(scheme=scheme,host='127.0.0.1',port=port,username='sample',password='never-display-001')
def token(exp):
    claims={'https://api.openai.com/auth':{'chatgpt_account_id':'test'},'sub':'a','iss':'fixture','exp':exp}
    return 'fake.'+base64.urlsafe_b64encode(json.dumps(claims).encode()).decode().strip('=')+'.fake'
def setup_tls(folder):
    key=rsa.generate_private_key(public_exponent=65537,key_size=2048)
    subject=x509.Name([x509.NameAttribute(NameOID.COMMON_NAME,'Local fixture')])
    now=datetime.datetime.now(datetime.timezone.utc)
    cert=(x509.CertificateBuilder().subject_name(subject).issuer_name(subject).public_key(key.public_key()).serial_number(10)
        .not_valid_before(now-datetime.timedelta(minutes=1)).not_valid_after(now+datetime.timedelta(hours=1))
        .add_extension(x509.SubjectAlternativeName([x509.DNSName('chatgpt.com'),x509.DNSName('auth.openai.com')]),False)
        .sign(key,hashes.SHA256()))
    pem=cert.public_bytes(serialization.Encoding.PEM)
    (folder/'fixture.pem').write_bytes(pem+key.private_bytes(serialization.Encoding.PEM,serialization.PrivateFormat.PKCS8,serialization.NoEncryption()))
    server=ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    server.load_cert_chain(folder/'fixture.pem')
    verify=ssl.create_default_context(cadata=pem.decode('ascii'))
    return server,verify
def read_header(sock):
    data=b''
    while not data.endswith(b'\r\n\r\n'):
        byte=sock.recv(1)
        if not byte or len(data)>65536:raise ValueError()
        data+=byte
    return data
@contextmanager
def local_proxy(context,reply,mode='ok'):
    seen=[]
    class Handler(socketserver.BaseRequestHandler):
        def handle(self):
            s=self.request
            s.settimeout(4)
            if mode=='socks':
                header=s.recv(2)
                s.recv(header[1]);s.sendall(b'\x05\x02')
                user=s.recv(2);s.recv(user[1]);size=s.recv(1)[0];s.recv(size)
                s.sendall(b'\x01\x00')
                s.recv(4);size=s.recv(1)[0]
                seen.append(s.recv(size));s.recv(2)
                s.sendall(b'\x05\x00\x00\x01\x7f\x00\x00\x01\x01\xbb')
            else:
                seen.append(read_header(s))
                if mode=='deny':
                    s.sendall(b'HTTP/1.1 407 Proxy Authentication Required\r\nContent-Length: 0\r\n\r\n')
                    return
                s.sendall(b'HTTP/1.1 200 Connection established\r\n\r\n')
            with context.wrap_socket(s,server_side=True) as tunnel:
                seen.append(read_header(tunnel))
                if mode=='disconnect':return
                payload=json.dumps(reply).encode()
                tunnel.sendall(b'HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: '+str(len(payload)).encode()+b'\r\n\r\n'+payload)
    with socketserver.ThreadingTCPServer(('127.0.0.1',0),Handler) as server:
        t=threading.Thread(target=server.serve_forever,args=(.04,),daemon=True);t.start()
        try:yield server.server_address[1],seen
        finally:server.shutdown();t.join()

class Tests(unittest.TestCase):
    def setUp(self):
        tmp=tempfile.TemporaryDirectory(dir=ROOT/'.artifacts')
        self.addCleanup(tmp.cleanup)
        self.root=Path(tmp.name)
        self.book=pr.ProxyBook(self.root)
        self.authority=types.SimpleNamespace(identities=[A,B,C],credential=lambda i,**kwargs:types.SimpleNamespace(key='fake-'+i,account='id-'+i))
        self.direct=[]
        def direct(request):
            self.direct.append(request.headers['chatgpt-account-id'])
            return httpx.Response(200,json={'direct':True})
        self.transport=BoundTransport(self.authority,httpx.MockTransport(direct),routes=self.book)
        self.client=httpx.Client(transport=self.transport,trust_env=False)
        self.addCleanup(self.client.close)
        self.auth=self.root/'auth.json'
        entry=dict(id=A,auth_type='oauth',access_token=token(time.time()-60),refresh_token='dummyrefresh')
        self.auth.write_text(json.dumps({'credential_pool':{'openai-codex':[entry]}}),'utf8')
    def send(self):
        return self.client.post(BASE+'/responses',content=b'{}',headers={'Proxy-Authorization':'must-not-leak'}).json()
    def test_secret_store_and_revision(self):
        result=self.book.change(A,None,route())
        self.assertNotIn('password',result)
        self.assertNotIn(b'never-display',self.book.file.read_bytes())
        self.assertEqual(self.book.lookup(A)[1],route())
        self.assertEqual(self.book.lookup(B),(None,None))
        with self.assertRaises(pr.RouteError):self.book.change(A,None,route(8080))
        self.book.change(A,result['revision'],None)
        self.assertEqual(self.book.load(),{})
    def test_bad_store_never_direct(self):
        self.book.change(A,None,route())
        self.book.file.write_bytes(b'broken')
        with self.assertRaises(BoundRefusal):self.send()
        self.book.file.unlink()
        with self.assertRaises(BoundRefusal):self.send()
        self.assertEqual(self.direct,[])
    def test_validation(self):
        for invalid in [dict(scheme='ftp'),dict(host='user@host'),dict(host='host/path'),dict(port=0),dict(port=True),dict(username='a:b'),dict(password=''),dict(host='host\n')]:
            with self.assertRaises(pr.RouteError):pr.validate({**route(),**invalid})
        for scheme in ['http','https','socks5']:
            self.assertEqual(pr.proxy(route(9090,scheme)).url.scheme,scheme)
    def test_skip_middle_with_407(self):
        self.transport._cursor=1
        with local_proxy(None,{},'deny') as (port,seen):
            self.book.change(B,None,route(port))
            self.assertTrue(self.send()['direct'])
            self.assertEqual(self.direct,['id-'+C])
            self.assertEqual(len(seen),1)
            self.assertNotIn(b'Bearer',seen[0])
            self.assertIn(b'Proxy-Authorization: Basic',seen[0])
    def test_all_down_no_quota_or_direct(self):
        with socket.socket() as s:
            s.bind(('127.0.0.1',0))
            for i in self.authority.identities:self.book.change(i,None,route(s.getsockname()[1]))
            with self.assertRaisesRegex(BoundRefusal,'No available route'):self.send()
            self.assertFalse(self.transport._exhausted)
            self.assertFalse(self.direct)
    def test_http_and_socks_auth_and_route_updates(self):
        context,verify=setup_tls(self.root)
        with patch('httpx._transports.default.create_ssl_context',return_value=verify):
            for mode in ('ok','socks'):
                with local_proxy(context,{'model':'ok'},mode) as (port,seen):
                    initial=self.book.change(A,self.book.lookup(A)[0],route(port,'socks5' if mode=='socks' else 'http'))
                    with patch.dict(os.environ,{'NO_PROXY':'*'}):
                        self.assertEqual(self.send()['model'],'ok')
                    self.assertIn(b'chatgpt.com',seen[0])
                    self.assertIn(b'Bearer fake-aaa111',seen[1])
                    self.assertNotIn(b'proxy-authorization',seen[1].lower())
                    self.assertFalse(self.direct)
            self.book.change(A,initial['revision'],None)
            self.assertTrue(self.send()['direct'])
            self.assertEqual(self.direct,['id-'+A])
    def test_after_send_no_replay(self):
        context,verify=setup_tls(self.root)
        with patch('httpx._transports.default.create_ssl_context',return_value=verify),local_proxy(context,{},'disconnect') as (port,seen):
            self.book.change(A,None,route(port))
            with self.assertRaises(BoundRefusal):self.send()
            self.assertEqual(len(seen),2)
            self.assertFalse(self.direct)
    def test_refresh_through_proxy(self):
        context,verify=setup_tls(self.root)
        source=Renewal(Authority.capture(self.auth,[A]),self.root/'receipts',lock=lambda **kw:nullcontext())
        result={'access_token':token(time.time()+600),'refresh_token':'dummynew'}
        with patch('httpx._transports.default.create_ssl_context',return_value=verify),local_proxy(context,result) as (port,seen):
            self.assertEqual(source.credential(A,route=route(port)).key,result['access_token'])
            self.assertIn(b'auth.openai.com:443',seen[0])
            self.assertIn(b'POST /oauth/token',seen[1])
            self.assertFalse(source._receipt(A).exists())
    def test_refresh_denial_no_replay(self):
        source=Renewal(Authority.capture(self.auth,[A]),self.root/'receipts',lock=lambda **kw:nullcontext())
        with local_proxy(None,{},'deny') as (port,seen):
            with self.assertRaises(RenewalUnavailable):source.credential(A,route=route(port))
            self.assertNotIn(b'dummyrefresh',seen[0])
            self.assertFalse(source._receipt(A).exists())
    def test_redeem(self):
        import uuid
        context,verify=setup_tls(self.root)
        payload={'rate_limit_reset_credits':{'available_count':2},'code':'reset'}
        with patch('httpx._transports.default.create_ssl_context',return_value=verify),local_proxy(context,payload) as (port,seen):
            self.book.change(A,None,route(port))
            bank=pr.usage(self.book,self.auth,hermes)[0]['bank']
            args=dict(accountId=A,stamp='stale',confirmed=True,requestId=str(uuid.uuid4()))
            self.assertEqual(pr.redeem(self.book,self.auth,hermes,args)['outcome'],'targetChanged')
            self.assertFalse(any(b'POST ' in x for x in seen))
            args['stamp']=bank['stamp']
            self.assertEqual(pr.redeem(self.book,self.auth,hermes,args)['outcome'],'reset')
            self.assertEqual(sum(b'POST /backend-api/wham/rate-limit-reset-credits/consume ' in x for x in seen),1)
    def test_usage_and_check(self):
        context,verify=setup_tls(self.root)
        with patch('httpx._transports.default.create_ssl_context',return_value=verify),local_proxy(context,{'rate_limit':{}}) as (port,seen):
            self.book.change(A,None,route(port))
            rows=pr.usage(self.book,self.auth,hermes)
            self.assertEqual(rows[0]['proxied'],True)
            self.assertIn(b'GET /backend-api/wham/usage',seen[1])
            self.assertTrue(pr.test_route(route(port))['ok'])
            self.assertIn(b'HEAD /backend-api/wham/usage',seen[3])
            self.assertNotIn(b'authorization',seen[3].lower())
if __name__=='__main__':unittest.main(verbosity=2)
