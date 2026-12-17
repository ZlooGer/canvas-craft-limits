"""Offline sign-in with a fake principal and a disposable Hermes profile."""
import base64
import json
import os
import sys
import tempfile
import time
import uuid
from pathlib import Path
from unittest.mock import patch

root = Path(__file__).resolve().parents[1]
project = Path(os.environ['LOCALAPPDATA']) / 'hermes/hermes-agent'
sys.path[:0] = [str(root / 'hermes-provider'), str(project)]


def fixture_token(subject):
    data = {'sub': subject, 'iss': 'fixture', 'exp': int(time.time()) + 3600,
            'https://api.openai.com/auth': {'chatgpt_account_id': 'example'}}
    return 'fixture.' + base64.urlsafe_b64encode(json.dumps(data).encode()).decode().rstrip('=') + '.fixture'


with tempfile.TemporaryDirectory(dir=root / '.artifacts', ignore_cleanup_errors=True) as temp:
    home = Path(temp).resolve()
    os.environ.update(HERMES_HOME=temp, HOME=temp, USERPROFILE=temp, CODEX_HOME=str(home / 'codex'),
                      HERMES_DISABLE_LAZY_INSTALLS='1', ProgramFiles=str(home / 'absent'))
    import login_window as login
    from hermes_cli import auth, auth_codex_browser as br

    path = home / 'auth.json'
    assert auth._auth_file_path().resolve() == path
    identity = 'abc123'
    row = dict(id=identity, auth_type='oauth', source='manual',
               access_token=fixture_token('same'), refresh_token='old')
    path.write_text(json.dumps({'credential_pool': {'openai-codex': [row]}}), encoding='utf-8')
    request = dict(tag='Hermes-' + str(uuid.uuid4()), accountId=identity)
    url = 'https://auth.openai.com/oauth/authorize?fixture'

    def oauth(**kwargs):
        assert br.webbrowser.open(url)
        assert br.webbrowser.open(url)
        return dict(tokens=dict(access_token=fixture_token('same'), refresh_token='updated'),
                    last_refresh='2026-01-01T00:00:00Z')

    with patch.object(os, 'startfile') as start, patch.object(login.subprocess, 'Popen') as spawn, \
            patch.object(br, '_codex_browser_login', oauth):
        login.run(temp, temp, str(project), request)
        start.assert_called_once_with(url)
        spawn.assert_not_called()
        saved = json.loads(path.read_text(encoding='utf-8-sig'))['credential_pool']['openai-codex']
        assert len(saved) == 1 and saved[0]['id'] == identity and saved[0]['refresh_token'] == 'updated'
        route = dict(scheme='http', host='127.0.0.1', port=8080, username='', password='')
        before = path.read_bytes()
        with patch.object(login.rules.ProxyBook, 'lookup', return_value=(str(uuid.uuid4()), route)):
            try:
                login.run(temp, temp, str(project), request)
            except login.rules.RouteError as exc:
                assert str(exc) == 'chrome'
            else:
                raise AssertionError('missing Chrome accepted for stored proxy')
        assert path.read_bytes() == before
        start.assert_called_once_with(url)
        spawn.assert_not_called()
    print('PASS direct reauthentication, single browser launch and no proxy downgrade')
