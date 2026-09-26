/**
 * Keeping the machine awake while it is holding a model, and letting go of the
 * card before it sleeps anyway.
 *
 * WHAT HAPPENED
 * -------------
 * A laptop holding eleven layers of a model on its GPU had its lid closed
 * mid-generation. Windows entered Modern Standby with CUDA work in flight,
 * then woke ITSELF back out of it - "Austerity Battery Drain Budget Exceeded",
 * which is the OS noticing that something is still driving the hardware hard
 * inside what is supposed to be a low-power state. Shortly after came
 * DPC_WATCHDOG_VIOLATION (0x133), and on the next run VIDEO_TDR_ERROR (0x116)
 * with STATUS_INSUFFICIENT_RESOURCES and the fourth parameter that means "the
 * display driver failed to reset". The machine bugchecked. Twice.
 *
 * TWO DEFENCES, BECAUSE ONE IS NOT ENOUGH
 * ---------------------------------------
 * 1. While this machine is holding layers, ask Windows not to sleep on idle.
 *    That covers walking away mid-generation, which is the common case.
 *
 * 2. Closing the lid is NOT covered by that, on purpose and by policy - a
 *    power request cannot overrule the person shutting the laptop. So when the
 *    suspend arrives anyway, drop the span first. Sleeping with a full card is
 *    what the driver could not recover from; sleeping with an empty one is
 *    ordinary.
 *
 * Dropping the span does take this machine out of a running cluster, and other
 * machines will see the model break. That is the correct trade against
 * bugchecking the host, and it is what would have happened regardless the
 * moment the machine stopped answering - only without the crash.
 */

const BLOCK_URL = () => `http://127.0.0.1:${process.env.CUDAWEB_BLOCK_PORT || 31333}`;

// How often to ask the worker whether it is holding anything. Cheap: the
// health endpoint answers from memory and never touches the card.
const POLL_MS = 30000;

let blockerId = null;
let timer = null;
let electron = null;

/** Is this machine currently carrying part of a model? */
async function holdingSpans() {
  try {
    const res = await fetch(`${BLOCK_URL()}/v1/blocks/health`, {
      signal: AbortSignal.timeout(4000),
      cache: "no-store",
    });
    if (!res.ok) return false;
    const payload = await res.json();
    return Array.isArray(payload.spans) && payload.spans.length > 0;
  } catch (_) {
    // No worker, or not answering: nothing is on the card that we put there.
    return false;
  }
}

function startBlocker() {
  const { powerSaveBlocker } = electron;
  if (blockerId !== null && powerSaveBlocker.isStarted(blockerId)) return;
  // 'prevent-app-suspension' keeps the SYSTEM awake but still lets the screen
  // turn off, which is what a machine quietly serving layers should do.
  blockerId = powerSaveBlocker.start("prevent-app-suspension");
  console.log("[power] holding layers - asked Windows not to sleep");
}

function stopBlocker() {
  const { powerSaveBlocker } = electron;
  if (blockerId === null) return;
  try {
    if (powerSaveBlocker.isStarted(blockerId)) powerSaveBlocker.stop(blockerId);
    console.log("[power] no layers held - sleep allowed again");
  } catch (_) {
    /* already stopped */
  }
  blockerId = null;
}

/** Let the card go, now, before the machine stops running code. */
async function releaseCard(reason) {
  try {
    const res = await fetch(`${BLOCK_URL()}/v1/blocks/unload`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
      // Short: this runs inside the suspend handler and the OS is not going to
      // wait long. A drop that does not land is no worse than today's
      // behaviour; one that does prevents a bugcheck.
      signal: AbortSignal.timeout(8000),
    });
    const payload = await res.json().catch(() => ({}));
    console.log(`[power] ${reason}: released ${payload.dropped ?? 0} span(s) before sleeping`);
  } catch (err) {
    console.warn(`[power] ${reason}: could not release the card: ${err.message}`);
  }
}

function startPowerGuard() {
  if (timer) return;
  try {
    electron = require("electron");
  } catch (err) {
    console.warn("[power] electron unavailable:", err.message);
    return;
  }

  const { powerMonitor } = electron;

  const tick = async () => {
    try {
      if (await holdingSpans()) startBlocker();
      else stopBlocker();
    } catch (err) {
      console.warn("[power] check failed:", err.message);
    }
  };

  timer = setInterval(tick, POLL_MS);
  tick();

  powerMonitor.on("suspend", () => {
    console.log("[power] the machine is going to sleep");
    // Deliberately not awaited: the handler is synchronous from the OS's point
    // of view and there is no promise it will wait for. The request is issued
    // and whatever lands, lands.
    releaseCard("suspend");
  });

  powerMonitor.on("resume", () => {
    // Nothing to rebuild here. The swarm supervisor brings the worker back if
    // it died, the heartbeat re-registers this node, and a model has to be
    // placed again - which is honest, because after a sleep this machine is
    // genuinely no longer holding what it was.
    console.log("[power] resumed - this machine holds no layers until a model is placed again");
  });

  // Closing the lid on a laptop that is charging often means "carry on", so
  // this is logged rather than acted on; the suspend handler above is what
  // actually matters, and it fires only if Windows really does suspend.
  powerMonitor.on("lock-screen", () => console.log("[power] screen locked"));
}

function stopPowerGuard() {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
  stopBlocker();
}

module.exports = { startPowerGuard, stopPowerGuard };
