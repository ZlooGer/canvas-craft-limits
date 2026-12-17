"""Plugin-owned Hermes launch homes. Credentials stay in the original authority."""
from pathlib import Path
import argparse
import importlib.util
import json
import os
import re
import shutil
import sys
import uuid

HERE = Path(__file__).resolve().parent
MODEL = 'gpt-6.1-sol'


def policy():
    spec = importlib.util.spec_from_file_location('_agent_limits_launch_policy', HERE/'binding.py')
    if spec is None or spec.loader is None:
        raise ValueError('Group policy is unavailable')
    module = importlib.util.module_from_spec(spec); sys.modules[spec.name] = module; spec.loader.exec_module(module)
    return module


def read_rows(authority):
    path = Path(authority)
    if not path.is_absolute() or path.is_symlink() or path.stat().st_size > 4_194_304:
        raise ValueError('Original account authority is unavailable')
    try:
        data = json.loads(path.read_text(encoding='utf-8-sig'))
        rows = data['credential_pool']['openai-codex']
        if not isinstance(rows,list):
            raise ValueError()
        return rows
    except Exception:
        raise ValueError('Original account authority is unavailable') from None


def install_workflow(home, config):
    # Copy only the reviewed workflow files, never the default profile or its pool.
    bundle = HERE / 'group-policy'
    plugins = home / 'plugins'
    names = ['shared-agent-rules', 'goal-check']
    if home.parent.name != 'profiles':names.append('skill-relay')
    for name in names:
        target = plugins / name
        target.mkdir()
        files = ('__init__.py', 'plugin.yaml')
        if name == 'skill-relay':
            files += ('catalog.json', 'GUIDE.md')
        for filename in files:
            shutil.copyfile(bundle / name / filename, target / filename)
    shutil.copyfile(bundle / 'AGENTS.md', plugins / 'AGENTS.md')
    config['plugins'] = {'enabled': names}
    config['agent'] = {'verify_on_stop': 'auto', 'verify_guidance': False,
                       'reasoning_effort': 'medium'}
    config['delegation'] = {'reasoning_effort': 'medium'}


def prepare(root, group, authority, model=MODEL, *, proxy_store=None):
    rules = policy()
    root, authority = Path(root), Path(authority)
    if not root.is_absolute() or not authority.is_absolute() or root.is_symlink():
        raise ValueError('Group launch paths are unavailable')
    if model != MODEL or not isinstance(group,dict):
        raise ValueError('Group launch settings are unavailable')
    members = group.get('accountIds')
    if not isinstance(members,list) or not 1 <= len(members) <= 64 or len(set(members)) != len(members):
        raise ValueError('Group has no unique available accounts')
    spec=importlib.util.spec_from_file_location('_agent_limits_authority',HERE/'authority.py')
    if spec is None or spec.loader is None:raise ValueError('Group authority module is unavailable')
    module=importlib.util.module_from_spec(spec);sys.modules[spec.name]=module;spec.loader.exec_module(module)
    source=module.Authority.capture(authority,members)
    chosen=None
    for identity in members:
        bound=rules.Binding.freeze(group,identity)
        try:source.inspect(identity)
        except module.AuthorityUnavailable:continue
        chosen=bound;break
    if chosen is None:raise ValueError('No available account in this group')
    root.mkdir(parents=True,exist_ok=True)
    home = root/str(uuid.uuid4())
    home.mkdir(exist_ok=False)
    package = home/'plugins/model-providers/agent-limits'
    package.mkdir(parents=True)
    snapshot = {'version':1,'group_id':chosen.group_id,'account_id':chosen.account_id,
                'account_ids':list(members),'provider_id':chosen.provider_id,
                'authority':str(authority.resolve()),'model':model,
                'principal_binding':source.snapshot(),'refresh_state':str(root/'authority-transactions')}
    if proxy_store is None and root.name in ('profiles','runs') and root.parent.name=='hermes-launches':
        proxy_store=root.parent.parent
    if proxy_store is not None:
        if not Path(proxy_store).is_absolute():raise ValueError('Missing proxy store path')
        snapshot['proxy_store']=str(proxy_store)
    for name in ('binding.py','authority.py','guarded_client.py','renewal.py','proxy_rules.py'):
        shutil.copyfile(HERE/name,package/name)
    shutil.copyfile(HERE/'provider_entry.py',package/'__init__.py')
    (package/'plugin.yaml').write_text('name: agent-limits\nversion: 1.0.0\nkind: model-provider\ndescription: Group-bound Hermes provider\n',encoding='utf-8')
    (package/'binding.json').write_text(json.dumps(snapshot,ensure_ascii=False),encoding='utf-8')
    config = {'model':{'provider':chosen.provider_id,'default':model},
              'fallback_providers':[],'fallback_model':None,
              'auth':{'adopt_external_logins':False},'nous':{'guest':False},
              'telemetry':{'shared_metrics':{'enabled':False,'send':False,'offer_version':2}},
              'gateway':{'multiplex_profiles':[]},'providers':{'openai-codex':{'enabled':False}},
              'display':{'interface':'cli'},'checkpoints':{'enabled':False},
              'auxiliary':{name:{'provider':chosen.provider_id,'model':model,'fallback_chain':[]}
                           for name in ('compression','vision','title_generation','approval','review','mcp')}}
    install_workflow(home, config)
    if root.name=='runs' and root.parent.name=='hermes-launches':
        import hashlib
        scope=hashlib.sha256(json.dumps([chosen.group_id,members],separators=(',',':')).encode()).hexdigest()
        (home/'skill-relay-scope').write_text(scope,encoding='ascii')
    # JSON is a YAML subset; this new private config never merges the user's original config.
    (home/'config.yaml').write_text(json.dumps(config,ensure_ascii=False,indent=2),encoding='utf-8')
    (home/'.env').write_text('',encoding='utf-8')
    (home/'SOUL.md').write_text(
        'You are Hermes in the native CanvasTTY workflow. Your fixed battery/group is '+chosen.group_id+'.\n'
        'Use only owner-approved task IDs and revisions from the typed task service. The live task store, not this instruction snapshot, is authoritative.\n'
        'A group flag permits only NEW assignments; disabling it does not stop current tasks or manual terminals.\n'
        'On exhaustion WAIT for the SAME group reset. Never copy or rename the same work onto another battery, create replacement workers there, or change task bindings without the owner. Report the blocked state.\n'
        'Use the typed managed relay, not raw spawn/send or terminal commands to evade task assignments. These are behavioral instructions, not semantic or same-user OS isolation.\n',encoding='utf-8')
    return {'home':str(home),'provider':chosen.provider_id,'accountId':chosen.account_id,'groupId':chosen.group_id}


def launch_environment(home, source=None):
    home = Path(home)
    if not home.is_absolute() or not (home/'config.yaml').is_file():
        raise ValueError('Group launch home is unavailable')
    source = os.environ if source is None else source
    allowed = {'PATH','PATHEXT','SYSTEMROOT','WINDIR','COMSPEC','OS','USERNAME','USERPROFILE','HOME',
               'APPDATA','LOCALAPPDATA','PROGRAMFILES','PROGRAMFILES(X86)','PROGRAMDATA',
               'HTTP_PROXY','HTTPS_PROXY','ALL_PROXY','NO_PROXY','SSL_CERT_FILE','SSL_CERT_DIR',
               'REQUESTS_CA_BUNDLE','CURL_CA_BUNDLE','TERM','COLORTERM','TERM_PROGRAM','LANG','LC_ALL'}
    env = {key:value for key,value in source.items() if key.upper() in allowed}
    scratch = home/'cache/scratch';scratch.mkdir(parents=True,exist_ok=True)
    env.update(HERMES_HOME=str(home),CODEX_HOME=str(home/'no-external-codex'),PYTHONIOENCODING='utf-8',PYTHONUTF8='1',
               TMPDIR=str(scratch),TMP=str(scratch),TEMP=str(scratch))
    return env


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root',required=True);parser.add_argument('--authority',required=True)
    parser.add_argument('--group',required=True)
    parser.add_argument('--proxy-store')
    args=parser.parse_args()
    try:
        result=prepare(Path(args.root),json.loads(args.group),Path(args.authority),proxy_store=args.proxy_store)
    except Exception:
        print(json.dumps({'error':'Group launch refused: no available bound account'}))
        return 1
    print(json.dumps(result,ensure_ascii=True))
    return 0

if __name__=='__main__': sys.exit(main())
