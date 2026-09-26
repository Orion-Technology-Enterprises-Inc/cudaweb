/**
 * One shared answer to "is the Python runtime ready yet".
 *
 * WHY THIS EXISTS
 * ---------------
 * isVenvReady() is not a cheap question. It spawns the runtime's Python and
 * imports torch and transformers, which takes ten to thirty seconds and a
 * couple of hundred megabytes - it is a real check, and that is the point of
 * it.
 *
 * Three things now wait for the runtime: the coordinator, the block server and
 * the gateway. Each supervised its own start and each asked the question on
 * its own timer, so a machine that was still bootstrapping had three torch
 * imports racing every twenty seconds, on top of the pip install the bootstrap
 * was already running. The machine looked stuck on Python packages because it
 * effectively was: most of its work was answering the same question three
 * times over and over.
 *
 * So the question is asked once at a time, at most once every half minute, and
 * never again after the answer is yes. Callers that arrive while a check is in
 * flight get that check's result rather than starting another.
 */

// Once true, always true: a runtime does not become un-ready, and re-proving
// it costs another torch import.
let ready = false;
let inFlight = null;
let lastCheckedAt = 0;

const MIN_INTERVAL_MS = 30000;

/**
 * @returns {Promise<boolean>} whether the runtime can be used right now.
 *
 * Returns false immediately - without spawning anything - when a check ran too
 * recently. A supervisor ticking every twenty seconds therefore costs nothing
 * on the ticks in between.
 */
async function runtimeReady() {
  if (ready) return true;
  if (inFlight) return inFlight;
  if (Date.now() - lastCheckedAt < MIN_INTERVAL_MS) return false;

  inFlight = (async () => {
    try {
      const { isVenvReady } = require("./runtime-manager");
      const result = await isVenvReady();
      ready = Boolean(result?.ready);
      return ready;
    } catch (err) {
      console.warn("[runtime-gate] readiness check failed:", err.message);
      return false;
    } finally {
      lastCheckedAt = Date.now();
      inFlight = null;
    }
  })();

  return inFlight;
}

/** Let the bootstrap declare success without paying for another import. */
function markRuntimeReady() {
  ready = true;
}

module.exports = { runtimeReady, markRuntimeReady };
