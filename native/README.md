# Native job-control (Windows x64)

This review branch retains the exact EXE already inspected by the maintainer.
Its `build-metadata.json` is explicitly a historical equivalence receipt, not
an exact-byte deterministic-build claim. Two rebuilds matched the full PE after
excluding only COFF timestamp and Module MVID. To check a local rebuild without
executing either binary, run:

```text
python native/verify-build.py native/job-control.exe native-rebuild/job-control.exe
```

Exit 0 means normalized equality only; raw hashes and excluded fields are printed.
Rebuilding with build.cmd generates a fresh invocation receipt with exact local
paths and compiler arguments. No new native compilation was performed merely
to republish this already reviewed binary.

`job-control.cs` is the complete source of `job-control.exe`. It uses Windows Job
Objects and .NET Framework's `System.Web.Extensions.dll`; no NuGet packages or
agent credentials are needed. Ordinary-error process control is not a sandbox
against hostile processes running as the same user.

## Build without installing or starting agents

Requirements: Windows x64, Python 3.8+ on PATH and .NET Framework 4.x with
`%WINDIR%\Microsoft.NET\Framework64\v4.0.30319\csc.exe`.
The reviewed machine's compiler banner is **4.8.9232.0**, C# 5. Each new build's
actual compiler path, banner version and SHA-256 are recorded in `build-metadata.json`.
A different Framework installation may produce a different binary.

From cmd.exe, use a fresh output directory (existing EXE/metadata are refused):

```cmd
native\build.cmd native-rebuild
```

Run from the plugin root, not from `native/`. The CMD launcher runs its embedded
Python body (`python -x` skips the CMD first line); no PowerShell policy is changed
or bypassed. For direct use from PowerShell or Python-based packaging:

```powershell
python -x .\native\build.cmd .\native-rebuild
```

The Python body starts only the compiler (help/version query, then compilation)
using `subprocess.CREATE_NO_WINDOW`, without a shell; compiler TMP/TEMP/TMPDIR
point to the output directory. It does not start the helper or any agents and
does not install, publish, request authentication or change installed files.

The exact equivalent compiler command is:

```powershell
& "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /target:exe /platform:x64 /r:System.Web.Extensions.dll "/out:$PWD\native-rebuild\job-control.exe" "$PWD\native\job-control.cs"
```

Use the script for a windowless compiler process and captured `compile.log`.
`build-metadata.json` contains the exact argument array and working directory,
compiler banner version/SHA-256 and source/EXE SHA-256. Full plugin packaging uses
this same script, includes the source, this README, script and metadata next to
the compiled EXE, and verifies the hashes before creating and reopening the ZIP.
No optimization, debug or deterministic switches are passed. Compiler defaults,
including the installed default `csc.rsp` and Framework reference assemblies,
still apply; the receipt is not a hermetic toolchain archive.

## Verify what was delivered

```powershell
$m = Get-Content .\native\build-metadata.json -Raw | ConvertFrom-Json
(Get-FileHash .\native\job-control.cs -Algorithm SHA256).Hash.ToLowerInvariant() -eq $m.source_sha256
(Get-FileHash .\native\job-control.exe -Algorithm SHA256).Hash.ToLowerInvariant() -eq $m.executable_sha256
(Get-FileHash $m.compiler.path -Algorithm SHA256).Hash.ToLowerInvariant() -eq $m.compiler.sha256
```

These checks bind the packaged source and EXE to the recorded build invocation;
they do **not** by themselves prove that an older installed/published EXE was
compiled from that source. This Framework compiler does not advertise
`/deterministic` in `/help`; byte-for-byte reproducibility must not be assumed.
PE timestamps and the managed module MVID can differ between successive builds.

For the historical review, `.artifacts/github-review-native/` in the project
contains two independent rebuilds, compiler help and a comparison report. Its
comparison, if successful, masks only the four-byte COFF TimeDateStamp and the
specific 16-byte MVID referenced by the Module metadata row, then compares the
**entire remaining PE file**. That is stronger than comparing reflected method
IL alone: all other metadata, constants, signatures, P/Invoke mappings, managed
and Win32 resources, headers and machine-code/import bytes must also match.
It is not a signature/authenticity check, and a normalized match is not a raw
SHA-256 match. Consult the report for the actual result and exact masked offsets;
never infer historical equivalence from this README or from a successful smoke
check. If any other bytes differ, equivalence remains unproved.
