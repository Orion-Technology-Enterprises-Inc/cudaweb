/**
 * Check a running cudawebDC cluster, end to end, from one machine.
 *
 *   node scripts/verify-cluster.mjs
 *   node scripts/verify-cluster.mjs --remote 100.93.71.35
 *
 * Every check is a question that has cost a debugging session at least once:
 * is the model actually split, can each machine reach the others' block
 * server, does every machine agree on what is loaded, and does the memory come
 * back when it is unloaded. Read-only unless --unload is passed.
 *
 * Written as a script rather than a test because the thing under test is two
 * physical machines with a model resident on them; there is nothing to mock
 * and nothing to spin up.
 */

const args = process.argv.slice(2);
const remoteHost = args.includes('--remote') ? args[args.indexOf('--remote') + 1] : null;
const doUnload = args.includes('--unload');

const LOCAL = 'http://127.0.0.1:1717';
const COORDINATOR = 'http://127.0.0.1:31330';
const GATEWAY = 'http://127.0.0.1:31331';
const WORKER = 'http://127.0.0.1:31333';

let failures = 0;

function pass(label, detail = '') {
  console.log(`  PASS  ${label}${detail ? ` — ${detail}` : ''}`);
}
function fail(label, detail = '') {
  failures += 1;
  console.log(`  FAIL  ${label}${detail ? ` — ${detail}` : ''}`);
}
function info(label, detail = '') {
  console.log(`  ..    ${label}${detail ? ` — ${detail}` : ''}`);
}

async function get(url, ms = 8000) {
  const res = await fetch(url, { signal: AbortSignal.timeout(ms), cache: 'no-store' });
  const text = await res.text();
  try {
    return { ok: res.ok, status: res.status, body: JSON.parse(text) };
  } catch {
    return { ok: res.ok, status: res.status, body: text };
  }
}

async function post(url, payload, ms = 600000) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload ?? {}),
    signal: AbortSignal.timeout(ms)
  });
  const text = await res.text();
  try {
    return { ok: res.ok, status: res.status, body: JSON.parse(text) };
  } catch {
    return { ok: res.ok, status: res.status, body: text };
  }
}

const gb = (bytes) => `${((Number(bytes) || 0) / 1024 ** 3).toFixed(1)}GB`;

async function main() {
  console.log('\n== the four processes on this machine ==');
  for (const [label, url] of [
    ['app', `${LOCAL}/api/cudawebdc/nodes`],
    ['coordinator', `${COORDINATOR}/v1/health`],
    ['gateway', `${GATEWAY}/v1/health`],
    ['block server', `${WORKER}/v1/blocks/health`]
  ]) {
    try {
      const res = await get(url);
      res.ok ? pass(label) : fail(label, `HTTP ${res.status}`);
    } catch (err) {
      fail(label, err.message);
    }
  }

  console.log('\n== membership and memory ==');
  const nodes = await get(`${LOCAL}/api/cudawebdc/nodes`);
  const list = nodes.body?.nodes || [];
  const connected = list.filter((n) => n.connected);
  connected.length > 1
    ? pass(`${connected.length} machines connected`)
    : info(`${connected.length} machine connected`, 'a one-node cluster cannot prove sharding');

  let vramTotal = 0;
  let vramFree = 0;
  let ramTotal = 0;
  for (const node of connected) {
    vramTotal += node.vramTotal || 0;
    vramFree += node.vramFree || 0;
    ramTotal += Number(node.ramTotal) || 0;
    const address = node.dataAddress || (node.isSelf ? 'local' : '(none)');
    info(
      `${node.hostname}`,
      `${node.gpuName}, VRAM ${gb(node.vramFree)} free of ${gb(node.vramTotal)}, ` +
        `RAM ${gb(node.ramTotal)}, ${address}`
    );
    if (!node.isSelf && !node.dataAddress) {
      fail(`${node.hostname} has no data address`, 'it cannot be sent activations');
    }
  }
  info('cluster totals', `VRAM ${gb(vramFree)} free of ${gb(vramTotal)}, RAM ${gb(ramTotal)}`);

  console.log('\n== can this machine reach the others ==');
  for (const node of connected.filter((n) => !n.isSelf && n.dataAddress)) {
    try {
      const res = await get(`http://${node.dataAddress}/api/cudawebdc/v1/blocks/health`, 10000);
      if (res.ok) {
        const spans = res.body?.spans || [];
        pass(
          `${node.hostname} block server`,
          spans.length
            ? spans.map((s) => `${s.start}-${s.end} ${JSON.stringify(s.split || {})}`).join(', ')
            : 'reachable, holding nothing'
        );
      } else {
        fail(`${node.hostname} block server`, `HTTP ${res.status}`);
      }
    } catch (err) {
      fail(
        `${node.hostname} block server`,
        `${err.message} — port 1717 inbound is almost always Windows Firewall`
      );
    }
  }

  console.log('\n== what is loaded, and does everyone agree ==');
  const loaded = await get(`${LOCAL}/api/cudawebdc/load`);
  const placed = loaded.body?.loaded;
  if (!placed?.modelId) {
    info('nothing loaded', 'load a model across the cluster, then run this again');
  } else {
    pass('this machine reports', `${placed.modelId} (${placed.placement})`);

    const models = await get(`${LOCAL}/api/cudawebdc/v1/models`);
    const ids = (models.body?.data || []).map((m) => m.id);
    ids.includes(placed.modelId)
      ? pass('model list offers it', ids.join(', '))
      : fail('model list does not offer it', `saw: ${ids.join(', ') || '(empty)'}`);

    const health = await get(`${GATEWAY}/v1/health`);
    if (health.body?.ok) {
      const hops = health.body.hops || [];
      hops.length > 1
        ? pass(`gateway walks ${hops.length} machines`, hops.map((h) => `${h.node}[${h.start}:${h.end}]`).join(' -> '))
        : info(`gateway walks ${hops.length} machine`, 'the model is not split');
    } else if (placed.placement === 'distributed') {
      fail('gateway has no chain', health.body?.reason || 'unknown');
    }

    if (remoteHost) {
      const remote = await get(`http://${remoteHost}:1717/api/cudawebdc/load`, 10000).catch(
        (err) => ({ ok: false, status: 0, body: err.message })
      );
      const theirs = remote.body?.loaded?.modelId;
      theirs === placed.modelId
        ? pass('the other machine agrees', theirs)
        : fail('the other machine disagrees', `it reports ${theirs || 'nothing loaded'}`);
    }
  }

  if (doUnload && placed?.modelId) {
    console.log('\n== unload frees every machine ==');
    const before = connected.map((n) => [n.hostname, n.vramFree || 0]);
    const res = await fetch(`${LOCAL}/api/cudawebdc/load`, { method: 'DELETE' });
    const body = await res.json().catch(() => ({}));
    info('released', JSON.stringify(body.released || []));

    // Freeing is not instant: the allocator returns it, then the driver does.
    await new Promise((r) => setTimeout(r, 8000));
    const after = await get(`${LOCAL}/api/cudawebdc/nodes`);
    for (const [hostname, was] of before) {
      const now = (after.body?.nodes || []).find((n) => n.hostname === hostname);
      const gained = (now?.vramFree || 0) - was;
      gained > 0
        ? pass(`${hostname} freed VRAM`, `+${gb(gained)}`)
        : fail(`${hostname} freed nothing`, `still ${gb(now?.vramFree)} free`);
    }
  }

  console.log(`\n${failures ? `${failures} check(s) failed` : 'all checks passed'}\n`);
  process.exit(failures ? 1 : 0);
}

main().catch((err) => {
  console.error('verification could not run:', err.message);
  process.exit(2);
});
