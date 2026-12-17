"""Physical SDK transport gate. No credential pool, login import or foreign route."""
import secrets
import threading
import httpx
import json
import math
import os
from pathlib import Path
import time
import uuid

BASE='https://chatgpt.com/backend-api/codex'

class BoundRefusal(RuntimeError):
    """Stop locally; do not retry through a different provider or global pool."""

def is_bound_refusal(error):
    seen=set()
    while error is not None and id(error) not in seen:
        seen.add(id(error))
        if isinstance(error,BoundRefusal): return True
        error=getattr(error,'__cause__',None) or getattr(error,'__context__',None)
    return False

class BoundTransport(httpx.BaseTransport):
    def __init__(self,authority,transport=None,*,task=None,routes=None):
        self.authority=authority
        self.inner=transport if transport is not None else httpx.HTTPTransport(retries=0,trust_env=False)
        self._cursor=0
        self._exhausted={}
        self.task=task
        self.routes=routes
        self._connections={}
        self._lock=threading.RLock()

    def _route(self,identity):
        if self.routes is None:
            return self.inner,None
        from .proxy_rules import proxy
        revision,value=self.routes.lookup(identity)
        cached=self._connections.get(identity)
        if cached and cached[0]!=revision:
            self._connections.pop(identity)[1].close()
            cached=None
        if value is None:
            return self.inner,None
        if not cached:
            transport=httpx.HTTPTransport(proxy=proxy(value),retries=0,trust_env=False)
            cached=self._connections[identity]=(revision,transport)
        return cached[1],value

    def _waiting(self):
        if not self.task:return False
        path=Path(self.task['eventFile'])
        if not path.exists():return False
        try:
            if not path.is_absolute() or path.is_symlink() or path.stat().st_size>4096:raise ValueError()
            event=json.loads(path.read_text(encoding='utf-8'))
            if any(event.get(k)!=self.task[k] for k in ('taskId','groupId','revision')):raise ValueError()
            return event['resetAt'] is None or event['resetAt']>time.time()*1000
        except Exception:raise BoundRefusal('Group wait receipt is invalid') from None

    def _wait(self):
        if not self.task:return
        resets=[v for v in self._exhausted.values() if v is not None and v>time.time()]
        event={k:self.task[k] for k in ('taskId','groupId','revision')}
        event.update(version=1,eventId=str(uuid.uuid4()),resetAt=int(min(resets)*1000) if resets else None)
        path=Path(self.task['eventFile'])
        if not path.is_absolute() or path.is_symlink():raise BoundRefusal('Group wait path is invalid')
        temporary=path.with_name(path.name+'.'+str(uuid.uuid4())+'.tmp')
        try:
            with temporary.open('x',encoding='utf-8') as stream:json.dump(event,stream)
            os.replace(temporary,path)
        finally:temporary.unlink(missing_ok=True)

    def handle_request(self,request):
        url=request.url
        if (url.scheme!='https' or url.host!='chatgpt.com' or url.port not in (None,443)
                or url.username or url.password or url.path!='/backend-api/codex/responses'):
            raise BoundRefusal('Request is outside the group endpoint')
        with self._lock:
            if self._waiting():raise BoundRefusal('WAIT for the SAME group reset')
            self._exhausted={k:v for k,v in self._exhausted.items() if v is None or v>time.time()}
            identities=self.authority.identities
            route_failed=False
            # Text-only work is pinned to the current route. Never advance on a failed worker.
            single=request.headers.pop('x-local-relay-single',None)=='1'
            for _ in range(1 if single else len(identities)):
                identity=identities[self._cursor]
                if not single:self._cursor=(self._cursor+1)%len(identities)
                if identity in self._exhausted: continue
                try:
                    transport,route=self._route(identity)
                except Exception:
                    raise BoundRefusal('Proxy configuration unavailable. Direct fallback denied.') from None
                try:
                    if route is None:
                        credential=self.authority.credential(identity)
                    else:
                        credential=self.authority.credential(identity,route=route)
                except Exception:
                    if route is not None:
                        route_failed=True
                        continue
                    raise BoundRefusal('Original group authorization is unavailable') from None
                headers=httpx.Headers(request.headers)
                for name in ('authorization','proxy-authorization','chatgpt-account-id','x-api-key','api-key',
                             'cookie','openai-organization','openai-project'):
                    headers.pop(name,None)
                headers['authorization']='Bearer '+credential.key
                headers['chatgpt-account-id']=credential.account
                physical=httpx.Request(request.method,url,headers=headers,content=request.content,extensions=request.extensions)
                try:
                    if route is not None:
                        timeouts=dict(physical.extensions.get('timeout') or {})
                        timeouts['connect']=min(timeouts.get('connect') or 8,8)
                        physical.extensions['timeout']=timeouts
                    response=transport.handle_request(physical)
                except (httpx.ConnectError,httpx.ConnectTimeout,httpx.ProxyError):
                    if route is not None:
                        route_failed=True
                        continue
                    raise BoundRefusal('Group network connection failed') from None
                except Exception:
                    raise BoundRefusal('Group network request failed') from None
                if route is not None and response.status_code==407:
                    response.close()
                    route_failed=True
                    continue
                if single and response.status_code==429:
                    response.close()
                    raise BoundRefusal('Worker quota reached. Do not retry.')
                if response.status_code==429:
                    reset=None
                    try:
                        response.read()
                        error=json.loads(response.content).get('error',{})
                        value=error.get('resets_at')
                        if error.get('type')=='usage_limit_reached' and type(value) in (int,float) and math.isfinite(value) and time.time()<value<253402300800:reset=value
                    except Exception:pass
                    self._exhausted[identity]=reset
                    response.close()
                    continue
                if 300<=response.status_code<400:
                    response.close()
                    raise BoundRefusal('Group endpoint redirect is forbidden')
                self._cursor=identities.index(identity)
                return response
            if single:raise BoundRefusal('Worker route unavailable. Do not retry.')
            if route_failed:
                raise BoundRefusal('No available route or authorization in this group. Check proxy settings.')
            self._wait()
            raise BoundRefusal('All accounts of this frozen group are unavailable; WAIT for the SAME group')

    def close(self):
        with self._lock:
            for _,connection in self._connections.values():
                connection.close()
            self._connections.clear()
            self.inner.close()

def make_client(authority,*,transport=None,task=None,routes=None):
    # The SDK caches only an opaque route marker. The real bearer is read and
    # injected by BoundTransport for each physical send, including SDK retries.
    from openai import OpenAI
    http_client=httpx.Client(transport=BoundTransport(authority,transport,task=task,routes=routes),timeout=30,
                            follow_redirects=False,trust_env=False)
    client=OpenAI(api_key='agent-limits-route-'+secrets.token_hex(16),base_url=BASE,
                  http_client=http_client,max_retries=0)
    client.relay_single_route=True
    return client
