import { NextResponse } from 'next/server';

import { coordinatorUrl } from '@/lib/messaging/peers';
import localCaller from '@/lib/utils/local-caller';

/**
 * GET /api/omniverse/cluster - Omniverse on every machine in this
 * organization's cudawebDC cluster.
 *
 * Asks the coordinator for the node list, then each node's own
 * /api/omniverse/status on its data address (the app's port, 1717). A node
 * that does not answer is listed with the reason rather than dropped - "the
 * lab machine is off" and "the lab machine has no Omniverse" are different
 * answers. This machine only (it drives the tab).
 */

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const { fromThisMachine } = localCaller.default || localCaller;

async function fetchJson(url, timeoutMs) {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), cache: 'no-store' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export async function GET(request) {
  if (!fromThisMachine(request)) {
    return NextResponse.json({ error: 'This machine only.' }, { status: 403 });
  }
  let nodes;
  try {
    nodes = (await fetchJson(`${coordinatorUrl()}/v1/nodes`, 4000)).nodes || [];
  } catch (err) {
    return NextResponse.json({
      nodes: [],
      coordinatorError: `No cudawebDC coordinator answered (${err.message}). Join or start one in the cudawebDC tab to see other machines.`
    });
  }

  const results = await Promise.all(
    nodes.map(async (node) => {
      const base = { id: node.id, hostname: node.hostname, dataAddress: node.dataAddress, connected: node.connected, gpuName: node.gpuName, isSelf: node.isSelf };
      if (!node.dataAddress) return { ...base, error: 'no data address registered' };
      try {
        const status = await fetchJson(`http://${node.dataAddress}/api/omniverse/status`, 3500);
        return { ...base, omniverse: status };
      } catch (err) {
        const reason = err.name === 'TimeoutError' ? 'did not answer' : err.message;
        return { ...base, error: /HTTP 404/.test(reason) ? 'runs a cudaweb without Omniverse support (before 2.2)' : reason };
      }
    })
  );
  return NextResponse.json({ nodes: results });
}
