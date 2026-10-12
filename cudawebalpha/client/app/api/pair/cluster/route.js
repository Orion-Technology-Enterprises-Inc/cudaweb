import { NextResponse } from 'next/server';

import clusterLib from '@/lib/pair/cluster';
import { clusterPlan, reconcile } from '@/lib/pair/membership';
import localCaller from '@/lib/utils/local-caller';

/**
 * NVIDIA PAIR's cluster and cudaweb's place in it.
 *
 *   GET                         every PAIR member, what it runs, which one hosts
 *                               cudaweb, and whether it is in this machine's
 *                               cudaweb node network
 *   POST {action:'reconcile'}   on the host: revoke the cudaweb node of any
 *                               machine PAIR has removed. Called by the main
 *                               process every 30 seconds (electron/modules/pair-sync.js).
 */

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const { readLinks } = clusterLib.default || clusterLib;
const { fromThisMachine } = localCaller.default || localCaller;

/** cudaweb nodes in this machine's network, to mark which PAIR members are in it. */
async function cudawebNodes() {
  const { coordinatorUrl } = await import('@/lib/messaging/peers');
  try {
    const res = await fetch(`${coordinatorUrl()}/v1/nodes`, { cache: 'no-store', signal: AbortSignal.timeout(3000) });
    if (!res.ok) return [];
    return (await res.json()).nodes || [];
  } catch (_) {
    return [];
  }
}

function hostOf(node) {
  return String(node?.dataAddress || '').split(':')[0];
}

export async function GET() {
  const [plan, nodes] = await Promise.all([clusterPlan(), cudawebNodes()]);
  if (!plan.cluster) {
    return NextResponse.json({ cluster: null, members: [], message: 'This machine is not in an NVIDIA PAIR cluster.' });
  }
  const links = readLinks();
  const short = (s) => String(s || '').toLowerCase().split('.')[0];

  const members = plan.members.map((m) => {
    const linked = links[m.uuid]?.nodeId || null;
    const node =
      nodes.find((n) => linked && n.id === linked) ||
      nodes.find((n) => (m.isSelf ? n.isSelf : m.ip && hostOf(n) === m.ip)) ||
      nodes.find((n) => short(n.hostname) === short(m.name)) ||
      null;
    return {
      uuid: m.uuid,
      name: m.name,
      ip: m.ip,
      isSelf: m.isSelf,
      founder: m.founder,
      isHost: m.uuid === plan.host?.uuid,
      runs: m.cudaweb?.app === 'cudaweb' ? (m.cudaweb.pairJoin ? 'cudaweb' : 'cudaweb-older') : 'pair-only',
      cudawebNode: node ? { id: node.id, state: node.state, connected: Boolean(node.connected) } : null,
      linkedByPair: Boolean(linked)
    };
  });

  return NextResponse.json({
    cluster: { id: plan.cluster.clusterId, name: plan.cluster.name },
    host: plan.host ? { name: plan.host.name, isSelf: plan.host.isSelf } : null,
    selfIsHost: plan.selfIsHost,
    members
  });
}

export async function POST(request) {
  if (!fromThisMachine(request)) {
    return NextResponse.json({ error: 'Only this machine can reconcile its node network.' }, { status: 403 });
  }
  const { action } = await request.json().catch(() => ({}));
  if (action !== 'reconcile') return NextResponse.json({ error: 'action must be reconcile' }, { status: 400 });
  return NextResponse.json(await reconcile());
}
