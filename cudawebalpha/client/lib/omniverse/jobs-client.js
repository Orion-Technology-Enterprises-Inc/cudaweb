/**
 * Talking to THIS machine's coordinator about batch jobs, with its admin token.
 *
 * Every cudaweb machine runs a coordinator and holds the admin token for it
 * (electron/modules/coordinator.js), but only the organization admin's
 * coordinator has other machines enrolled. So a job created here runs on the
 * machines enrolled HERE - the routes report how many that is, so a member
 * who opens the panel is told plainly that their own coordinator has no one.
 */

const COORDINATOR =
  process.env.CUDAWEBDC_LOCAL_COORDINATOR_URL ||
  process.env.NEXT_PUBLIC_CUDAWEBDC_COORDINATOR_URL ||
  'http://127.0.0.1:31330';

async function coordinatorCall(method, path, body) {
  const token = process.env.CUDAWEBDC_ADMIN_TOKEN || '';
  if (!token) {
    const err = new Error('This machine has no coordinator admin token yet - open the cudawebDC tab once so the coordinator starts.');
    err.status = 409;
    throw err;
  }
  let res;
  try {
    res = await fetch(`${COORDINATOR.replace(/\/+$/, '')}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(10000),
      cache: 'no-store'
    });
  } catch (err) {
    const e = new Error(`This machine's coordinator is not answering (${err.message}). It starts with the app once the Python runtime is ready.`);
    e.status = 503;
    throw e;
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const e = new Error(data.error || `HTTP ${res.status}`);
    e.status = res.status;
    throw e;
  }
  return data;
}

/** Approved machines enrolled in this coordinator - who can take shards. */
async function enrolledWorkers() {
  try {
    const res = await fetch(`${COORDINATOR.replace(/\/+$/, '')}/v1/nodes`, { signal: AbortSignal.timeout(5000), cache: 'no-store' });
    const nodes = (await res.json()).nodes || [];
    // Every APPROVED machine, online or not: one that is off right now still
    // takes its shards when it comes back, and hiding it would say the
    // cluster is empty when it is only asleep.
    return nodes
      .filter((n) => !n.isSelf && !['pending', 'paused', 'revoked'].includes(String(n.state).toLowerCase()))
      .map((n) => ({ id: n.id, hostname: n.hostname, gpuName: n.gpuName, connected: Boolean(n.connected), state: n.state }));
  } catch (_) {
    return [];
  }
}

module.exports = { coordinatorCall, enrolledWorkers };
