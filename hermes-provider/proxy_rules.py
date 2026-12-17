"""Per-Hermes-account routes. Decrypt only in the owning Windows account."""
from pathlib import Path
import base64
import ipaddress
import hashlib
import json
import os
import re
import sys
import tempfile
import uuid

import httpx

USAGE='https://chatgpt.com/backend-api/wham/usage'


class RouteError(Exception):
    pass


def validate(value):
    if not isinstance(value,dict) or set(value)!={'scheme','host','port','username','password'}:
        raise RouteError('invalid')
    host,port=value['host'],value['port']
    if value['scheme'] not in ('http','https','socks5') or type(port)!=int or not 1<=port<=65535:
        raise RouteError('invalid')
    if not isinstance(host,str) or not 1<=len(host)<=253 or not host.isascii() or '%' in host:
        raise RouteError('invalid')
    try:
        ipaddress.ip_address(host)
    except ValueError:
        if not all(re.fullmatch(r'[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?',part) for part in host.split('.')):
            raise RouteError('invalid') from None
    for field in ('username','password'):
        s=value[field]
        if not isinstance(s,str) or len(s.encode('utf8'))>255 or any(ord(c)<32 or ord(c)==127 for c in s):
            raise RouteError('invalid')
    if bool(value['username'])!=bool(value['password']) or ':' in value['username']:
        raise RouteError('invalid')
    return value


def proxy(value):
    if value is None:
        return None
    validate(value)
    url=httpx.URL(scheme=value['scheme'],host=value['host'],port=value['port'])
    auth=(value['username'],value['password']) if value['username'] else None
    return httpx.Proxy(url,auth=auth)


def client(value,timeout=8):
    return httpx.Client(proxy=proxy(value),trust_env=False,follow_redirects=False,timeout=timeout)


def public(record):
    if record is None:
        return {'configured':False,'revision':None}
    value=record['route']
    return dict(configured=True,revision=record['revision'],authenticated=bool(value['username']),
                scheme=value['scheme'],host=value['host'],port=value['port'])


class ProxyBook:
    def __init__(self,root):
        self.root=Path(root)
        if not self.root.is_absolute():
            raise RouteError('store')
        self.file=self.root/'hermes-proxies.bin'
        self.marker=self.root/'hermes-proxies.required'

    def load(self):
        try:
            if self.root.is_symlink() or self.file.is_symlink() or self.marker.is_symlink():
                raise ValueError()
            try:
                info=self.file.stat()
            except FileNotFoundError:
                try:
                    self.marker.stat()
                except FileNotFoundError:
                    return {}
                raise ValueError()
            if info.st_size>1048576 or not self.file.is_file():
                raise ValueError()
            import win32crypt
            data=json.loads(win32crypt.CryptUnprotectData(self.file.read_bytes(),None,None,None,1)[1])
            if data['version']!=1 or not isinstance(data['accounts'],dict):
                raise ValueError()
            for identity,record in data['accounts'].items():
                if not re.fullmatch('[a-fA-F0-9]{6,64}',identity) or not uuid.UUID(record['revision']):
                    raise ValueError()
                validate(record['route'])
            return data['accounts']
        except Exception:
            raise RouteError('store') from None

    def lookup(self,identity):
        record=self.load().get(identity)
        if record is None:
            return None,None
        return record['revision'],record['route']

    def change(self,identity,revision,value):
        import win32crypt,msvcrt
        self.root.mkdir(parents=True,exist_ok=True)
        if not re.fullmatch('[a-fA-F0-9]{6,64}',identity):
            raise RouteError('invalid')
        if value is not None:
            validate(value)
        with (self.root/'hermes-proxies.lock').open('a+b') as lock:
            lock.seek(0)
            msvcrt.locking(lock.fileno(),msvcrt.LK_NBLCK,1)
            rows=self.load()
            if rows.get(identity,{}).get('revision')!=revision:
                raise RouteError('conflict')
            if value is None:
                rows.pop(identity,None)
            else:
                rows[identity]=dict(revision=str(uuid.uuid4()),route=value)
            sealed=win32crypt.CryptProtectData(json.dumps(dict(version=1,accounts=rows),ensure_ascii=False).encode(),
                                             'Hermes account routes',None,None,None,1)
            if len(sealed)>1048576:
                raise RouteError('store')
            with tempfile.NamedTemporaryFile(dir=self.root,delete=False) as out:
                out.write(sealed)
                out.flush()
                os.fsync(out.fileno())
            try:
                self.marker.touch()
                os.replace(out.name,self.file)
            finally:
                Path(out.name).unlink(missing_ok=True)
            if self.load()!=rows:
                raise RouteError('store')
            if not rows:
                self.file.unlink()
                self.marker.unlink()
            return public(rows.get(identity))


def test_route(value):
    if value is None:
        raise RouteError('invalid')
    validate(value)
    try:
        with client(value) as session:
            with session.stream('HEAD',USAGE) as response:
                if response.status_code==407 or response.status_code>=500:
                    raise RouteError('unreachable')
                return {'ok':True,'status':response.status_code}
    except Exception:
        raise RouteError('unreachable') from None


def credit_summary(payload,token):
    raw=payload.get('rate_limit_reset_credits')
    if not isinstance(raw,dict):return None
    count=raw.get('available_count')
    if type(count)!=int or not 0<=count<=100000:return None
    expires=[]
    for credit in raw.get('credits') or []:
        if not isinstance(credit,dict) or credit.get('status')!='available':continue
        expiry=credit.get('expires_at')
        if type(expiry)==int and 0<expiry<253402300800:expires.append(expiry*1000)
    stamp=hashlib.sha256(token.encode()+json.dumps(raw,sort_keys=True).encode()).hexdigest()
    return dict(count=count,dates=sorted(expires),stamp=stamp)


def redeem(book,authority,project,params):
    sys.path.insert(0,str(Path(__file__).parent))
    from authority import Authority
    sys.path.insert(0,str(project))
    from agent.account_usage import _codex_headers,_codex_backend_urls
    identity=params['accountId']
    if params.get('confirmed') is not True or not re.fullmatch('[a-fA-F0-9]{6,64}',identity):
        raise RouteError('invalid')
    token=Authority._row(Authority._rows(authority),identity)['access_token']
    headers=_codex_headers(token,None)
    revision,value=book.lookup(identity)
    with client(value,12) as session:
        response=session.get(USAGE,headers=headers)
        response.raise_for_status()
        summary=credit_summary(response.json(),token)
        if not summary or summary['count']<1:return {'outcome':'noCredit'}
        if summary['stamp']!=params['stamp'] or book.lookup(identity)[0]!=revision:
            return {'outcome':'targetChanged'}
        _,_,endpoint=_codex_backend_urls('https://chatgpt.com/backend-api/codex')
        if endpoint!='https://chatgpt.com/backend-api/wham/rate-limit-reset-credits/consume':
            raise RouteError('invalid')
        result=session.post(endpoint,headers=headers,json={'redeem_request_id':str(uuid.UUID(params['requestId']))})
        result.raise_for_status()
        code=result.json().get('code')
        return dict(outcome={'reset':'reset','nothing_to_reset':'nothingToReset','no_credit':'noCredit',
                             'already_redeemed':'alreadyRedeemed'}.get(code,'unconfirmed'))


def profile_email(token):
    # Local display hint only. The saved ID is the sole key for routing.
    try:
        body=token.split('.')[1]
        data=json.loads(base64.urlsafe_b64decode(body+'='*(-len(body)%4)))
        email=(data.get('https://api.openai.com/profile') or {}).get('email') or data.get('email')
        if isinstance(email,str) and len(email)<=254 and re.fullmatch(r'[^@\s]+@[^@\s]+',email):
            return email
    except Exception:
        pass
    return None


def codex_route(book,authority,email):
    # Codex exposes only email, plan and workspace name via account/read.
    # An email is a join key, never a credential or a replacement for the pool ID.
    from authority import Authority
    records=book.load()
    if not records:
        return {'configured':False}
    if not isinstance(email,str) or not re.fullmatch(r'[^@\s]+@[^@\s]+',email):
        raise RouteError('identity')
    rows=Authority._rows(authority)
    matches=[]
    seen=set()
    for entry in rows:
        if entry.get('auth_type')!='oauth':
            continue
        identity=entry['id']
        address=profile_email(entry['access_token']) or profile_email(entry.get('id_token'))
        if identity in records:
            if not address or identity in seen:
                raise RouteError('identity')
            seen.add(identity)
        if address and address.casefold()==email.casefold():
            matches.append(identity)
    if seen!=records.keys() or len(matches)>1:
        raise RouteError('identity')
    if not matches or matches[0] not in records:
        return {'configured':False}
    identity=matches[0]
    return dict(configured=True,accountId=identity,revision=records[identity]['revision'])


def usage(book,authority,project):
    from concurrent.futures import ThreadPoolExecutor
    sys.path.insert(0,str(Path(__file__).parent))
    from authority import Authority
    sys.path.insert(0,str(project))
    from agent.account_usage import _codex_headers,_codex_window_labels
    rows=Authority._rows(authority)
    ids=[r['id'] for r in rows if isinstance(r,dict) and r.get('auth_type')=='oauth']
    def read(identity):
        row={'id':identity}
        try:
            revision,value=book.lookup(identity)
            if revision:row['routeTag']=revision[:8]
            row["proxied"]=value is not None
            entry=Authority._row(rows,identity)
            token=entry['access_token']
            if not token:
                return row
            row['email']=profile_email(token)
            with client(value) as session:
                response=session.get(USAGE,headers=_codex_headers(token,None))
                response.raise_for_status()
                payload=response.json()
                limits=payload.get('rate_limit') or {}
                row['bank']=credit_summary(payload,token)
            for key,label in _codex_window_labels(limits):
                window=limits.get(key) or {}
                if label in ('Session','Weekly'):
                    row[label]=[window.get('used_percent'),window.get('reset_at')]
        except Exception:
            row["proxyIssue"]=bool(row.get("proxied"))
        return row
    with ThreadPoolExecutor(max_workers=4) as pool:
        return list(pool.map(read,ids))


def dispatch(book,request):
    op=request['method']
    params=request['params']
    if op=='fleet.members':
        sys.path.insert(0,str(Path(__file__).resolve().parent))
        from authority import Authority
        path=Path(sys.argv[2])
        result=[]
        for row in Authority._rows(path):
            if row.get('auth_type')!='oauth':continue
            identity=row['id']
            if not re.fullmatch(r'[a-fA-F0-9]{6,64}',identity):raise RouteError('identity')
            item=dict(id=identity,revision=book.lookup(identity)[0],email=profile_email(row.get('access_token')))
            try:
                auth=Authority.capture(path,[identity])
                item['principal']=auth.snapshot()['principals'][0][1]
                auth.credential(identity)
                item['available']=True
            except ValueError:
                item['available']=False
            result.append(item)
        return result
    if op=='codex.email':
        sys.path.insert(0,str(Path(__file__).resolve().parent))
        from authority import Authority
        emails=set()
        for row in Authority._rows(Path(sys.argv[2])):
            if row.get('auth_type')!='oauth':continue
            email=profile_email(row.get('access_token')) or profile_email(row.get('id_token'))
            if email and hashlib.sha256(email.lower().encode()).hexdigest()==params['hash']:
                emails.add(email.lower())
        if len(emails)!=1:raise RouteError('identity')
        return dict(email=emails.pop())
    if op=='codex.route':
        sys.path.insert(0,str(Path(__file__).resolve().parent))
        return codex_route(book,Path(sys.argv[2]),params['email'])
    if op=='redeem':return redeem(book,Path(sys.argv[2]),Path(sys.argv[3]),params)
    if op=='usage':
        return usage(book,Path(sys.argv[2]),Path(sys.argv[3]))
    identity=params['accountId']
    if not re.fullmatch('[a-fA-F0-9]{6,64}',identity):
        raise RouteError('invalid')
    if op=='proxy.get':
        return public(book.load().get(identity))
    if op=='proxy.set':
        return book.change(identity,params['revision'],validate(params['route']))
    if op=='proxy.remove' and params.get('confirmed') is True and params.get('revision'):
        return book.change(identity,params['revision'],None)
    if op=='proxy.test':
        if 'route' in params:
            return test_route(params['route'])
        revision,value=book.lookup(identity)
        if not revision or revision!=params['revision']:
            raise RouteError('conflict')
        return test_route(value)
    raise RouteError('invalid')


if __name__=='__main__':
    try:
        result=dispatch(ProxyBook(sys.argv[1]),json.loads(sys.stdin.buffer.read(16384)))
    except RouteError as e:
        result={'error':str(e)}
    except Exception:
        result={'error':'store'}
    sys.stdout.buffer.write(json.dumps(result,ensure_ascii=True,allow_nan=False).encode())

