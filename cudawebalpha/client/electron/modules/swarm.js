/**
 * The two processes that make this machine part of a distributed model.
 *
 *   block server - holds whichever layers this machine was assigned and
 *                  answers with hidden states. Every machine runs one, because
 *                  every machine with a GPU can carry part of a model.
 *
 *   gateway      - the OpenAI-compatible API. Owns the tokenizer, the
 *                  embedding table, the LM head and sampling, and walks each
 *                  token through the machines holding the layers.
 *
 * Both bind LOOPBACK, deliberately.
 *
 * Windows Firewall grants inbound access per PROGRAM, and the permission the
 * user has already granted is for cudaweb.exe. python.exe has none, so a
 * worker listening on 0.0.0.0 has its SYNs dropped on any network Windows has
 * classified Public - the failure that cost the coordinator its LAN
 * reachability, at length, on real hardware. So the LAN-facing surface is the
 * app's own server on 1717, which proxies /api/cudawebdc/v1/blocks/* to the
 * worker here. One inbound port, one rule, no elevation, and python.exe is
 * never exposed to the network.
 *
 * Neither process is fatal. A machine whose Python runtime is not ready yet
 * still runs the app; it simply cannot take a share of a model until it is.
 */

const { spawn, spawnSync } = require("child_process");
const fs = require("fs");
const path = require("path");

// Where the block server listens, on loopback, behind the app's own port.
const BLOCK_PORT = 31333;
// The gateway, also loopback: /api/cudawebdc/chat and the OpenAI-compatible
// route both reach it from inside this process.
const GATEWAY_PORT = 31331;

const processes = { worker: null, gateway: null, linkdout: null };
const starting = { worker: null, gateway: null, linkdout: null };

function isRunning(which) {
  return Boolean(processes[which] && !processes[which].killed);
}

/** Where the cudawebDC package lives, packaged and in development. */
function sourceRoot() {
  const candidates = [];
  if (process.resourcesPath) {
    candidates.push(path.join(process.resourcesPath, "cudawebDC", "src"));
  }
  candidates.push(path.resolve(__dirname, "..", "..", "..", "cudawebDC", "src"));
  candidates.push(path.resolve(__dirname, "..", "..", "cudawebDC", "src"));

  for (const candidate of candidates) {
    if (fs.existsSync(path.join(candidate, "cudawebdc", "cli", "run_server.py"))) {
      return candidate;
    }
  }
  return null;
}

/** Where the LinkdOut service lives, packaged and in development. */
function linkdoutRoot() {
  const candidates = [];
  if (process.resourcesPath) {
    candidates.push(path.join(process.resourcesPath, "linkdout"));
  }
  candidates.push(path.resolve(__dirname, "..", "..", "..", "linkdout-backend"));
  candidates.push(path.resolve(__dirname, "..", "..", "linkdout-backend"));

  for (const candidate of candidates) {
    if (fs.existsSync(path.join(candidate, "main.py"))) return candidate;
  }
  return null;
}

/**
 * Where models live on this machine, in the order the app searches.
 *
 * Passed to both processes so they resolve a model id exactly the way the
 * Next routes do. A worker that resolves ids differently from the machine that
 * planned the placement is a very confusing failure: the placement is valid,
 * the node is online, and it reports that it does not have a model that is
 * plainly on its disk.
 */
function modelRoots(app) {
  const appData = process.env.APPDATA || path.join(app.getPath("home"), "AppData", "Roaming");
  return [
    path.join(appData, "cudaweb", "models", "downloaded"),
    path.join(appData, "cudaweb-client", "models", "downloaded"),
    path.join(app.getPath("home"), ".cache", "huggingface", "hub"),
  ].join(path.delimiter);
}

/**
 * Any Python 3 on this machine, for a service that only needs the standard
 * library.
 *
 * The bundled runtime is preferred when its interpreter exists - not when its
 * PACKAGES are ready, which is a different and much slower question. Falling
 * back to a system Python is safe here precisely because the caller has
 * declared it needs nothing installed.
 */
function anyPython() {
  const candidates = [];
  try {
    const { getRuntimePythonPath } = require("./runtime-manager");
    const runtimePython = getRuntimePythonPath();
    if (runtimePython && fs.existsSync(runtimePython)) candidates.push(runtimePython);
  } catch (_) {
    /* runtime manager unavailable; a system interpreter will do */
  }

  candidates.push(
    ...(process.platform === "win32" ? ["python.exe", "py.exe", "python"] : ["python3", "python"]),
  );

  for (const candidate of candidates) {
    try {
      const probe = spawnSync(candidate, ["-c", "import sys; print(sys.version_info[0])"], {
        encoding: "utf8",
        timeout: 10000,
        windowsHide: true,
      });
      if (probe.status === 0 && String(probe.stdout).trim() === "3") return candidate;
    } catch (_) {
      /* not this one */
    }
  }
  return null;
}

/**
 * Start one of the swarm processes.
 *
 * `requiresRuntime` is the important argument. The block server and the
 * gateway genuinely need the ML runtime - torch, the model code - so they wait
 * for it. LinkdOut does NOT: it is standard library only, deliberately, and
 * that is the whole reason it can run on the machine of the person who owns
 * the server. Making it wait for a torch install to validate meant that on a
 * machine where the runtime was still provisioning, or where validation timed
 * out, the LinkdOut tab reported the service unreachable - for a service that
 * had no reason to be waiting at all.
 */
function launch(
  which,
  args,
  { app, env = {}, cwd = null, pythonPathRoot = null, requiresRuntime = true },
) {
  if (isRunning(which)) return Promise.resolve({ started: true, reason: "already running" });
  if (starting[which]) return starting[which];

  starting[which] = (async () => {
    try {
      let pythonPath;

      if (requiresRuntime) {
        const { getRuntimePythonPath } = require("./runtime-manager");
        const { runtimeReady } = require("./runtime-gate");

        // Through the shared gate, not a check of its own: this is asked by the
        // coordinator, the block server and the gateway, and each check spawns a
        // torch import that costs tens of seconds.
        if (!(await runtimeReady())) {
          return { started: false, reason: "python runtime not ready yet" };
        }

        pythonPath = getRuntimePythonPath();
        if (!pythonPath || !fs.existsSync(pythonPath)) {
          return { started: false, reason: "runtime python not found" };
        }
      } else {
        pythonPath = anyPython();
        if (!pythonPath) {
          return { started: false, reason: "no Python 3 interpreter found on this machine" };
        }
      }

      const root = pythonPathRoot || sourceRoot();
      if (!root) return { started: false, reason: "package not found in this build" };

      const child = spawn(pythonPath, args, {
        cwd: cwd || undefined,
        env: {
          ...process.env,
          PYTHONPATH: root,
          PYTHONUNBUFFERED: "1",
          CUDAWEB_MODEL_ROOTS: modelRoots(app),
          ...env,
        },
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });

      processes[which] = child;

      const log = (data) => {
        const text = String(data).trim();
        // Python logging writes to stderr by default, so both streams are
        // ordinary output here rather than one being an error channel.
        if (text) console.log(`[${which}]`, text.slice(0, 500));
      };
      child.stdout?.on("data", log);
      child.stderr?.on("data", log);

      child.on("exit", (code, signal) => {
        console.log(`[${which}] exited code=${code}${signal ? ` signal=${signal}` : ""}`);
        processes[which] = null;
      });
      child.on("error", (err) => {
        console.error(`[${which}] failed to start:`, err.message);
        processes[which] = null;
      });

      return { started: true, reason: "launched" };
    } catch (err) {
      return { started: false, reason: err.message };
    } finally {
      starting[which] = null;
    }
  })();

  return starting[which];
}

/** This machine's share of the compute. */
function startBlockServer(app, options = {}) {
  const port = options.port || BLOCK_PORT;
  // The proxy route reads this to know where to forward. Set from the one
  // place that decides the port, so the two cannot drift into a route that
  // dials a port nothing is listening on.
  process.env.CUDAWEB_BLOCK_PORT = String(port);
  return launch(
    "worker",
    ["-m", "cudawebdc.cli.run_server", "--host", "127.0.0.1", "--port", String(port)],
    { app },
  );
}

/**
 * The API applications point at.
 *
 * Started on every machine rather than only the admin's: any member can be the
 * one running a distributed model, and a gateway with nothing placed is an
 * idle Python process that answers /v1/health honestly. Starting it lazily
 * would mean the first chat message paid for interpreter startup and a model
 * load at once.
 */
function startGateway(app, options = {}) {
  const port = options.port || GATEWAY_PORT;
  const coordinator = options.coordinatorUrl || "http://127.0.0.1:31330";
  return launch(
    "gateway",
    [
      "-m", "cudawebdc.cli.run_gateway",
      "--host", "127.0.0.1",
      "--port", String(port),
      "--coordinator", coordinator,
    ],
    { app },
  );
}

// Where LinkdOut listens, on loopback. The app proxies /api/linkdout/* to it,
// which is also what keeps it off the network: LinkdOut holds an organization's
// roster and its invite codes, and nothing about it wants to be reachable from
// outside this machine unless someone deliberately hosts it.
const LINKDOUT_PORT = 8100;

/**
 * The LinkdOut service, on this machine.
 *
 * Started like the coordinator, for the same reason: an org owner should be
 * able to create a server without first running a command in a terminal. It
 * imports only the standard library, so it needs nothing the runtime does not
 * already have - which is precisely why it was written that way.
 */
function startLinkdOut(app, options = {}) {
  const port = options.port || LINKDOUT_PORT;
  const root = linkdoutRoot();
  if (!root) {
    return Promise.resolve({ started: false, reason: "linkdout package not found in this build" });
  }

  process.env.LINKDOUT_API_URL =
    process.env.LINKDOUT_API_URL || `http://127.0.0.1:${port}/api/v1`;

  const dbPath = path.join(app.getPath("userData"), "linkdout", "linkdout.db");

  return launch(
    "linkdout",
    [
      path.join(root, "main.py"),
      "--host", "127.0.0.1",
      "--port", String(port),
      "--db", dbPath,
    ],
    {
      app,
      cwd: root,
      pythonPathRoot: root,
      // Standard library only - see linkdout-backend/app/store.py. It must not
      // wait behind a torch install it will never import.
      requiresRuntime: false,
      env: {
        // The control plane identities are borrowed from, matching what the
        // rest of the app signs in against.
        LINKDOUT_ALPHAWEB_API:
          process.env.LINKDOUT_ALPHAWEB_API ||
          process.env.NEXT_PUBLIC_API_URL ||
          "https://api.alphaweb.space/api/v1",
      },
    },
  );
}

let supervisor = null;

/**
 * Keep all three up, for as long as the app runs.
 *
 * Two failures this has to survive, and they are different. On a fresh install
 * the Python runtime is minutes away, so a single attempt at launch means a
 * machine that booted too early contributes nothing for the rest of the
 * session. And a process that starts and then DIES - killed, crashed, or shut
 * down with a machine that went to sleep - has to be brought back, which is
 * why this no longer stops watching once everything has been up once. A
 * LinkdOut that exited an hour ago is indistinguishable, from the tab, from
 * one that never started.
 */
function superviseSwarm(app, options = {}, intervalMs = 20000) {
  if (supervisor) return;

  const attempt = async () => {
    const results = await Promise.all([
      isRunning("worker")
        ? { started: true, reason: "already running" }
        : startBlockServer(app, options),
      isRunning("gateway")
        ? { started: true, reason: "already running" }
        : startGateway(app, options),
      isRunning("linkdout")
        ? { started: true, reason: "already running" }
        : startLinkdOut(app, options),
    ]);
    const names = ["block server", "gateway", "linkdout"];
    for (const [index, result] of results.entries()) {
      if (!result.started) console.log(`[swarm] ${names[index]} not started yet: ${result.reason}`);
    }
    return results.every((r) => r.started);
  };

  // Checked on a slower beat once everything is up: this is a liveness watch
  // at that point, not a startup race.
  const IDLE_INTERVAL_MS = 60000;
  let everythingUp = false;

  const schedule = (delay) => {
    supervisor = setTimeout(async () => {
      const up = await attempt().catch((err) => {
        console.warn("[swarm] supervision attempt failed:", err.message);
        return false;
      });
      if (up !== everythingUp) {
        everythingUp = up;
        if (up) console.log("[swarm] block server, gateway and linkdout are all up");
      }
      schedule(up ? IDLE_INTERVAL_MS : intervalMs);
    }, delay);
  };

  attempt()
    .catch((err) => {
      console.warn("[swarm] first supervision attempt failed:", err.message);
      return false;
    })
    .then((up) => {
      everythingUp = Boolean(up);
      schedule(up ? IDLE_INTERVAL_MS : intervalMs);
    });
}

function stopSwarm() {
  if (supervisor) {
    clearTimeout(supervisor);
    supervisor = null;
  }
  for (const which of ["worker", "gateway", "linkdout"]) {
    if (!isRunning(which)) continue;
    try {
      processes[which].kill();
    } catch (_) {
      /* already gone */
    }
    processes[which] = null;
  }
}

module.exports = {
  startBlockServer,
  startGateway,
  startLinkdOut,
  superviseSwarm,
  stopSwarm,
  isRunning,
  BLOCK_PORT,
  GATEWAY_PORT,
};
