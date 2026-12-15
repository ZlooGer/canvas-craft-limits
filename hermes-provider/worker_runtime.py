"""One dependency generation shared by private worker profiles, never owner profiles."""
from pathlib import Path
import argparse,json,os,subprocess,sys,time,uuid

def _ready(project):
 from pm.environments import committed_venv,site_packages
 environment=committed_venv(project)
 return environment is not None and site_packages(environment).is_dir()

def _repair(root,launcher,project):
 from hermes_cli.local_runtime.processes import spawn_server
 from launch_home import launch_environment
 home=root/'profiles'/'.prepare';home.mkdir(parents=True,exist_ok=True)
 env=launch_environment(home) if (home/'config.yaml').is_file() else {k:v for k,v in os.environ.items() if k.upper() in {'PATH','PATHEXT','SYSTEMROOT','WINDIR','COMSPEC','OS','USERNAME','USERPROFILE','HOME','APPDATA','LOCALAPPDATA','HTTP_PROXY','HTTPS_PROXY','ALL_PROXY','NO_PROXY'}}
 scratch=root/'cache'/'scratch';scratch.mkdir(parents=True,exist_ok=True)
 env.update(HERMES_HOME=str(home),HERMES_RUNTIME_DIR=str(root/'tools'),HERMES_DISABLE_LAZY_INSTALLS='1',PYTHONDONTWRITEBYTECODE='1',PYTHONUTF8='1',TMPDIR=str(scratch),TMP=str(scratch),TEMP=str(scratch),UV_HTTP_TIMEOUT='120')
 # Stock job owner kills only this suspended-before-assignment PM process tree.
 with (root/('dependency-preparation-'+str(uuid.uuid4())+'.log')).open('xb') as log:
  process,job=spawn_server([str(launcher),'pm','repair'],cwd=home,env=env,stdout=log,stderr=subprocess.STDOUT)
  try:
   if process.wait(timeout=480):raise ValueError('Private worker dependencies could not be prepared')
  finally:
   if job is not None:job.close()
   if process.poll() is None:process.kill()
   process.wait(timeout=10)

def prepare(root,launcher,check_only=False):
 root,launcher=Path(root),Path(launcher)
 if sys.platform!='win32' or not root.is_absolute() or root.is_symlink() or not launcher.is_absolute() or not launcher.is_file():raise ValueError('Private worker runtime unavailable')
 project=launcher.parent.parent/'hermes-agent'
 if not (project/'pm/environments.py').is_file():raise ValueError('Installed PM metadata unavailable')
 sys.path.insert(0,str(project));sys.path.insert(0,str(Path(__file__).resolve().parent))
 # Native profiles share only dependency state; config/task/provider snapshots stay per launch.
 os.environ['HERMES_HOME']=str(root/'profiles'/'.prepare')
 os.environ['HERMES_RUNTIME_DIR']=str(root/'tools')
 os.environ['PYTHONDONTWRITEBYTECODE']='1'
 if _ready(project):return {'ready':True,'repaired':False,'root':str(root)}
 if check_only:raise ValueError('Private worker dependencies are not ready')
 if any((project/name).exists() for name in ('.update-incomplete','.lazy-refresh-incomplete')):raise ValueError('Owner recovery markers require owner action')
 root.mkdir(parents=True,exist_ok=True)
 from hermes_cli.runtime_state import _lock
 fd=os.open(root/'.worker-preparation.lock',os.O_CREAT|os.O_RDWR,0o600);deadline=time.monotonic()+480
 try:
  while not _lock(fd,wait=False):
   if time.monotonic()>=deadline:raise ValueError('Private worker preparation busy')
   time.sleep(.1)
  if _ready(project):return {'ready':True,'repaired':False,'root':str(root)}
  _repair(root,launcher,project)
  if not _ready(project):raise ValueError('No private dependency environment committed')
  return {'ready':True,'repaired':True,'root':str(root)}
 finally:os.close(fd)

def main():
 p=argparse.ArgumentParser(description=__doc__);p.add_argument('--root',required=True);p.add_argument('--launcher',required=True);p.add_argument('--check-only',action='store_true');a=p.parse_args()
 try:print(json.dumps(prepare(a.root,a.launcher,a.check_only)));return 0
 except Exception:print('Private Hermes worker dependencies unavailable; no worker was acknowledged.',file=sys.stderr);return 1
if __name__=='__main__':sys.exit(main())
