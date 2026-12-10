"""Physical SDK transport gate. No credential pool, login import or foreign route."""
import secrets
import threading
import httpx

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
    def __init__(self,authority,transport=None):
        self.authority=authority
        self.inner=transport if transport is not None else httpx.HTTPTransport(retries=0,trust_env=False)
        self._cursor=0
        self._exhausted=set()
        self._lock=threading.RLock()

    def handle_request(self,request):
        url=request.url
        if (url.scheme!='https' or url.host!='chatgpt.com' or url.port not in (None,443)
                or url.username or url.password or url.path!='/backend-api/codex/responses'):
            raise BoundRefusal('Request is outside the group endpoint')
        with self._lock:
            identities=self.authority.identities
            for _ in identities:
                identity=identities[self._cursor]
                self._cursor=(self._cursor+1)%len(identities)
                if identity in self._exhausted: continue
                try:
                    credential=self.authority.credential(identity)
                except Exception:
                    raise BoundRefusal('Original group authorization is unavailable') from None
                headers=httpx.Headers(request.headers)
                for name in ('authorization','proxy-authorization','chatgpt-account-id','x-api-key','api-key',
                             'cookie','openai-organization','openai-project'):
                    headers.pop(name,None)
                headers['authorization']='Bearer '+credential.key
                headers['chatgpt-account-id']=credential.account
                physical=httpx.Request(request.method,url,headers=headers,content=request.content,extensions=request.extensions)
                try:
                    response=self.inner.handle_request(physical)
                except Exception:
                    raise BoundRefusal('Group network request failed') from None
                if response.status_code==429:
                    self._exhausted.add(identity)
                    response.close()
                    continue
                if 300<=response.status_code<400:
                    response.close()
                    raise BoundRefusal('Group endpoint redirect is forbidden')
                self._cursor=identities.index(identity)
                return response
            raise BoundRefusal('All accounts of this frozen group are unavailable')

    def close(self): self.inner.close()

def make_client(authority,*,transport=None):
    # The SDK caches only an opaque route marker. The real bearer is read and
    # injected by BoundTransport for each physical send, including SDK retries.
    from openai import OpenAI
    http_client=httpx.Client(transport=BoundTransport(authority,transport),timeout=30,
                            follow_redirects=False,trust_env=False)
    return OpenAI(api_key='agent-limits-route-'+secrets.token_hex(16),base_url=BASE,
                  http_client=http_client,max_retries=0)
