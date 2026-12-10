"""Launch stock interactive Hermes with a filtered group-owned environment."""
from pathlib import Path
import argparse
import importlib.util
import json
import os
import subprocess
import sys

HERE=Path(__file__).resolve().parent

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
           "print(venv_python(selected_venv(Path(sys.argv[1]))))")
    metadata_env=dict(env,HERMES_HOME=str(install),HERMES_DISABLE_LAZY_INSTALLS='1')
    result=subprocess.run([sys.executable,'-I','-B','-c',probe,str(project)],env=metadata_env,
                          capture_output=True,text=True,timeout=10,
                          creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
    python=Path(result.stdout.strip())
    if result.returncode or not python.is_absolute() or not python.is_file():
        raise ValueError('Installed Hermes runtime is unavailable')
    env.update(HERMES_RUNTIME_DIR=str(install),HERMES_DISABLE_LAZY_INSTALLS='1',
               PYTHONPATH=str(project))
    entry="import runpy,sys;sys.path.insert(0,sys.argv.pop(1));runpy.run_module('hermes_cli.main',run_name='__main__')"
    return [str(python),'-I','-B','-c',entry,str(project),'--profile','default','chat'],env

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--home',required=True);parser.add_argument('--launcher',required=True)
    args=parser.parse_args()
    try:
        command,env=build_launch(args.home,args.launcher)
        # Inherit the host PTY; CREATE_NO_WINDOW detaches the interactive child's console.
        return subprocess.call(command,env=env)
    except (OSError,ValueError):
        print('Hermes не запущен: привязка группы недоступна.',file=sys.stderr)
        return 1

if __name__=='__main__':sys.exit(main())
