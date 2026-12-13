"""No outside provider: local test proxy returns a synthetic document for a reserved name."""
from pathlib import Path
import tempfile,sys,os,subprocess,http.server,threading,uuid
root=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(Path(os.environ.get('PROXY_TEST_PLUGIN',root))/'hermes-provider'))
import login_window
chrome=Path(os.environ['ProgramFiles'])/'Google/Chrome/Application/chrome.exe'
marker=uuid.uuid4().hex
seen=[]
class Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self,*a):pass
    def do_CONNECT(self):self.send_error(403)
    def do_GET(self):
        if self.path!='http://hermes-routing-test.invalid/check':
            self.send_error(404)
            return
        seen.append(self.path)
        self.send_response(200)
        self.send_header('Content-type','text/html')
        self.end_headers()
        self.wfile.write(marker.encode())
with http.server.ThreadingHTTPServer(('127.0.0.1',0),Handler) as server:
    threading.Thread(target=server.serve_forever,daemon=True).start()
    try:
        route=dict(scheme='http',host='127.0.0.1',port=server.server_port,username='',password='')
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as temp:
            args=login_window.options(Path(temp)/'profile',route)
            response=subprocess.run([chrome,*args,'--headless=new','--dump-dom','http://hermes-routing-test.invalid/check'],
                                    capture_output=True,timeout=18)
            assert seen and marker.encode() in response.stdout
            print('PASS Chrome loaded synthetic page through the local proxy with the worker flags')
    finally:server.shutdown()
