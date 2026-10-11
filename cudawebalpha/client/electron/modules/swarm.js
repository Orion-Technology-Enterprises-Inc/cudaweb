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

const { spawn } = require("child_process");
const fs = require("fs");
const path = require("path");

// Where the block server listens, on loopback, behind the app's own port.
const BLOCK_PORT = 31333;
// The gateway, also loopback: /api/cudawebdc/chat and the OpenAI-compatible
// route both reach it from inside this process.
const GATEWAY_PORT = 31331;

const processes = { worker: null, gateway: null };
const starting = { worker: null, gateway: null };

function isRunning(which) {
  return Boolean(processes[which] && !processes[which].killed);
}

/** Where the cudawebDC package lives, packaged and in development. */
function engineSourceRoot() {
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
  // The shared list, so this can never drift from what the Next routes use.
  // It used to be %APPDATA% on every platform, which does not exist on Linux.
  const { getDownloadedModelRoots } = require("../../lib/utils/platform-paths");
  return getDownloadedModelRoots(app.getPath("userData")).join(path.delimiter);
}

/** Start one of the swarm processes once the ML runtime is ready. */
function launch(which, args, { app }) {
  if (isRunning(which)) return Promise.resolve({ started: true, reason: "already running" });
  if (starting[which]) return starting[which];

  starting[which] = (async () => {
    try {
      const { getRuntimePythonPath } = require("./runtime-manager");
      const { runtimeReady } = require("./runtime-gate");

      // Through the shared gate: each check spawns a torch import that costs
      // tens of seconds.
      if (!(await runtimeReady())) {
        return { started: false, reason: "python runtime not ready yet" };
      }

      const pythonPath = getRuntimePythonPath();
      if (!pythonPath || !fs.existsSync(pythonPath)) {
        return { started: false, reason: "runtime python not found" };
      }

      const root = engineSourceRoot();
      if (!root) return { started: false, reason: "package not found in this build" };

      const child = spawn(pythonPath, args, {
        env: {
          ...process.env,
          PYTHONPATH: root,
          PYTHONUNBUFFERED: "1",
          CUDAWEB_MODEL_ROOTS: modelRoots(app),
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

let supervisor = null;

/**
 * Keep both up, for as long as the app runs.
 *
 * Two failures this has to survive, and they are different. On a fresh install
 * the Python runtime is minutes away, so a single attempt at launch means a
 * machine that booted too early contributes nothing for the rest of the
 * session. And a process that starts and then DIES - killed, crashed, or shut
 * down with a machine that went to sleep - has to be brought back, which is
 * why this keeps watching after everything has been up once.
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
    ]);
    const names = ["block server", "gateway"];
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
        if (up) console.log("[swarm] block server and gateway are up");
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
  for (const which of Object.keys(processes)) {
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
  engineSourceRoot,
  startBlockServer,
  startGateway,
  superviseSwarm,
  stopSwarm,
  isRunning,
  BLOCK_PORT,
  GATEWAY_PORT,
};
