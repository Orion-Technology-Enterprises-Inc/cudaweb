Bundled Python runtimes (optional).

scripts/bootstrap-core.js looks here first for an embedded interpreter, keyed by
platform:

    python/bundled/win32-x64/python.exe
    python/bundled/linux-x64/bin/python3

When nothing is here the bootstrap falls back to the system interpreter and
builds its venv from that. That is the current shipping behaviour - CudaWeb
requires Python 3.12+ on the host.

This directory exists so the electron-builder `extraResources` entry resolves;
without it packaging logs "file source doesn't exist".

To bundle a runtime, drop a python-build-standalone distribution into the
platform subfolder above. Nothing here is tracked except this file.
