/**
 * Keeping this machine on its organization's node network, from the main
 * process.
 *
 * WHY NOT THE RENDERER
 * --------------------
 * The heartbeat used to live only in the browser side of the app. That works
 * while the window is idle and fails exactly when it matters: start a dataset
 * generation and the renderer is busy for minutes, its timers slip, the
 * coordinator stops hearing from this machine, and the node is swept to
 * SUSPECT and then DOWN. The machine is working hard - that is why it went
 * offline. A member reported precisely this: the second node was lost the
 * moment a generation began on the other computer.
 *
 * So the beat moved here, to a process that is doing nothing else. The
 * renderer still beats, which is harmless duplication and is what establishes
 * the credentials in the first place; this is the one that survives load.
 *
 * Credentials come from a file the heartbeat route writes on every beat it
 * serves. That avoids inventing an IPC channel and a preload surface for one
 * string, and it means a machine that has joined stays joined across restarts
 * without the renderer having to be open at all.
 */

const { execFile } = require("child_process");
const fs = require("fs");
const path = require("path");

// Matches HEARTBEAT_INTERVAL_S in cudawebDC/src/cudawebdc/constants.py. The
// coordinator advertises the real value on every reply and this follows it.
const DEFAULT_BEAT_MS = 5000;
const MIN_BEAT_MS = 3000;
const MAX_BEAT_MS = 30000;

// nvidia-smi is a process launch. Free VRAM is what placement divides, so it
// has to be fresh - but not every five seconds.
const GPU_TTL_MS = 15000;

let timer = null;
let beatMs = DEFAULT_BEAT_MS;
let gpuCache = { at: 0, gpus: [] };
let credentialsPath = null;

/** Where the heartbeat route leaves what this machine needs to identify itself. */
function credentialsFile(app) {
  return path.join(app.getPath("userData"), "cudawebdc-node.json");
}

function readCredentials() {
  if (!credentialsPath) return null;
  try {
    const stored = JSON.parse(fs.readFileSync(credentialsPath, "utf8"));
    if (!stored?.nodeToken || !stored?.coordinatorUrl) return null;
    return stored;
  } catch (_) {
    // Never joined, or the file is mid-write. Either way there is nothing to
    // send this beat.
    return null;
  }
}

/** Persist the credentials a beat proved good. Called by the heartbeat route. */
function rememberCredentials(app, credentials) {
  if (!credentials?.nodeToken || !credentials?.coordinatorUrl) return;
  try {
    fs.writeFileSync(
      credentialsFile(app),
      JSON.stringify({
        coordinatorUrl: credentials.coordinatorUrl,
        nodeId: credentials.nodeId || null,
        nodeToken: credentials.nodeToken,
        dataAddress: credentials.dataAddress || null,
      }),
      { encoding: "utf8", mode: 0o600 },
    );
  } catch (err) {
    console.warn("[heartbeat] could not persist node credentials:", err.message);
  }
}

function nvidiaSmiPath() {
  if (process.platform === "win32") {
    const win = process.env.WINDIR || "C:\\Windows";
    // Sysnative first: the un-redirected view of System32 for a 32-bit host.
    for (const dir of ["Sysnative", "System32"]) {
      const candidate = path.join(win, dir, "nvidia-smi.exe");
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  return "nvidia-smi";
}

/** GPUs in the shape the coordinator's registry stores them in. */
function probeGpus() {
  if (Date.now() - gpuCache.at < GPU_TTL_MS) return Promise.resolve(gpuCache.gpus);

  return new Promise((resolve) => {
    execFile(
      nvidiaSmiPath(),
      [
        "--query-gpu=index,name,memory.total,memory.used,compute_cap",
        "--format=csv,noheader,nounits",
      ],
      { timeout: 8000, windowsHide: true },
      (err, stdout) => {
        if (err) {
          // A machine with no NVIDIA driver still beats; it simply contributes
          // no VRAM, and the registry keeps whatever it last knew.
          gpuCache = { at: Date.now(), gpus: [] };
          return resolve([]);
        }
        const gpus = [];
        for (const line of String(stdout).trim().split("\n")) {
          const parts = line.split(",").map((p) => p.trim());
          if (parts.length < 4) continue;
          const totalMb = parseFloat(parts[2]) || 0;
          const usedMb = parseFloat(parts[3]) || 0;
          gpus.push({
            index: parseInt(parts[0], 10) || 0,
            name: parts[1],
            // snake_case: the registry reads these names, and the JavaScript
            // spelling is silently recorded as zero VRAM.
            vram_total: Math.round(totalMb * 1024 * 1024),
            vram_free: Math.round(Math.max(0, totalMb - usedMb) * 1024 * 1024),
            compute_capability: parts[4] || "0.0",
          });
        }
        gpuCache = { at: Date.now(), gpus };
        resolve(gpus);
      },
    );
  });
}

async function beat(app) {
  const stored = readCredentials();
  if (!stored) return;

  const os = require("os");
  const base = String(stored.coordinatorUrl).replace(/\/+$/, "");
  const gpus = await probeGpus();

  try {
    const res = await fetch(`${base}/v1/heartbeat`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${stored.nodeToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        gpus: gpus.length ? gpus : undefined,
        dataAddress: stored.dataAddress || "",
        ramTotal: os.totalmem(),
        ramFree: os.freemem(),
      }),
      signal: AbortSignal.timeout(8000),
    });

    if (res.status === 401) {
      // Revoked. Drop the credentials rather than beating against a 401 for
      // the life of the app.
      console.log("[heartbeat] this machine is no longer enrolled; clearing credentials");
      try {
        fs.unlinkSync(credentialsFile(app));
      } catch (_) {
        /* already gone */
      }
      return;
    }

    const payload = await res.json().catch(() => ({}));
    // The organization's engine key, for the completions route in this same
    // process (lib/cudawebdc/engines.js, which reads the same global). Kept in
    // memory only. Absent from an older coordinator: leave things as they are.
    if (payload.engineAccess !== undefined) {
      globalThis.__cudawebdcEngineAccess = payload.engineAccess?.key
        ? {
            key: payload.engineAccess.key,
            mode: payload.engineAccess.mode || null,
            at: Date.now(),
            source: "heartbeat",
          }
        : null;
    }
    if (Number(payload.nextBeatS) > 0) {
      beatMs = Math.min(MAX_BEAT_MS, Math.max(MIN_BEAT_MS, Number(payload.nextBeatS) * 1000));
    }
  } catch (_) {
    // The machine hosting the swarm being off is ordinary, not an error.
  }
}

/**
 * Beat for as long as the app is running.
 *
 * A chained timeout rather than an interval: a beat that takes eight seconds
 * to time out must not have three more queued behind it.
 */
function startNodeHeartbeat(app) {
  if (timer) return;
  credentialsPath = credentialsFile(app);

  const tick = async () => {
    await beat(app);
    if (timer !== null) timer = setTimeout(tick, beatMs);
  };

  timer = setTimeout(tick, 1000);
  console.log("[heartbeat] main-process node heartbeat started");
}

function stopNodeHeartbeat() {
  if (timer) clearTimeout(timer);
  timer = null;
}

module.exports = {
  startNodeHeartbeat,
  stopNodeHeartbeat,
  rememberCredentials,
  credentialsFile,
};
