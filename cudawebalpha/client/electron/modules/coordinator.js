/**
 * cudawebDC coordinator lifecycle.
 *
 * The coordinator is the control plane for one organization's swarm: it mints
 * enrollment codes, holds membership, and gates approval. It runs as a small
 * Python process on the parent machine - the org admin's - and the Organization
 * tab talks to it through /api/cudawebdc/enroll and /api/cudawebdc/nodes/[id].
 *
 * WHY IT IS STARTED HERE
 * ----------------------
 * Requiring an admin to run a command in a terminal before they can add a
 * second machine would make the feature unusable for the people it is for. So
 * the app starts it, on loopback, with a token this process generates.
 *
 * The token is put in this process's environment rather than handed to the
 * renderer. The Next API routes run in this same process and read it from
 * there, so the browser side can ask for a code or an approval but can never
 * mint one itself - which keeps the approval gate meaningful.
 *
 * The app starts it on 0.0.0.0 so machines on the LAN can enroll. The
 * coordinator's own default is still 127.0.0.1 - that default is right for
 * someone running it by hand, and wrong for the swarm this app exists to
 * form, which is why the host is passed explicitly here.
 */

const { spawn } = require("child_process");
const { startProxy, stopProxy, INTERNAL_PORT } = require("./coordinator-proxy");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

let coordinatorProcess = null;
let startPromise = null;
let supervisor = null;
// Whether the ports other machines need are actually open. Surfaced so the UI
// can explain "fetch failed" instead of leaving people to guess.
let lastProxyStatus = null;

/** Whether other machines can actually reach this coordinator. */
function getReachability() {
  return lastProxyStatus;
}


const DEFAULT_PORT = 31330;

/**
 * The shared secret between this app and the coordinator it runs.
 *
 * Established at startup, BEFORE anything else, and never conditional on the
 * coordinator having started.
 *
 * It used to be minted inside startCoordinator, after the Python runtime check
 * - so on any machine where the runtime was still bootstrapping, or where the
 * first attempt failed and a retry succeeded, the token was never set at all.
 * The API routes read it from this process's environment and, finding nothing,
 * told the organization's own admin "the coordinator only runs on an
 * organization admin machine" on their own admin machine. They could not mint
 * an enrollment code, so no second machine could join, on the one machine
 * where that has to work.
 *
 * Persisted in userData so it survives a restart: the registry stores the
 * token it was given, and a fresh secret every launch would invalidate nothing
 * but is one more thing that can differ between two places.
 */
function ensureAdminToken(app) {
  if (process.env.CUDAWEBDC_ADMIN_TOKEN) return process.env.CUDAWEBDC_ADMIN_TOKEN;

  const tokenPath = path.join(app.getPath("userData"), "coordinator", "admin-token");
  let token = "";
  try {
    token = fs.readFileSync(tokenPath, "utf8").trim();
  } catch (_) {
    /* first run */
  }

  if (!token) {
    token = crypto.randomBytes(32).toString("hex");
    try {
      fs.mkdirSync(path.dirname(tokenPath), { recursive: true });
      fs.writeFileSync(tokenPath, token, { encoding: "utf8", mode: 0o600 });
    } catch (err) {
      // A token that cannot be persisted still works for this run, which is
      // far better than an admin who cannot issue a code.
      console.warn("[coordinator] could not persist the admin token:", err.message);
    }
  }

  process.env.CUDAWEBDC_ADMIN_TOKEN = token;
  return token;
}

/** Where the coordinator package lives, packaged and in development. */
function coordinatorSourceRoot() {
  const candidates = [];
  if (process.resourcesPath) {
    // extraResources copies ../cudawebDC to resources/cudawebDC
    candidates.push(path.join(process.resourcesPath, "cudawebDC", "src"));
  }
  candidates.push(path.resolve(__dirname, "..", "..", "..", "cudawebDC", "src"));
  candidates.push(path.resolve(__dirname, "..", "..", "cudawebDC", "src"));

  for (const candidate of candidates) {
    if (fs.existsSync(path.join(candidate, "cudawebdc", "cli", "run_coordinator.py"))) {
      return candidate;
    }
  }
  return null;
}

function isRunning() {
  return Boolean(coordinatorProcess && !coordinatorProcess.killed);
}

/**
 * Start the coordinator if it is not already up.
 *
 * Resolves with {started, reason} rather than throwing: a machine with no
 * Python runtime yet is a normal state during first run, and the app must not
 * fail to launch because the swarm control plane could not start.
 */
async function startCoordinator(options = {}) {
  if (isRunning()) return { started: true, reason: "already running" };
  if (startPromise) return startPromise;

  startPromise = (async () => {
    try {
      const { getRuntimePythonPath } = require("./runtime-manager");
      const { runtimeReady } = require("./runtime-gate");

      // Shared with the block server and the gateway - see runtime-gate.js.
      // Three independent checks on three timers turned a machine that was
      // still installing packages into one that could not finish installing
      // them.
      if (!(await runtimeReady())) {
        return { started: false, reason: "python runtime not ready yet" };
      }

      const pythonPath = getRuntimePythonPath();
      if (!pythonPath || !fs.existsSync(pythonPath)) {
        return { started: false, reason: "runtime python not found" };
      }

      const sourceRoot = coordinatorSourceRoot();
      if (!sourceRoot) {
        return { started: false, reason: "cudawebDC package not found in this build" };
      }

      // Already established at app start, and shared with the Next routes
      // through this process's environment. Read here rather than minted, so
      // the token exists whether or not this start attempt succeeds.
      const adminToken = options.adminToken || process.env.CUDAWEBDC_ADMIN_TOKEN || "";

      // The coordinator itself binds LOOPBACK, on an internal port. Exposing
      // python.exe to the network is what Windows Firewall blocks, and it is
      // also more surface than this needs: the process that faces the LAN is
      // the proxy inside cudaweb.exe, which Windows already permits.
      const publicPort = options.port || DEFAULT_PORT;
      const port = INTERNAL_PORT;
      const dataDir = options.dataDir;

      const args = [
        "-m",
        "cudawebdc.cli.run_coordinator",
        "--port",
        String(port),
      ];
      // Always loopback. A caller asking for 0.0.0.0 is asking for LAN
      // reachability, and that is now the proxy's job.
      args.push("--host", "127.0.0.1");
      // The port peers reach this machine's data plane on: the app's own
      // server, which proxies block traffic to the worker on loopback. The
      // parent registers itself instead of enrolling, so this is the only
      // place its address is ever set - and without it the admin's machine is
      // unaddressable, so a placement that puts layers there yields a chain
      // with a hop nobody can dial.
      args.push(
        "--data-port",
        String(options.dataPort || process.env.CUDAWEB_PEER_PORT || 1717),
      );
      if (dataDir) args.push("--data-dir", dataDir);
      if (options.orgId) args.push("--org-id", String(options.orgId));

      const child = spawn(pythonPath, args, {
        env: {
          ...process.env,
          PYTHONPATH: sourceRoot,
          CUDAWEBDC_ADMIN_TOKEN: adminToken,
          PYTHONUNBUFFERED: "1",
        },
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });

      coordinatorProcess = child;

      child.stdout?.on("data", (d) => {
        const text = String(d).trim();
        if (text) console.log("[coordinator]", text.slice(0, 400));
      });
      child.stderr?.on("data", (d) => {
        const text = String(d).trim();
        // The coordinator logs to stderr by default; this is normal output,
        // not an error stream.
        if (text) console.log("[coordinator]", text.slice(0, 400));
      });

      child.on("exit", (code, signal) => {
        console.log(
          `[coordinator] exited code=${code}${signal ? ` signal=${signal}` : ""}`,
        );
        coordinatorProcess = null;
      });

      child.on("error", (err) => {
        console.error("[coordinator] failed to start:", err.message);
        coordinatorProcess = null;
      });

      // The LAN-facing half. Started after the coordinator is spawned and
      // owned by cudaweb.exe, which is the whole point: Windows already
      // permits this program inbound, so no rule and no elevation is needed.
      const proxy = await startProxy({ publicPort, internalPort: port });
      lastProxyStatus = proxy;
      if (!proxy.ok) {
        console.warn(
          `[coordinator] running, but not reachable from other machines: ${proxy.reason}`,
        );
      }

      return {
        started: true,
        port: publicPort,
        internalPort: port,
        reachable: proxy.ok,
        reachableReason: proxy.reason,
        reason: "launched",
      };
    } catch (err) {
      return { started: false, reason: err.message };
    } finally {
      startPromise = null;
    }
  })();

  return startPromise;
}

/**
 * Keep trying until the coordinator is actually up.
 *
 * On a fresh install the Python runtime is minutes away, and both retry paths
 * in main.js only ever re-checked the runtime - neither started the
 * coordinator. So a machine whose first attempt came too early never ran one
 * for the rest of the session, and the admin had no way to add a node short of
 * restarting the app and getting the timing right.
 *
 * Polls rather than hooks the bootstrap: startCoordinator already reports
 * "python runtime not ready yet" cheaply and does nothing else, so asking
 * again every 20 seconds costs nothing and needs no coordination with whatever
 * the installer is doing.
 */
function superviseCoordinator(options = {}, intervalMs = 20000) {
  if (supervisor) return;

  const attempt = async () => {
    if (isRunning()) return true;
    try {
      const result = await startCoordinator(options);
      if (result.started) {
        console.log(
          `[coordinator] ${result.reason}${result.port ? ` on port ${result.port}` : ""}` +
            (result.reachable === false ? ` (not reachable: ${result.reachableReason})` : ""),
        );
        return true;
      }
      console.log(`[coordinator] not started yet: ${result.reason}`);
    } catch (err) {
      console.error("[coordinator] start attempt failed:", err.message);
    }
    return false;
  };

  attempt().then((up) => {
    if (up) return;
    supervisor = setInterval(async () => {
      if (await attempt()) {
        clearInterval(supervisor);
        supervisor = null;
      }
    }, intervalMs);
  });
}

function stopCoordinator() {
  if (supervisor) {
    clearInterval(supervisor);
    supervisor = null;
  }
  // Always stop the proxy, even if the coordinator is already gone: a listener
  // on 31330 with nothing behind it accepts connections and then drops them,
  // which is harder to diagnose than a refused connection.
  stopProxy();
  if (!isRunning()) return false;
  try {
    coordinatorProcess.kill();
  } catch (_) {
    /* already gone */
  }
  coordinatorProcess = null;
  return true;
}

module.exports = {
  ensureAdminToken,
  startCoordinator,
  superviseCoordinator,
  getReachability,
  stopCoordinator,
  isRunning,
  coordinatorSourceRoot,
};
