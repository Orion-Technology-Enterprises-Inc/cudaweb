/**
 * Making sure THIS machine's block server is up before anyone is told it is not.
 *
 * THE FAILURE THIS EXISTS FOR
 * ---------------------------
 * Assign a placement, and the machine holding the second half answers:
 *
 *   Node parent could not take layers 25-36: "The block server on this machine
 *   is not answering (http://127.0.0.1:31333: fetch failed)."
 *
 * Every word of that is accurate and none of it is actionable. The block
 * server is a local Python process the app itself starts and supervises, so
 * the person reading it can do nothing except restart the app - and restarting
 * is what produced the message, because a freshly started worker needs the
 * better part of a minute to import torch and initialise CUDA.
 *
 * Three different states were collapsed into that one sentence:
 *
 *   - starting            - wait, it will answer
 *   - not started         - start it, then wait
 *   - runtime unbuildable - stop waiting and go and look at that machine
 *
 * This tells them apart. It is the exact counterpart of ensureGateway() in
 * ./gateway.js, and it reaches the swarm module the same way: the Next server
 * runs INSIDE the Electron main process, so main.js hands it over on a global
 * rather than this importing electron/ and dragging a main-process module
 * through the client bundler.
 */

/**
 * Resolved per call, not frozen at import.
 *
 * startBlockServer() sets CUDAWEB_BLOCK_PORT from the one place that decides
 * the port. A module that read it at import time would capture whatever was
 * set when the first request happened to load this file.
 */
export function blockServerUrl() {
  return `http://127.0.0.1:${process.env.CUDAWEB_BLOCK_PORT || 31333}`;
}

/**
 * What the worker says about itself.
 *
 * Never throws. `answering: false` means the port refused the connection -
 * nothing is there. Everything else is the worker's own account of its state,
 * which it can give from the moment it binds because binding now happens
 * before the torch import rather than after it (cudawebdc/cli/run_server.py).
 */
export async function blockHealth(timeoutMs = 4000) {
  const url = blockServerUrl();
  try {
    const res = await fetch(`${url}/v1/blocks/health`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (!res.ok) {
      return { answering: true, ready: false, stage: `health returned HTTP ${res.status}`, url };
    }
    const payload = await res.json().catch(() => ({}));
    return {
      answering: true,
      // An older worker predates the readiness field. It only ever answered
      // once it was warm, so its silence on the subject means ready.
      ready: payload.ready !== false,
      stage: payload.stage || 'ready',
      error: payload.error || null,
      device: payload.device || null,
      spans: payload.spans || [],
      url
    };
  } catch (err) {
    return { answering: false, ready: false, stage: err.message, url };
  }
}

/**
 * Answering and warm, or started and waited for, or a named reason why not.
 *
 * Returns a `state`, not a boolean, because the five outcomes need five
 * different responses and collapsing them is the whole bug:
 *
 *   ready       - go ahead
 *   starting    - wait; it will be along
 *   no-runtime  - that machine is still installing Python packages, minutes
 *   broken      - its runtime failed to build; waiting achieves nothing
 *   unavailable - this process cannot start it at all
 *
 * The reason text is written to be read after a machine's NAME ("sagax: its
 * block server is still starting"), because that is how every caller here
 * reports it.
 *
 * `needRuntime` is the difference between "is anyone home" and "can you take
 * layers". Asking whether a checkpoint is on disk needs only the former, and
 * making that question wait on a torch import would put a minute into opening
 * the Shards panel.
 */
export async function ensureBlockServer({ waitMs = 90000, needRuntime = true } = {}) {
  let health = await blockHealth();

  if (health.answering && (health.ready || !needRuntime)) {
    return { ok: true, state: 'ready', started: false, health };
  }

  // A worker whose runtime failed will never become ready, so waiting for it
  // is time spent to arrive at the same answer.
  if (health.answering && health.error) {
    return {
      ok: false,
      state: 'broken',
      started: false,
      health,
      reason:
        `its block server is running, but its Python runtime did not come up: ${health.error}. ` +
        'Until that is fixed this machine cannot hold layers of a model. The app rebuilds the ' +
        'runtime in the background after an install; if it has settled and still says this, ' +
        'the install did not finish.'
    };
  }

  if (!health.answering) {
    const swarm = globalThis.__cudawebSwarm;
    if (!swarm?.startBlockServer || !globalThis.__cudawebElectronApp) {
      return {
        ok: false,
        state: 'unavailable',
        started: false,
        health,
        reason:
          `its block server is not answering at ${health.url}, and that process cannot start ` +
          'it. It runs alongside the app; restarting the app will bring it back.'
      };
    }

    let result;
    try {
      result = await swarm.startBlockServer(globalThis.__cudawebElectronApp);
    } catch (err) {
      return {
        ok: false,
        state: 'unavailable',
        started: false,
        health,
        reason: `its block server could not be started: ${err.message}`
      };
    }

    if (!result?.started) {
      // Almost always "python runtime not ready yet", and that is a wait of
      // minutes, not seconds - a different answer from a cold start, and the
      // reason these are separate states.
      return {
        ok: false,
        state: 'no-runtime',
        started: false,
        health,
        reason:
          `its block server could not be started: ${result?.reason || 'unknown reason'}. It ` +
          'needs the Python runtime, which the app installs in the background on a new ' +
          'machine and which takes several minutes.'
      };
    }
  }

  // Give it its moment. The caller's very next act is to hand it a gigabyte of
  // weights, so reporting success before it can accept them buys nothing.
  //
  // waitMs of 0 is meaningful and used: it means "start it and tell me what
  // state it is in", which is what a health check wants.
  const deadline = Date.now() + waitMs;
  let last = health;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    last = await blockHealth();
    if (last.answering && (last.ready || !needRuntime)) {
      return { ok: true, state: 'ready', started: true, health: last };
    }
    if (last.answering && last.error) {
      return {
        ok: false,
        state: 'broken',
        started: true,
        health: last,
        reason: `its block server started, but its Python runtime did not: ${last.error}`
      };
    }
  }

  return {
    ok: false,
    state: 'starting',
    started: true,
    health: last,
    reason: last.answering
      ? `its block server is still starting (${last.stage}). It imports torch and initialises ` +
        'CUDA first, which takes about a minute on a cold start.'
      : 'its block server has been started and has not begun answering yet. It imports torch ' +
        'and initialises CUDA first, which takes about a minute on a cold start.'
  };
}
