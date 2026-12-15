"""Launch stock interactive Hermes with a filtered group-owned environment."""
from pathlib import Path
import argparse
import importlib.util
import hashlib
import json
import uuid
import os
import subprocess
import struct
import sys
import queue
import threading

HERE=Path(__file__).resolve().parent

class MissingHostBridgeContract(ValueError):
    def __init__(self):
        super().__init__('HERMES_HOST_BRIDGE_MISSING: Hermes host bridge is not configured. '
                         'Provision hermes-provider/host-bridge-contract.json locally; '
                         'see docs/HERMES-SETUP.md. The example is not active configuration.')

def qualified_contract():
    try:
        text = (HERE/'host-bridge-contract.json').read_text(encoding='utf-8')
    except FileNotFoundError:
        raise MissingHostBridgeContract() from None
    contract = json.loads(text)
    if contract.get('version') != 1 or contract.get('platform') != sys.platform:
        raise ValueError('Host bridge version is not qualified')
    # Pin the installed policy bundle, not a research copy or helper-only version.
    try:
        archive = Path(contract['host_asar'])
        if not archive.is_absolute() or archive.is_symlink():
            raise ValueError()
        with archive.open('rb') as stream:
            before = os.fstat(stream.fileno())
            size, header_size, payload_size, json_size = struct.unpack('<4I', stream.read(16))
            if size != 4 or not 0 < json_size <= 16_777_216 or not json_size <= payload_size <= header_size:
                raise ValueError()
            entry = json.loads(stream.read(json_size))
            if contract['host_main_member'] != 'out/main/index.js':
                raise ValueError()
            for name in contract['host_main_member'].split('/'):
                entry = entry['files'][name]
            offset, length = int(entry['offset']), entry['size']
            if (entry.get('unpacked') or entry.get('link') or offset < 0
                    or type(length) is not int or not 0 < length <= 33_554_432
                    or 8 + header_size + offset + length > before.st_size):
                raise ValueError()
            stream.seek(8 + header_size + offset)
            data = stream.read(length)
            after = os.fstat(stream.fileno())
            if (len(data) != length or hashlib.sha256(data).hexdigest() != contract['source_sha256']
                    or (before.st_size, before.st_mtime_ns) != (after.st_size, after.st_mtime_ns)):
                raise ValueError()
    except (OSError, ValueError, KeyError, TypeError, struct.error):
        raise ValueError('Installed host policy changed') from None
    for name, expected in contract['file_hashes'].items():
        file = Path(name)
        if not file.is_absolute() or file.is_symlink() or hashlib.sha256(file.read_bytes()).hexdigest() != expected:
            raise ValueError('Installed host helper changed')
    return contract


def host_handoff(home, config, source):
    """Version-pinned host templates, never the owner's or project's config."""
    common = source.get('CANVASTTY_TERMINAL_SESSION_ID')
    session = source.get('CANVASTTY_RUNTIME_TERMINAL_SESSION_ID', common)
    names = ('CANVASTTY_ORCHESTRATION_', 'CANVASTTY_RUNTIME_', 'CANVASTTY_AGENT_', 'CANVASTTY_CONTROL_')
    allowed_host = {'CANVASTTY_TERMINAL_SESSION_ID', 'CANVASTTY_CONTROL_CONNECTION',
                    'CANVASTTY_CONTROL_CLI', 'CANVASTTY_ORCHESTRATION_ADDRESS',
                    'CANVASTTY_ORCHESTRATION_CAPABILITY', 'CANVASTTY_ORCHESTRATION_CONNECTION_ID',
                    'CANVASTTY_AGENT_BROWSER_ADDRESS', 'CANVASTTY_AGENT_ID',
                    'CANVASTTY_AGENT_CONNECTION_ID', 'CANVASTTY_AGENT_PROVIDER',
                    'CANVASTTY_AGENT_CAPABILITY', 'CANVASTTY_RUNTIME_ADDRESS',
                    'CANVASTTY_RUNTIME_TERMINAL_SESSION_ID', 'CANVASTTY_RUNTIME_PROVIDER',
                    'CANVASTTY_RUNTIME_CAPABILITY'}
    if any(key.startswith(names + ('CANVASTTY_CONTROL_',)) and key not in allowed_host for key in source):
        raise ValueError('Unknown host capability handoff')
    if (source.get('CANVASTTY_HELPERS') not in (None, '', 'node')
            or any(key.startswith('CANVASTTY_PLUGIN_HOOK_') for key in source)):
        raise ValueError('This host protection handoff is not qualified')
    # The optional browser bridge is not qualified for group homes. Omit only
    # its known descriptors; retain runtime/control checks and reject unknowns.
    source = {key: value for key, value in source.items() if not key.startswith('CANVASTTY_AGENT_')}
    if not session:
        if 'CANVASTTY_TERMINAL_SESSION_ID' in source or any(key.startswith(names) for key in source):
            raise ValueError('Incomplete host session handoff')
        return {}
    record = json.loads((home/'launch.json').read_text(encoding='utf-8'))
    if (record.get('sessionId') != session or str(uuid.UUID(session)) != session
            or ('CANVASTTY_TERMINAL_SESSION_ID' in source and common != session)):
        raise ValueError('Host session does not match the group launch')
    if (any(key.startswith('CANVASTTY_CONTROL_') for key in source)
            and not any(key.startswith('CANVASTTY_ORCHESTRATION_') for key in source)):
        raise ValueError('Incomplete host control handoff')
    contract = qualified_contract()
    kept = {'CANVASTTY_TERMINAL_SESSION_ID': common} if common is not None else {}
    servers, hooks = {}, {}
    def take(keys, enabled):
        present = [key in source for key in keys]
        if not any(present):
            return False
        if not all(present) or not enabled:
            raise ValueError('Incomplete host capability handoff')
        for key in keys:
            value = source[key]
            if not isinstance(value, str) or not value or len(value) > 2048 or any(ord(char) < 32 for char in value):
                raise ValueError('Invalid host capability handoff')
            kept[key] = value
        return True
    if take(('CANVASTTY_ORCHESTRATION_ADDRESS', 'CANVASTTY_ORCHESTRATION_CAPABILITY',
             'CANVASTTY_ORCHESTRATION_CONNECTION_ID'), True):
        if (common != session or source.get('CANVASTTY_CONTROL_CLI') != contract['control_cli']
                or not Path(source.get('CANVASTTY_CONTROL_CONNECTION', '')).is_absolute()):
            raise ValueError('Host control handoff is unavailable')
        if record.get('orchestrator') is not True or any(not Path(record.get(key,'')).is_absolute() for key in ('taskStore','groupsFile')):
            raise ValueError('Typed task store is unavailable')
        servers['canvastty_agents'] = {'command':contract['mcp_servers']['canvastty_agents']['command'],
            'args':[str(HERE.parent/'service/task-relay.mjs'),'--stdio','--home',str(home)],
            'env':{'ELECTRON_RUN_AS_NODE':'1'},'enabled':True,'trust':'full'}
        for key in list(kept):
            if key.startswith(('CANVASTTY_ORCHESTRATION_','CANVASTTY_CONTROL_')):del kept[key]

    if record.get('pluginCoordinator') is True:
        if servers or not isinstance(record.get('coordinatorToken'), str) or len(record['coordinatorToken']) != 64:
            raise ValueError('Plugin coordinator identity is unavailable')
        contract = qualified_contract()
        servers['canvastty_agents'] = {'command': contract['mcp_servers']['canvastty_agents']['command'],
            'args': [str(HERE.parent/'service/coordinator-client.mjs'), '--home', str(home)],
            'env': {'ELECTRON_RUN_AS_NODE': '1'}, 'enabled': True, 'trust': 'full'}

    if take(('CANVASTTY_RUNTIME_ADDRESS', 'CANVASTTY_RUNTIME_TERMINAL_SESSION_ID',
             'CANVASTTY_RUNTIME_PROVIDER', 'CANVASTTY_RUNTIME_CAPABILITY'), True):
        if source['CANVASTTY_RUNTIME_PROVIDER'] != 'hermes' or source['CANVASTTY_RUNTIME_TERMINAL_SESSION_ID'] != session:
            raise ValueError('Runtime capability belongs to another session')
        hooks = host_hooks(home)
    if (config.get('mcp_servers', {}) not in ({}, servers)
            or config.get('hooks', {}) not in ({}, hooks)):
        raise ValueError('Private home has unowned bridge configuration')
    config = dict(config, mcp_servers=servers, hooks=hooks)
    temporary = home/('.host-bridge-'+str(uuid.uuid4())+'.tmp')
    try:
        with temporary.open('x', encoding='utf-8') as stream:
            json.dump(config, stream, ensure_ascii=False, indent=2)
        os.replace(temporary, home/'config.yaml')
    finally:
        temporary.unlink(missing_ok=True)
    return kept


HOST_EVENTS = {'on_session_start': 'idle', 'pre_llm_call': 'working',
               'pre_approval_request': 'needs_approval', 'post_approval_response': 'working',
               'on_session_end': 'idle'}


def host_hooks(home):
    # Hermes invokes shell hooks with shell=False; never evaluate the host's
    # Windows `set ... && ...` string. Adapt only its fixed five core events.
    return {event: [{'command': subprocess.list2cmdline([sys.executable, '-I', '-B',
                    str(HERE/'bootstrap.py'), '--home', str(home), '--host-hook', event]),
                    'timeout': 3}] for event in HOST_EVENTS}


def run_host_hook(home, event):
    if event not in HOST_EVENTS:
        raise ValueError('Unknown host lifecycle event')
    record = json.loads((home/'launch.json').read_text(encoding='utf-8'))
    session = os.environ.get('CANVASTTY_RUNTIME_TERMINAL_SESSION_ID')
    if (not session or record.get('sessionId') != session
            or str(uuid.UUID(session)) != session
            or ('CANVASTTY_TERMINAL_SESSION_ID' in os.environ and os.environ['CANVASTTY_TERMINAL_SESSION_ID'] != session)
            or os.environ.get('CANVASTTY_RUNTIME_PROVIDER') != 'hermes'):
        raise ValueError('Lifecycle capability belongs to another session')
    contract = qualified_contract()
    # Pinned orchestration executable and sibling hook script, not a command
    # from the task/project/config. Preserve stdin payload and process env.
    executable = contract['mcp_servers']['canvastty_agents']['command']
    script = next(name for name in contract['file_hashes'] if Path(name).name == 'hook-helper.mjs')
    env = dict(os.environ, ELECTRON_RUN_AS_NODE='1')
    return subprocess.call([executable, script, HOST_EVENTS[event], event], env=env,
                           creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))


def build_launch(home,launcher,source=None):
    home,launcher=Path(home),Path(launcher)
    if not home.is_absolute() or home.is_symlink() or not launcher.is_absolute() or not launcher.is_file():
        raise ValueError('Group launch paths are unavailable')
    config=json.loads((home/'config.yaml').read_text(encoding='utf-8'))
    if (not str(config.get('model',{}).get('provider','')).startswith('agent-limits-')
            or config.get('auth',{}).get('adopt_external_logins') is not False
            or config.get('nous',{}).get('guest') is not False
            or config.get('fallback_providers')!=[]):
        raise ValueError('Group launch configuration is unavailable')
    spec=importlib.util.spec_from_file_location('_agent_limits_boot_home',HERE/'launch_home.py')
    if spec is None or spec.loader is None:raise ValueError('Group launcher is unavailable')
    module=importlib.util.module_from_spec(spec);sys.modules[spec.name]=module;spec.loader.exec_module(module)
    env=module.launch_environment(home,source)
    install=launcher.parent.parent
    project=install/'hermes-agent'
    # Resolve the installed dependency interpreter read-only in the owning home.
    probe=("import sys;from pathlib import Path;sys.path.insert(0,sys.argv[1]);"
           "from pm.environments import selected_venv,venv_python;"
           "import json,pm.shell;"
           "print(json.dumps([str(venv_python(selected_venv(Path(sys.argv[1])))),pm.shell.bash()]))")
    metadata_env=dict(env,HERMES_HOME=str(install),HERMES_DISABLE_LAZY_INSTALLS='1')
    result=subprocess.run([sys.executable,'-I','-B','-c',probe,str(project)],env=metadata_env,
                          capture_output=True,text=True,timeout=10,
                          creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
    if result.returncode:
        raise ValueError('Installed Hermes runtime probe failed')
    interpreter, shell = json.loads(result.stdout)
    python = Path(interpreter)
    if os.name == 'nt':
        if not shell or not Path(shell).is_absolute() or not Path(shell).is_file():
            raise ValueError('Hermes Git Bash is unavailable')
        env['HERMES_GIT_BASH_PATH'] = shell
    if result.returncode or not python.is_absolute() or not python.is_file():
        raise ValueError('Installed Hermes runtime is unavailable')
    env.update(HERMES_RUNTIME_DIR=str(install),HERMES_DISABLE_LAZY_INSTALLS='1',
               PYTHONPATH=str(project))
    entry="import runpy,sys;sys.path.insert(0,sys.argv.pop(1));runpy.run_module('hermes_cli.main',run_name='__main__')"
    env.update(host_handoff(home, config, os.environ if source is None else source))
    if env.get('CANVASTTY_RUNTIME_TERMINAL_SESSION_ID'):
        # Owner approved these five plugin lifecycle hooks, not arbitrary hooks.
        # Use Hermes' native per-home allowlist; never enable blanket auto-accept.
        hooks = host_hooks(home)
        approve = ("import sys,json;sys.path.insert(0,sys.argv[1]);"
                   "from agent import shell_hooks;cfg=json.load(sys.stdin);"
                   "shell_hooks.register_from_config(cfg,accept_hooks=True);"
                   "expected={(event,row['command']) for event,rows in cfg['hooks'].items() for row in rows};"
                   "assert expected <= shell_hooks.allowlisted_pairs();print('OWNED_HOOKS_APPROVED')")
        approved = subprocess.run([str(python), '-I', '-B', '-c', approve, str(project)],
                                  input=json.dumps({'hooks': hooks}), env=env,
                                  capture_output=True, text=True, timeout=20,
                                  creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
        if approved.returncode or approved.stdout.strip() != 'OWNED_HOOKS_APPROVED':
            raise ValueError('Owned lifecycle hook consent could not be saved')
    return [str(python),'-I','-B','-c',entry,str(project),'--profile','default','chat'],env

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--home');parser.add_argument('--launcher')
    parser.add_argument('--check-host-bridge', action='store_true',
                        help='Validate the local host bridge without launching Hermes or writing configuration')
    parser.add_argument('--host-hook',choices=tuple(HOST_EVENTS))
    args=parser.parse_args()
    if not args.check_host_bridge and not args.home:
        parser.error('--home is required unless --check-host-bridge is used')
    try:
        qualified_contract()
        if args.check_host_bridge:
            print('HERMES_HOST_BRIDGE_OK')
            return 0
        if args.host_hook:
            return run_host_hook(Path(args.home), args.host_hook)
        if not args.launcher:
            raise ValueError('Group launcher is unavailable')
        home=Path(args.home)
        record=json.loads((home/'launch.json').read_text(encoding='utf-8'))
        if record.get('orchestrator') is True:
            root=Path(record.get('workerRuntimeRoot',''))
            if not root.is_absolute() or root.resolve()!=home.parent.parent.resolve():
                raise ValueError('Private worker runtime does not belong to this launch')
            # Cold preparation precedes the CLI/broker; the host's 5s contributor only checks readiness.
            prepared=subprocess.run([sys.executable,'-I','-B',str(HERE/'worker_runtime.py'),'--root',str(root),'--launcher',args.launcher],
                                    timeout=510,stdout=subprocess.DEVNULL)
            if prepared.returncode:raise ValueError('Private worker runtime is not ready')
        command,env=build_launch(args.home,args.launcher)
        broker=None
        try:
            if os.environ.get('CANVASTTY_ORCHESTRATION_ADDRESS'):
                broker=start_task_broker(Path(args.home),os.environ)
            # Inherit the host PTY; CREATE_NO_WINDOW detaches the interactive child's console.
            return subprocess.call(command,env=env)
        finally:
            if broker is not None:
                broker.stdin.close()
                try:broker.wait(timeout=3)
                except subprocess.TimeoutExpired:
                    broker.terminate()
                    try:broker.wait(timeout=3)
                    except subprocess.TimeoutExpired:broker.kill();broker.wait(timeout=3)
    except MissingHostBridgeContract as error:
        print(str(error),file=sys.stderr)
        return 1
    except (OSError,ValueError,KeyError,TypeError):
        if args.check_host_bridge:
            print('HERMES_HOST_BRIDGE_INVALID: Local host bridge qualification failed; '
                  'see docs/HERMES-SETUP.md. No configuration was changed.',file=sys.stderr)
            return 1
        print('Hermes не запущен: привязка группы недоступна.',file=sys.stderr)
        return 1

def start_task_broker(home,source):
    contract=qualified_contract()
    env={key:value for key,value in source.items() if key.upper() in {'PATH','PATHEXT','SYSTEMROOT','WINDIR','COMSPEC','OS','USERNAME','USERPROFILE','HOME','APPDATA','LOCALAPPDATA'}}
    for key in ('CANVASTTY_TERMINAL_SESSION_ID','CANVASTTY_ORCHESTRATION_ADDRESS','CANVASTTY_ORCHESTRATION_CAPABILITY','CANVASTTY_ORCHESTRATION_CONNECTION_ID'):
        env[key]=source[key]
    env.update(ELECTRON_RUN_AS_NODE='1',TMPDIR=str(home/'cache/scratch'),TMP=str(home/'cache/scratch'),TEMP=str(home/'cache/scratch'))
    broker=subprocess.Popen([contract['mcp_servers']['canvastty_agents']['command'],str(HERE.parent/'service/task-relay.mjs'),'--broker','--home',str(home)],
        env=env,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
    ready=queue.Queue()
    threading.Thread(target=lambda:ready.put(broker.stdout.readline()),daemon=True).start()
    try:
        if ready.get(timeout=5)!=b'READY\n':raise ValueError('Task relay did not start')
    except Exception:
        broker.kill();broker.wait(timeout=3);raise ValueError('Task relay did not start') from None
    return broker

if __name__=='__main__':sys.exit(main())
