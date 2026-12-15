"""Immutable, read-only account binding owned by Agent Limits.

This component never chooses a substitute, writes credentials, refreshes OAuth,
imports a provider SDK or sends requests. Native-provider integration is separate.
"""
from __future__ import annotations

import base64
from dataclasses import dataclass
import datetime as dt
import hashlib
import json
import math
import re
import time
from typing import Any, Callable

OFFICIAL_BASE = 'https://chatgpt.com/backend-api/codex'
_ID = re.compile(r'[A-Za-z0-9][A-Za-z0-9._:-]{0,159}\Z')

class GroupUnavailable(ValueError):
    """A fixed, secret-free refusal; callers must not fall back to another account."""


def _identifier(value):
    if not isinstance(value, str) or not _ID.fullmatch(value):
        raise GroupUnavailable('Account binding is unavailable')
    return value


@dataclass(frozen=True)
class Binding:
    group_id: str
    account_id: str

    def __post_init__(self):
        _identifier(self.group_id)
        _identifier(self.account_id)

    @classmethod
    def freeze(cls, group, account_id):
        if not isinstance(group, dict) or not isinstance(group.get('accountIds'), list):
            raise GroupUnavailable('Account binding is unavailable')
        members = group['accountIds']
        if len(members) > 256 or any(not isinstance(member, str) for member in members):
            raise GroupUnavailable('Account binding is unavailable')
        if len(set(members)) != len(members) or account_id not in members:
            raise GroupUnavailable('Account is not a unique member of this group')
        return cls(_identifier(group.get('id')), _identifier(account_id))

    @property
    def provider_id(self):
        identity = json.dumps([self.group_id, self.account_id], separators=(',', ':')).encode('utf-8')
        return 'agent-limits-' + hashlib.sha256(identity).hexdigest()[:32]


def _expiry(row, key):
    candidates = []
    if row.get('expires_at_ms') is not None:
        value = row['expires_at_ms']
        if type(value) is not int or value <= 0:
            raise GroupUnavailable('Credential expiry is unavailable')
        candidates.append(value / 1000)
    if row.get('expires_at') is not None:
        try:
            value = dt.datetime.fromisoformat(row['expires_at'])
            if value.tzinfo is None:
                raise ValueError()
            candidates.append(value.timestamp())
        except (ValueError, TypeError, OverflowError):
            raise GroupUnavailable('Credential expiry is unavailable') from None
    # Claims are read only as an expiry guard, NOT as proof of account ownership/login.
    if key.count('.') == 2:
        try:
            part = key.split('.')[1]
            claims = json.loads(base64.urlsafe_b64decode(part + '=' * (-len(part) % 4)))
            value = claims.get('exp')
            if type(value) not in (int, float) or not math.isfinite(value) or value <= 0:
                raise ValueError()
            candidates.append(value)
        except (ValueError, TypeError, KeyError, AttributeError):
            raise GroupUnavailable('Credential expiry is unavailable') from None
    if not candidates:
        raise GroupUnavailable('Credential expiry is unavailable')
    return min(candidates)


def resolve(binding: Binding, read_pool: Callable, *, now=None):
    """Return ONLY this original row's key, or refuse; no fallback or store writes.

    read_pool must be a read-only original-authority read, e.g. a bound
    hermes_cli.auth.read_credential_pool('openai-codex'), never load_pool().
    """
    if not isinstance(binding, Binding):
        raise GroupUnavailable('Account binding is unavailable')
    try:
        rows = read_pool()
        if not isinstance(rows, list) or len(rows) > 256:
            raise GroupUnavailable('Credential inventory is unavailable')
        matches = [row for row in rows if isinstance(row, dict) and row.get('id') == binding.account_id]
        if len(matches) != 1:
            raise GroupUnavailable('Bound account is missing or ambiguous')
        row = matches[0]
        if row.get('auth_type') != 'oauth' or row.get('last_status') not in (None, 'ok', 'active'):
            raise GroupUnavailable('Bound account is unavailable')
        for field in ('base_url', 'inference_base_url'):
            if row.get(field) not in (None, '', OFFICIAL_BASE, OFFICIAL_BASE + '/'):
                raise GroupUnavailable('Bound account endpoint is unsupported')
        key = row.get('access_token')
        if not isinstance(key, str) or not key or key != key.strip() or any(ord(char) < 33 for char in key):
            raise GroupUnavailable('Bound credential is unavailable')
        instant = time.time() if now is None else now
        if type(instant) not in (int, float) or not math.isfinite(instant) or _expiry(row, key) <= instant + 30:
            raise GroupUnavailable('Bound credential needs original-authority renewal')
        return key, 'agent-limits-original-store'
    except GroupUnavailable:
        raise
    except Exception:
        raise GroupUnavailable('Original credential authority is unavailable') from None


def make_profile(binding: Binding, *, profile_type: Any = None, read_pool=None):
    """Build a native profile adapter; does not register/install or launch anything.

    This is not a complete isolation gate: ordinary provider-error fallback,
    launch discovery and original-authority OAuth renewal still need integration.
    """
    if not isinstance(binding, Binding):
        raise GroupUnavailable('Account binding is unavailable')
    if profile_type is None:
        from providers import ProviderProfile
        profile_type = ProviderProfile
    reader = read_pool
    if reader is None:
        def read_original_pool():
            from hermes_cli.auth import read_credential_pool
            return read_credential_pool('openai-codex')
        reader = read_original_pool

    def classify(error, **_kwargs):
        if not isinstance(error, GroupUnavailable):
            return None
        return {'reason': 'auth_permanent', 'retryable': False,
                'should_fallback': False, 'should_rotate_credential': False,
                'should_compress': False}

    class ScopedProfile(profile_type):
        def resolve_api_key_secret(self):
            return resolve(binding, reader)

        def seed_pool_credentials(self, **_kwargs):
            return []

        def prepare_pool_entry(self, entry, api_key):
            # Never let an alias's independently seeded pool override the original row.
            raise GroupUnavailable('Alias credential pools are not supported')

        def refresh_runtime_credentials(self, *, reason):
            # Read a generation renewed by the original authority; do not rotate OAuth here.
            key, _source = resolve(binding, reader)
            return key, OFFICIAL_BASE

    return ScopedProfile(name=binding.provider_id, display_name='Agent Limits · bound account',
                         api_mode='codex_responses', auth_type='api_key',
                         env_vars=('AGENT_LIMITS_BINDING_ONLY',), base_url=OFFICIAL_BASE,
                         supports_model_listing=False, supports_health_check=False,
                         fallback_models=('gpt-6.1-sol',), classify_api_error=classify)
