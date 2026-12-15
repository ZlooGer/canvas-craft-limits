"""Six routes. Real Chrome, local TLS proxy and local TLS origin, generated test certificate only."""
import asyncio,base64,os,tempfile,sys,hashlib,uuid,subprocess,ssl,ipaddress,socket
from contextlib import ExitStack
from pathlib import Path
from unittest.mock import patch
root=Path(__file__).resolve().parents[1]
package=Path(os.environ.get('PROXY_TEST_PLUGIN',root))/'hermes-provider'
sys.path[:0]=[str(package),str(root/'tests')]
import login_window as login
from cryptography import x509
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.hazmat.primitives import hashes
import datetime
domain=b'hermes-routing-test.invalid'
URL='https://'+domain.decode()+'/check'
chrome=Path(os.environ['ProgramFiles'])/'Google/Chrome/Application/chrome.exe'
def tls(folder):
    key=rsa.generate_private_key(public_exponent=65537,key_size=2048)
    name=x509.Name([x509.NameAttribute(x509.NameOID.COMMON_NAME,'Local fixture')])
    now=datetime.datetime.now(datetime.timezone.utc)
    cert=(x509.CertificateBuilder().subject_name(name).issuer_name(name).public_key(key.public_key()).serial_number(10)
        .not_valid_before(now-datetime.timedelta(minutes=1)).not_valid_after(now+datetime.timedelta(hours=1))
        .add_extension(x509.SubjectAlternativeName([x509.DNSName(domain.decode()),x509.IPAddress(ipaddress.ip_address('127.0.0.1'))]),False)
        .sign(key,hashes.SHA256()))
    pem=cert.public_bytes(serialization.Encoding.PEM)
    (folder/'fixture.pem').write_bytes(pem+key.private_bytes(serialization.Encoding.PEM,serialization.PrivateFormat.PKCS8,serialization.NoEncryption()))
    server=ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    server.load_cert_chain(folder/'fixture.pem')
    verify=ssl.create_default_context(cadata=pem.decode('ascii'))
    pub=key.public_key().public_bytes(serialization.Encoding.DER,serialization.PublicFormat.SubjectPublicKeyInfo)
    return server,verify,base64.b64encode(hashlib.sha256(pub).digest()).decode()

async def check(scheme,auth,folder):
    secret=b'fixturePass1234'
    marker=uuid.uuid4().hex.encode()
    seen=[]
    errors=[]
    server,verify,pin=tls(folder)
    async def proxy(reader,writer):
        try:
            if scheme=='socks5':
                a=await reader.readexactly(2)
                methods=await reader.readexactly(a[1])
                assert a[0]==5 and (2 if auth else 0) in methods
                writer.write(b'\x05\x02' if auth else b'\x05\x00')
                if auth:
                    u=await reader.readexactly(2)
                    assert u[0]==1 and await reader.readexactly(u[1])==b'sample'
                    assert await reader.readexactly((await reader.readexactly(1))[0])==secret
                    writer.write(b'\x01\x00')
                prefix=await reader.readexactly(4)
                if prefix!=b'\x05\x01\x00\x03':return
                host=await reader.readexactly((await reader.readexactly(1))[0])
                port=await reader.readexactly(2)
                if host!=domain or port!=b'\x01\xbb':return
                writer.write(b'\x05\x00\x00\x01\x7f\x00\x00\x01\x01\xbb')
            else:
                h=await reader.readuntil(b'\r\n\r\n')
                if not h.startswith(b'CONNECT '+domain+b':443 '):return
                assert (b'proxy-authorization: basic '+base64.b64encode(b'sample:'+secret).lower() in h.lower())==auth
                writer.write(b'HTTP/1.1 200 Connection established\r\n\r\n')
            await writer.drain()
            await writer.start_tls(server,ssl_handshake_timeout=4)
            h=await reader.readuntil(b'\r\n\r\n')
            assert b'proxy-authorization' not in h.lower() and secret not in h
            seen.append(h.split(b' ')[0])
            writer.write(b'HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: 32\r\nConnection: close\r\n\r\n'+(marker if h.startswith(b'GET') else b''))
            await writer.drain()
        except (ConnectionError,asyncio.IncompleteReadError):pass
        except Exception as e:errors.append(type(e).__name__)
        finally:writer.close()
    async with await asyncio.start_server(proxy,'127.0.0.1',0,ssl=server if scheme=='https' else None) as listener:
        route=dict(scheme=scheme,host='127.0.0.1',port=listener.sockets[0].getsockname()[1],
                   username='sample' if auth else '',password=secret.decode() if auth else '')
        with ExitStack() as stack:
            stack.enter_context(patch.object(login.rules,'USAGE',URL))
            stack.enter_context(patch('httpx._transports.default.create_ssl_context',return_value=verify))
            stack.enter_context(patch('ssl.create_default_context',return_value=verify))
            assert (await asyncio.to_thread(login.rules.test_route,route))['ok']
            browser,bind=stack.enter_context(login.browser_route(route))
            args=login.options(folder/marker.decode(),browser)
            assert all(secret.decode() not in arg for arg in args)
            proc=subprocess.Popen([chrome,*args,'--headless=new','--ignore-certificate-errors-spki-list='+pin,'--dump-dom',URL],
                        stdout=subprocess.PIPE,stderr=subprocess.DEVNULL)
            bind(proc.pid)
            try:
                if auth:
                    def outsider():
                        with socket.create_connection(('127.0.0.1',browser['port']),3) as s:
                            s.sendall(b'CONNECT '+domain+b':443 HTTP/1.1\r\n\r\n')
                            try:assert not s.recv(64)
                            except ConnectionResetError:pass
                    await asyncio.to_thread(outsider)
                out,_=await asyncio.to_thread(proc.communicate,timeout=14)
                assert marker in out and b'GET' in seen and b'HEAD' in seen and not errors,(scheme,auth,seen,errors)
            finally:
                if proc.poll() is None:proc.kill();proc.wait()
        listener.abort_clients()
        if auth:
            with socket.socket() as sock:sock.settimeout(.3);assert sock.connect_ex(('127.0.0.1',browser['port']))!=0
        print('PASS',scheme,'password' if auth else 'anonymous','preflight + Chrome',flush=True)
async def main():
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as temp:
        for scheme in ['socks5','http','https']:
            for auth in [True,False]:await check(scheme,auth,Path(temp))
asyncio.run(main(),loop_factory=asyncio.SelectorEventLoop)
