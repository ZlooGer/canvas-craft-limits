"""Ephemeral loopback CONNECT adapter for one authenticated sign-in. No TLS interception."""
import asyncio
import base64
import contextlib
import re
import ssl
import threading
import psutil

_TARGET=re.compile(rb'CONNECT ([A-Za-z0-9.-]{1,253}):443 HTTP/1\.[01]')


async def _connect(reader,writer,route,domain):
    user=route['username'].encode()
    secret=route['password'].encode()
    if route['scheme']=='socks5':
        mode=b'\x02' if user else b'\x00'
        writer.write(b'\x05\x01'+mode)
        await writer.drain()
        if await reader.readexactly(2)!=b'\x05'+mode:raise ConnectionError()
        if user:
            writer.write(b'\x01'+bytes([len(user)])+user+bytes([len(secret)])+secret)
            await writer.drain()
            if await reader.readexactly(2)!=b'\x01\x00':raise ConnectionError()
        writer.write(b'\x05\x01\x00\x03'+bytes([len(domain)])+domain+b'\x01\xbb')
        await writer.drain()
        reply=await reader.readexactly(4)
        if reply[:3]!=b'\x05\x00\x00':raise ConnectionError()
        size=(await reader.readexactly(1))[0] if reply[3]==3 else {1:4,4:16}[reply[3]]
        await reader.readexactly(size+2)
    else:
        address=domain+b':443'
        auth=b'\r\nProxy-Authorization: Basic '+base64.b64encode(user+b':'+secret) if user else b''
        writer.write(b'CONNECT '+address+b' HTTP/1.1\r\nHost: '+address+
                     auth+b'\r\n\r\n')
        await writer.drain()
        reply=await reader.readuntil(b'\r\n\r\n')
        if not re.match(rb'HTTP/1\.[01] 200[ \r]',reply):raise ConnectionError()


def _owned(parent,peer,local):
    if not parent or not parent.is_running():return False
    for conn in psutil.net_connections(kind='tcp4'):
        if conn.laddr==peer and conn.raddr==local and conn.pid:
            process=psutil.Process(conn.pid)
            return process==parent or (process.exe()==parent.exe() and parent in process.parents())
    return False


async def _copy(reader,writer):
    while data:=await reader.read(65536):
        writer.write(data)
        await writer.drain()


class Bridge:
    def __init__(self,route,monitor=None):
        self.route=route
        self.monitor=monitor
        self.owner=None
        self.ready=threading.Event()
        self.address=None
        self.slots=asyncio.Semaphore(32)
        self.tls=ssl.create_default_context() if route['scheme']=='https' else None

    def bind(self,pid):
        self.owner=psutil.Process(pid)

    async def handle(self,reader,writer):
        remote=None
        connecting=False
        jobs=[]
        try:
            async with self.slots:
                async with asyncio.timeout(14):
                    request=await reader.readuntil(b'\r\n\r\n')
                    m=_TARGET.fullmatch(request.split(b'\r\n',1)[0])
                    if not m or not await asyncio.to_thread(_owned,self.owner,
                            writer.get_extra_info('peername'),writer.get_extra_info('sockname')):return
                    domain=m[1]
                    if any(not label or len(label)>63 for label in domain.split(b'.')):return
                    connecting=True
                    upstream,remote=await asyncio.open_connection(self.route['host'],self.route['port'],
                            ssl=self.tls,limit=16384)
                    await _connect(upstream,remote,self.route,domain)
                    connecting=False
                    if self.monitor:self.monitor[0].set()
                    writer.write(b'HTTP/1.1 200 Connection established\r\n\r\n')
                    await writer.drain()
                jobs=[asyncio.create_task(_copy(reader,remote)),asyncio.create_task(_copy(upstream,writer))]
                await asyncio.wait(jobs,return_when=asyncio.FIRST_COMPLETED)
        except Exception:
            if connecting and self.monitor:self.monitor[1].set()
        finally:
            for job in jobs:job.cancel()
            if jobs:await asyncio.gather(*jobs,return_exceptions=True)
            if remote:remote.close()
            writer.close()

    async def listen(self):
        self.loop=asyncio.get_running_loop()
        self.stop=asyncio.Event()
        async with await asyncio.start_server(self.handle,'127.0.0.1',0,limit=16384) as server:
            self.address=dict(scheme='http',host='127.0.0.1',port=server.sockets[0].getsockname()[1],
                              username='',password='')
            self.ready.set()
            await self.stop.wait()

    def run(self):
        try:asyncio.run(self.listen(),loop_factory=asyncio.SelectorEventLoop)
        finally:self.ready.set()


@contextlib.contextmanager
def browser_route(route, *, force=False, monitor=None):
    if not route or (not force and not route['username']):
        yield route,lambda pid:None
        return
    bridge=Bridge(route,monitor)
    thread=threading.Thread(target=bridge.run,daemon=True)
    thread.start()
    try:
        if not bridge.ready.wait(5) or not bridge.address:raise ConnectionError()
        yield bridge.address,bridge.bind
    finally:
        if thread.is_alive() and hasattr(bridge,'stop'):
            bridge.loop.call_soon_threadsafe(bridge.stop.set)
        thread.join(4)
