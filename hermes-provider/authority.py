"""Read the original authority per send; pin principal, not a rotating bearer."""
from pathlib import Path
import base64
from dataclasses import dataclass
import hashlib
import json
import math
import re
import time

class AuthorityUnavailable(ValueError):
    """Secret-free terminal refusal, never an invitation to select a foreign row."""

_ID=re.compile(r'[A-Za-z0-9][A-Za-z0-9._:-]{0,159}\Z')
_PIN=re.compile(r'[0-9a-f]{64}\Z')

def _pairs(pairs):
    result={}
    for key,value in pairs:
        if key in result: raise AuthorityUnavailable('Original authority has duplicate fields')
        result[key]=value
    return result

def _claims(key):
    try:
        if not isinstance(key,str) or len(key)>32768 or key.count('.')!=2:
            raise ValueError()
        part=key.split('.')[1]
        claims=json.loads(base64.urlsafe_b64decode(part+'='*(-len(part)%4)),object_pairs_hook=_pairs)
        account=claims['https://api.openai.com/auth']['chatgpt_account_id']
        subject,issuer,expiry=claims['sub'],claims['iss'],claims['exp']
        if any(not isinstance(value,str) or not value.strip() for value in (account,subject,issuer)):
            raise ValueError()
        if type(expiry) not in (int,float) or not math.isfinite(expiry): raise ValueError()
        principal=hashlib.sha256(json.dumps([issuer,account,subject],separators=(',',':')).encode()).hexdigest()
        return principal,account,expiry
    except Exception:
        raise AuthorityUnavailable('Original credential principal is unavailable') from None

@dataclass(frozen=True,repr=False)
class Credential:
    key: str
    account: str
    generation: str
    expires: float

@dataclass(frozen=True,init=False)
class Authority:
    path: Path
    _pins: tuple

    def __init__(self,path,pins):
        object.__setattr__(self,'path',Path(path))
        if not self.path.is_absolute() or not isinstance(pins,(tuple,list)) or not 1<=len(pins)<=64:
            raise AuthorityUnavailable('Original authority binding is unavailable')
        normal=[]
        for item in pins:
            if not isinstance(item,(tuple,list)) or len(item)!=2:
                raise AuthorityUnavailable('Original authority binding is unavailable')
            identity,principal=item
            if not isinstance(identity,str) or not _ID.fullmatch(identity) or not isinstance(principal,str) or not _PIN.fullmatch(principal):
                raise AuthorityUnavailable('Original authority binding is unavailable')
            normal.append((identity,principal))
        if len({item[0] for item in normal})!=len(normal):
            raise AuthorityUnavailable('Original authority binding is ambiguous')
        object.__setattr__(self,'_pins',tuple(normal))

    @staticmethod
    def _rows(path):
        try:
            if path.is_symlink() or not path.is_file() or path.stat().st_size>4_194_304:
                raise ValueError()
            data=json.loads(path.read_text(encoding='utf-8-sig'),object_pairs_hook=_pairs)
            rows=data['credential_pool']['openai-codex']
            if not isinstance(rows,list) or len(rows)>256: raise ValueError()
            return rows
        except Exception:
            raise AuthorityUnavailable('Original credential authority is unavailable') from None

    @staticmethod
    def _row(rows,identity):
        matches=[row for row in rows if isinstance(row,dict) and row.get('id')==identity]
        if len(matches)!=1 or matches[0].get('auth_type')!='oauth':
            raise AuthorityUnavailable('Original bound credential is missing or ambiguous')
        return matches[0]

    @classmethod
    def capture(cls,path,identities):
        path=Path(path)
        if not path.is_absolute() or path.is_symlink() or not isinstance(identities,(tuple,list)):
            raise AuthorityUnavailable('Original authority binding is unavailable')
        rows=cls._rows(path)
        pins=[(identity,_claims(cls._row(rows,identity).get('access_token'))[0]) for identity in identities]
        return cls(path.resolve(strict=True),pins)

    @classmethod
    def restore(cls,snapshot):
        try:
            if snapshot.get('version')!=1: raise ValueError()
            return cls(snapshot['authority'],snapshot['principals'])
        except Exception:
            raise AuthorityUnavailable('Original authority snapshot is unavailable') from None

    def snapshot(self):
        return {'version':1,'authority':str(self.path),'principals':[list(item) for item in self._pins]}

    @property
    def identities(self): return tuple(item[0] for item in self._pins)

    def credential(self,identity):
        credential=self.inspect(identity)
        if credential.expires<=time.time()+30:
            raise AuthorityUnavailable('Bound credential needs original-authority renewal')
        return credential

    def inspect(self,identity):
        expected=dict(self._pins).get(identity)
        if expected is None: raise AuthorityUnavailable('Credential is outside the frozen group')
        row=self._row(self._rows(self.path),identity)
        key=row.get('access_token')
        principal,account,expiry=_claims(key)
        if principal!=expected: raise AuthorityUnavailable('Bound credential principal changed')
        if row.get('last_status') not in (None,'ok','active'):
            raise AuthorityUnavailable('Bound credential is unavailable')
        for name in ('base_url','inference_base_url'):
            if row.get(name) not in (None,'','https://chatgpt.com/backend-api/codex','https://chatgpt.com/backend-api/codex/'):
                raise AuthorityUnavailable('Bound credential endpoint changed')
        if not isinstance(key,str) or key!=key.strip() or any(ord(c)<33 for c in key):
            raise AuthorityUnavailable('Bound credential is unavailable')
        generation=hashlib.sha256(json.dumps([key,row.get('refresh_token')],separators=(',',':')).encode()).hexdigest()
        return Credential(key,account,generation,expiry)
