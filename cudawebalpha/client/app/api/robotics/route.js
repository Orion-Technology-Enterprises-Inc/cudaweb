import { NextResponse } from 'next/server';

import store from '@/lib/robotics/store';
import localCaller from '@/lib/utils/local-caller';
import { candidateEndpoints } from '@/lib/network/overlay';

/**
 * GET /api/robotics - everything the Robotics tab shows.
 *
 * Robots, live pairing codes, and the addresses a robot can reach this
 * machine on (overlay first - a Tailscale address works from anywhere in the
 * tailnet, a LAN address only on this network). This machine only.
 */

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const { listRobots, activePairCodes, AGENT_VERSION, HEARTBEAT_INTERVAL_S } = store.default || store;
const { fromThisMachine } = localCaller.default || localCaller;

export async function GET(request) {
  if (!fromThisMachine(request)) {
    return NextResponse.json({ error: 'Robotics is managed from this machine only.' }, { status: 403 });
  }
  const port = Number(process.env.CUDAWEB_PEER_PORT) || 1717;
  return NextResponse.json({
    robots: listRobots(),
    pairCodes: activePairCodes(),
    hostEndpoints: candidateEndpoints(port).map((c) => ({
      endpoint: c.endpoint,
      kind: c.kind,
      interface: c.interface,
      virtual: c.virtual
    })),
    agentVersion: AGENT_VERSION,
    heartbeatS: HEARTBEAT_INTERVAL_S
  });
}
