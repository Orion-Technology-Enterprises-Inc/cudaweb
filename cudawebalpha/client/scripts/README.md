# scripts/

Two populations live here, and the difference matters at packaging time.

## Shipped into the packaged app

Only these five are copied to `resources/scripts/`, via the explicit
`extraResources` filter in `package.json`:

| Script | Why it ships |
| --- | --- |
| `bootstrap-core.js` | Located and run by `bootstrap.ps1` / `bootstrap.sh`, which `runtime-manager.js` spawns with `RESOURCES_PATH` set. |
| `read-yaml-config.js` | Called by `bootstrap.ps1` / `bootstrap.sh` to read `build-config.yaml`. |
| `logger.js` | `require("./logger")` from `bootstrap-core.js` — a hard dependency; bootstrap throws without it. |
| `runtime-probe.js` | Checks the runtime venv imports what the app needs; run by `runtime-manager.js`. |
| `collect-install-diagnostics.ps1` | Windows install-log collector; `main.js` prints the command to run it after three failed runtime installs. |

**If you add a script to the packaged startup path, add its filename to that
filter too.** The filter is an explicit allowlist, so a missing entry fails
silently at build time and only surfaces as a "not found" during bootstrap on a
clean install.

**A shipped script may not `require()` a bare module without first calling
`setupModuleResolution()`** (see the block at the top of `read-yaml-config.js`).
In a packaged build `js-yaml` and friends live inside
`resources/app.asar/node_modules`, while `resources/app/node_modules` exists but
holds only a Prisma stub. A plain `require("js-yaml")` anchors on the stub and
throws `MODULE_NOT_FOUND` on every clean install.

## Everything else — dev and build only

The rest (`build-electron.js`, `electron.js`, the Prisma preparation and
verification steps, `verify-cluster.mjs`, `vendor-llama-cpp-converter.mjs`) run
from a source checkout where `node_modules/` is present, so they require bare
modules directly. That is fine *because they are not shipped*.

## Verifying

From `dist/win-unpacked`, a shipped script should run standalone:

```
RESOURCES_PATH=<abs path to resources> ELECTRON_RUN_AS_NODE=1 ./cudaweb.exe resources/scripts/read-yaml-config.js python.min_version
```

`resources/scripts/` should contain exactly the five files above.
