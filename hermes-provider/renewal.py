"""Exact-grant renewal in the original authority; no alias pool or token copy."""
from pathlib import Path
import datetime
import hashlib
import json
import os
import tempfile
import time
import uuid
from .authority import _claims, _pairs

class RenewalUnavailable(RuntimeError):
    """Secret-free stop; an uncertain rotating grant is never replayed here."""

def _atomic_store(path,data):
    fd,name=tempfile.mkstemp(prefix='.agent-limits-auth-',suffix='.json',dir=path.parent)
    try:
        os.chmod(name,0o600)
        with os.fdopen(fd,'w',encoding='utf-8',newline='\n') as stream:
            fd=-1
            json.dump(data,stream,ensure_ascii=False,indent=2,allow_nan=False)
            stream.write('\n');stream.flush();os.fsync(stream.fileno())
        os.replace(name,path)
    finally:
        if fd!=-1:os.close(fd)
        if os.path.exists(name):os.unlink(name)

class Renewal:
    def __init__(self,authority,state_root,*,lock=None,exchange=None,store=None):
        self.authority=authority
        self.state_root=Path(state_root)
        if not self.state_root.is_absolute():raise RenewalUnavailable('Transaction directory is unavailable')
        self._lock=lock
        self._exchange=exchange
        self._store=store or _atomic_store

    @property
    def identities(self):return self.authority.identities

    def _receipt(self,identity):
        key=hashlib.sha256((str(self.authority.path)+'\0'+identity).encode()).hexdigest()
        return self.state_root/(key+'.pending.json')

    def credential(self,identity,*,force_generation=None,route=None):
        try:
            current=self.authority.inspect(identity)
            receipt=self._receipt(identity)
            if force_generation is None and current.expires>time.time()+30 and not receipt.exists():
                return current
            if self._lock is None:
                from hermes_cli.auth import _auth_store_lock
                lock=_auth_store_lock
            else:lock=self._lock
            with lock(timeout_seconds=30,target_path=self.authority.path):
                return self._renew_locked(identity,receipt,force_generation,route)
        except Exception:
            raise RenewalUnavailable('Original group authorization could not be renewed safely') from None

    def _renew_locked(self,identity,receipt,force_generation,route=None):
        current=self.authority.inspect(identity)
        if receipt.exists():
            previous=json.loads(receipt.read_text(encoding='utf-8'),object_pairs_hook=_pairs)
            if (previous.get('credential_id')!=identity or previous.get('generation')==current.generation
                    or current.expires<=time.time()+30):
                raise RenewalUnavailable('Original group grant has an uncertain refresh transaction')
            # Another cooperating owner committed a newer usable generation.
            receipt.unlink()
        if current.expires>time.time()+30 and (force_generation is None or force_generation!=current.generation):
            return current
        original=self.authority.path.read_bytes()
        data=json.loads(original.decode('utf-8-sig'),object_pairs_hook=_pairs)
        row=self.authority._row(data['credential_pool']['openai-codex'],identity)
        refresh=row.get('refresh_token')
        if not isinstance(refresh,str) or not refresh or refresh!=refresh.strip() or any(ord(c)<33 for c in refresh):
            raise RenewalUnavailable('Original group grant cannot be renewed')
        old_access=row['access_token'];old_refresh=refresh
        # A token-free receipt is durable BEFORE POST. Failure after POST cannot
        # make another plugin worker replay the consumed old generation.
        self.state_root.mkdir(parents=True,exist_ok=True,mode=0o700)
        if self.state_root.is_symlink():raise RenewalUnavailable('Transaction directory changed')
        with receipt.open('x',encoding='utf-8') as stream:
            json.dump({'version':1,'credential_id':identity,'generation':current.generation,
                       'transaction':uuid.uuid4().hex},stream)
            stream.flush();os.fsync(stream.fileno())
        if route is not None:
            import httpx
            from .proxy_rules import client
            from hermes_cli.auth_constants import CODEX_OAUTH_CLIENT_ID,CODEX_OAUTH_TOKEN_URL
            if CODEX_OAUTH_TOKEN_URL!='https://auth.openai.com/oauth/token':
                raise RenewalUnavailable('Unrecognized refresh endpoint')
            try:
                with client(route,20) as session:
                    response=session.post(CODEX_OAUTH_TOKEN_URL,headers={'Accept':'application/json'},
                        data={'grant_type':'refresh_token','refresh_token':old_refresh,'client_id':CODEX_OAUTH_CLIENT_ID})
            except (httpx.ConnectError,httpx.ConnectTimeout,httpx.ProxyError):
                # TLS or tunnel setup failed before any OAuth POST could be sent.
                receipt.unlink()
                raise
            if response.status_code!=200:
                raise RenewalUnavailable('Renewal was not confirmed')
            updated=response.json()
            if 'refresh_token' not in updated:updated['refresh_token']=old_refresh
        else:
            if self._exchange is None:
                from hermes_cli.auth_codex import refresh_codex_oauth_pure
                exchange=refresh_codex_oauth_pure
            else:exchange=self._exchange
            updated=exchange(old_access,old_refresh,timeout_seconds=20)
        access=updated.get('access_token');refresh=updated.get('refresh_token')
        principal,_,expiry=_claims(access)
        if principal!=dict(self.authority._pins)[identity] or expiry<=time.time()+30:
            raise RenewalUnavailable('Refreshed principal is outside the frozen group')
        if not isinstance(refresh,str) or not refresh or refresh!=refresh.strip() or any(ord(c)<33 for c in refresh):
            raise RenewalUnavailable('Refreshed group grant is unavailable')
        now=datetime.datetime.now(datetime.timezone.utc).isoformat().replace('+00:00','Z')
        row.update(access_token=access,refresh_token=refresh,expires_at_ms=int(expiry*1000),last_refresh=now)
        if 'expires_at' in row:
            row['expires_at']=datetime.datetime.fromtimestamp(expiry,datetime.timezone.utc).isoformat().replace('+00:00','Z')
        if 'expires_in' in row:row['expires_in']=max(0,int(expiry-time.time()))
        # Only an EXACT duplicate of the old grant may be a singleton view.
        singleton=data.get('providers',{}).get('openai-codex',{})
        tokens=singleton.get('tokens',{}) if isinstance(singleton,dict) else {}
        if isinstance(tokens,dict) and tokens.get('access_token')==old_access and tokens.get('refresh_token')==old_refresh:
            tokens.update(access_token=access,refresh_token=refresh,last_refresh=now)
            singleton['last_refresh']=now
        if self.authority.path.read_bytes()!=original:
            raise RenewalUnavailable('Original authority changed outside its transaction lock')
        self._store(self.authority.path,data)
        committed=self.authority.credential(identity)
        receipt.unlink()
        return committed
