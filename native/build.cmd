@python -x "%~f0" %* && exit /b 0 || exit /b 1
# The first line is a CMD launcher; Python -x skips it. No PowerShell policy changes.
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def main():
    parser = argparse.ArgumentParser(description='Build job-control without installing or starting agents.')
    parser.add_argument('output_directory', type=Path, help='Fresh output directory (no existing EXE/metadata)')
    parser.add_argument('--compiler', type=Path, default=Path(os.environ['WINDIR']) / 'Microsoft.NET/Framework64/v4.0.30319/csc.exe')
    args = parser.parse_args()
    source = Path(__file__).resolve().with_name('job-control.cs')
    compiler = args.compiler.resolve(strict=True)
    out = args.output_directory.resolve()
    out.mkdir(parents=True, exist_ok=True)
    executable = out / 'job-control.exe'
    metadata_path = out / 'build-metadata.json'
    if executable.exists() or metadata_path.exists():
        raise RuntimeError('Use a fresh output directory; existing EXE/metadata will not be overwritten.')
    env = {**os.environ, 'TMP': str(out), 'TEMP': str(out), 'TMPDIR': str(out)}
    source_hash, compiler_hash = digest(source), digest(compiler)
    help_result = subprocess.run([str(compiler), '/help'], cwd=source.parent, env=env, capture_output=True,
                                 timeout=20, creationflags=subprocess.CREATE_NO_WINDOW)
    (out / 'compiler-help.txt').write_bytes(help_result.stdout + help_result.stderr)
    version = re.search(rb'\bversion\s+([0-9.]+)', help_result.stdout, re.IGNORECASE)
    if help_result.returncode or not version:
        raise RuntimeError('Cannot identify compiler version; see compiler-help.txt')
    command = [str(compiler), '/nologo', '/target:exe', '/platform:x64', '/r:System.Web.Extensions.dll',
               '/out:' + str(executable), str(source)]
    compiled = subprocess.run(command, cwd=source.parent, env=env, capture_output=True,
                              timeout=60, creationflags=subprocess.CREATE_NO_WINDOW)
    (out / 'compile.log').write_bytes(compiled.stdout + compiled.stderr)
    if compiled.returncode:
        raise RuntimeError('Compiler failed; see compile.log')
    if source_hash != digest(source) or compiler_hash != digest(compiler):
        raise RuntimeError('Source/compiler changed during compilation.')
    if executable.read_bytes()[:2] != b'MZ':
        raise RuntimeError('Compiler output is not an executable.')
    metadata = {'schema_version': 1, 'source': 'job-control.cs', 'source_sha256': source_hash,
                'executable': 'job-control.exe', 'executable_sha256': digest(executable),
                'compiler': {'path': str(compiler), 'version': version.group(1).decode('ascii'), 'sha256': compiler_hash},
                'command': command, 'working_directory': str(source.parent), 'deterministic': False,
                'verification': 'Hashes bind this invocation to these files; not proof of byte-identical historical rebuilds.'}
    metadata_path.write_text(json.dumps(metadata, indent=2), encoding='utf-8')
    print(metadata_path)


if __name__ == '__main__':
    main()
