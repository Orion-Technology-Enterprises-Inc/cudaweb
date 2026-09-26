# cudaweb: fixing an install that will not finish

This file is written for **Claude Code running on the machine that is stuck**.
It assumes no knowledge of the codebase and no access to the other machines.

Installing cudaweb is two separate things, and only the second one ever fails:

1. **The application** — the NSIS installer. Fast, and reliable.
2. **The Python runtime** — a ~3.5 GB virtual environment built *after* first
   launch by downloading CUDA PyTorch and friends. This is what takes 10–40
   minutes, and what "the install is stuck" almost always means.

Until step 2 finishes the app runs, but the cudawebDC tab cannot hold model
layers, training will not start, and the window may sit on **"Checking Python
environment"**.

---

## Start here

```powershell
powershell -ExecutionPolicy Bypass -File "$env:LOCALAPPDATA\Programs\cudaweb\resources\scripts\collect-install-diagnostics.ps1"
```

It reads only — it changes nothing — and writes a single text file to the
Desktop. Read that file first. Its **section 9** states a reading of the
evidence, and sections 3, 5 and 6 carry the facts behind it.

If the app is not installed, the same script sits beside this document in the
source tree at `client/scripts/`.

---

## Where everything lives

| What | Path |
|---|---|
| Installed application | `%LOCALAPPDATA%\Programs\cudaweb\` |
| Runtime + venv | `%APPDATA%\cudaweb\runtime\venv\` |
| The Python the app looks for | `%APPDATA%\cudaweb\runtime\venv\Scripts\python.exe` |
| Per-attempt bootstrap log | `%APPDATA%\cudaweb\runtime\logs\bootstrap-<timestamp>.log` |
| Cumulative bootstrap log | `%APPDATA%\cudaweb\runtime\bootstrap.log` |
| Application logs | `%APPDATA%\cudaweb-client\logs\` |
| Requirements actually installed | `…\Programs\cudaweb\resources\python\requirements-cuda.txt` |
| The bootstrap script | `…\Programs\cudaweb\resources\bootstrap.ps1` |

Two things about the log directories that waste time if you do not know them:

- The **application** logs to `cudaweb-client`, while the **runtime** lives
  under `cudaweb`. Different folders, one letter apart in intent.
- The newest useful application log is usually `nextjs-<timestamp>.log`, not
  `app-<date>.log`. The `app-*.log` can be hours stale.

**The single most useful line in any of them** is what the runtime check says:

```
[Runtime Manager] isVenvReady() checking: ...\venv\Scripts\python.exe
[Runtime Manager] pythonExists() returned: false
```

---

## What "ready" means

The app does not trust a directory listing. It runs this, and requires the
marker on stdout:

```python
import torch
from transformers import AutoConfig, AutoTokenizer, AutoModelForCausalLM
from safetensors.torch import load_file
import accelerate, peft
torch.zeros(1)
print("runtime-probe-ok")
```

It imports **symbols, not modules**, deliberately: `transformers` 5 has a lazy
`__init__`, so `import transformers` succeeds against a half-written package
and the app would declare a broken runtime ready. If you want to know whether
the runtime is good, run exactly that (the collector does it for you, in
section 3).

---

## Failure catalogue

Each of these has been seen on real hardware. Match the signature, then apply
the fix.

### 1. Stuck on "Checking Python environment", nothing installing

**Signature** — in the application log:

```
[Runtime Manager] Runtime not ready, starting bootstrap...
[Runtime Manager] Removing invalid venv...
[Runtime Manager] Failed to remove invalid venv: EPERM, Permission denied: ...\venv
```

The bootstrap never starts, because deleting the old venv is a precondition and
one file inside it is held open — most often a large CUDA `.dll` that a virus
scanner is still reading.

**Fix** — move the venv aside; renaming usually succeeds where deleting does
not:

```powershell
$r = "$env:APPDATA\cudaweb\runtime"
Rename-Item "$r\venv" ("venv.stuck-" + (Get-Date -Format 'yyyyMMdd-HHmmss'))
```

Then restart the app. Delete the `venv.stuck-*` folder later, once whatever
held it has let go.

Section 5 of the diagnostics names the locked files. Builds from **2026-08-25**
onwards do this move automatically and keep retrying; on an older build it is
manual.

> Renaming is not guaranteed. A handle opened with no sharing at all blocks
> renaming the parent directory too. If the rename also fails, close other
> programs (or reboot) and try again — these locks are transient.

### 2. "appears to have stalled" after ~15 minutes

**Signature:**

```
Bootstrap produced no output for 15 minutes and appears to have stalled.
```

On builds **before 2026-08-25** this fired on downloads that were perfectly
healthy: the installer's output was being buffered to a temp file that nothing
read until it exited, so the watchdog that watches for output never saw any.

**Fix** — install a build dated 2026-08-25 or later. On a newer build this
message means the installer really did go quiet; check the network and disk
space (section 1).

### 3. The venv exists but the app still says not ready

**Signature** — `python.exe` exists, but the import probe in section 3 fails,
typically:

```
ModuleNotFoundError: No module named 'transformers'
```

The download was interrupted. The venv is incomplete, not corrupt.

**Fix** — let the bootstrap run again. It resumes: pip skips what is already
installed and fetches only what is missing. **Do not delete the venv** — that
throws away gigabytes that are already on disk and starts the download over.

### 4. No usable Python

**Signature:** `No suitable Python` in the bootstrap log.

**Fix** — install Python 3.12 or 3.13 from python.org and tick *"Add Python to
PATH"*, then restart the app. Section 4 of the diagnostics lists what the
machine already has.

### 5. A pinned package will not resolve

**Signature:** `Could not find a version that satisfies …`

Usually the wheel does not exist for this machine's Python version. Compare the
venv Python version (section 3) against
`resources\python\requirements-cuda.txt`. Those pins are deliberate and
verified against the PyTorch wheel index — prefer changing the Python version
over editing the pins.

### 6. Disk space

3.5 GB installed, and pip needs room to unpack on top of that. Under ~10 GB
free is worth ruling out first; section 1 reports it.

---

## Things not to do

- **Do not delete the venv to "start clean"** unless the diagnostics say it is
  locked or genuinely broken. An incomplete venv is resumable; a deleted one is
  another full download.
- **Do not edit the version pins** in `requirements-cuda.txt` to make an error
  go away. `transformers==5.15.0` and `torch==2.13.0+cu130` are deliberate and
  the app is tested against them.
- **Do not launch `cudaweb.exe` from an agent shell with output redirected.**
  It produces a storm of uncaught exceptions that do not happen on a normal
  launch and look exactly like a product bug. Launch it the way a user does.
- **Do not run a build while the app is running** — it holds files the build
  needs to replace.

---

## Handing it back

If none of the above matches, the diagnostics file is the thing to share. It
contains the machine, the runtime state, the probe result, the log tails and
the error lines already extracted — enough to work from without access to the
machine.
