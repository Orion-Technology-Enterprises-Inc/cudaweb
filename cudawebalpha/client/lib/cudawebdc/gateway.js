/**
 * Making sure the cluster gateway is actually running before asking it to work.
 *
 * THE FAILURE THIS EXISTS FOR
 * ---------------------------
 * A model is placed across the nodes, the placement succeeds, and then the
 * preload fails with "the cluster gateway is not answering". Everything about
 * that message is true and none of it is useful: the gateway is a local
 * process the app itself starts, so the person reading it cannot do anything
 * about it except restart the app and hope.
 *
 * The gateway is supervised, but supervision runs on a timer. A request that
 * arrives in the gap - or on a machine where the ML runtime only just finished
 * installing - fails for a process that could have been started in the second
 * it took to ask.
 *
 * WHY THIS CAN REACH THE SWARM AT ALL
 * -----------------------------------
 * The Next server runs INSIDE the Electron main process (electron/modules/
 * server.js does `require('next')`), so main.js can hand the swarm module to
 * routes through a global. Reached that way rather than by importing
 * electron/ from here, which would put a main-process module through the Next
 * bundler and into the browser build.
 */

const GATEWAY =
  process.env.CUDAWEBDC_GATEWAY_URL ||
  process.env.NEXT_PUBLIC_CUDAWEBDC_GATEWAY_URL ||
  'http://127.0.0.1:31331';

export const GATEWAY_URL = GATEWAY;

/** Is it answering right now? */
export async function gatewayHealthy(timeoutMs = 2500) {
  try {
    const res = await fetch(`${GATEWAY}/health`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(timeoutMs)
    });
    return res.ok;
  } catch (_) {
    return false;
  }
}

/**
 * Answering, or started and answering, or a sentence explaining why not.
 *
 * Never throws: the caller is always about to do something more interesting
 * than this, and a gateway that cannot be started is a reason to report, not
 * an exception to handle.
 */
export async function ensureGateway({ waitMs = 25000 } = {}) {
  if (await gatewayHealthy()) return { ok: true, started: false };

  const swarm = globalThis.__cudawebSwarm;
  if (!swarm?.startGateway || !globalThis.__cudawebElectronApp) {
    return {
      ok: false,
      started: false,
      reason:
        `The cluster gateway is not answering at ${GATEWAY}, and this process cannot ` +
        'start it. It runs alongside the app; restarting the app will bring it back.'
    };
  }

  let result;
  try {
    result = await swarm.startGateway(globalThis.__cudawebElectronApp);
  } catch (err) {
    return { ok: false, started: false, reason: `Could not start the gateway: ${err.message}` };
  }

  if (!result?.started) {
    return {
      ok: false,
      started: false,
      reason:
        `The cluster gateway could not be started: ${result?.reason || 'unknown reason'}. ` +
        'It needs the Python runtime, which installs in the background on a new machine.'
    };
  }

  // It launched; give it its moment to bind before reporting success, because
  // the caller's very next act is to send it work.
  const deadline = Date.now() + waitMs;
  while (Date.now() < deadline) {
    if (await gatewayHealthy()) return { ok: true, started: true };
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }

  return {
    ok: false,
    started: true,
    reason:
      'The cluster gateway was started but has not begun answering yet. It loads torch ' +
      'first, which takes longer on a cold start - try again in a moment.'
  };
}
