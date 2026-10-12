/**
 * Keep cudaweb's node network in step with NVIDIA PAIR's cluster.
 *
 * Every 30 seconds, from the main process (which is idle), ask this machine's
 * own app to reconcile: on the machine PAIR's cluster elects as cudaweb's host,
 * any cudaweb node whose PAIR member PAIR has removed is revoked. Joining runs
 * in the renderer's discovery loop (components/layouts/AppLayout.js); leaving
 * PAIR has to be noticed even when nobody has the window open.
 *
 * Goes through the app's own route (app/api/pair/cluster) over loopback, so the
 * logic lives in one place and the route's loopback check still applies.
 */

const http = require("http");

const INTERVAL_MS = 30000;
let timer = null;

function reconcileOnce(port) {
  return new Promise((resolve) => {
    const body = JSON.stringify({ action: "reconcile" });
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        path: "/api/pair/cluster",
        method: "POST",
        headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) },
        timeout: 20000,
      },
      (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => (text += chunk));
        res.on("end", () => {
          try {
            const result = JSON.parse(text);
            for (const node of result.revoked || []) {
              console.log(`[pair-sync] ${node.name} left NVIDIA PAIR; revoked cudaweb node ${node.nodeId}`);
            }
          } catch (_) {
            /* app still starting */
          }
          resolve();
        });
      },
    );
    req.on("timeout", () => req.destroy());
    req.on("error", () => resolve());
    req.end(body);
  });
}

function startPairSync(port = 1717) {
  if (timer) return;
  const tick = async () => {
    await reconcileOnce(port);
    if (timer !== null) timer = setTimeout(tick, INTERVAL_MS);
  };
  timer = setTimeout(tick, INTERVAL_MS);
}

function stopPairSync() {
  if (timer) clearTimeout(timer);
  timer = null;
}

module.exports = { startPairSync, stopPairSync };
