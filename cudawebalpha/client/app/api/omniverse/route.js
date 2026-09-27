import os from 'os';
import { NextResponse } from 'next/server';

import apps from '@/lib/omniverse/apps';
import sessions from '@/lib/omniverse/sessions';
import localCaller from '@/lib/utils/local-caller';
import { candidateEndpoints } from '@/lib/network/overlay';
import { probeHardware } from '@/lib/hardware';

/**
 * GET /api/omniverse - the Omniverse tab for THIS machine: installed apps,
 * the streaming session, the addresses a viewer can use, and the GPU.
 * This machine only.
 */

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const { listApps, SIGNAL_PORT, STREAM_PORT } = apps.default || apps;
const { currentSession } = sessions.default || sessions;
const { fromThisMachine } = localCaller.default || localCaller;

export async function GET(request) {
  if (!fromThisMachine(request)) {
    return NextResponse.json({ error: 'Omniverse is managed from this machine only.' }, { status: 403 });
  }
  let gpus = [];
  try {
    gpus = (await probeHardware())?.gpus || [];
  } catch (_) {
    gpus = [];
  }
  return NextResponse.json({
    hostname: os.hostname(),
    platform: `${process.platform}-${process.arch}`,
    apps: listApps(),
    session: await currentSession(),
    addresses: candidateEndpoints(SIGNAL_PORT)
      .filter((c) => !c.virtual)
      .map((c) => ({ address: c.address, kind: c.kind, interface: c.interface })),
    ports: { signal: SIGNAL_PORT, stream: STREAM_PORT },
    gpus: gpus.map((g) => ({ name: g.name, vramTotal: g.vramTotal ?? g.vram_total ?? null }))
  });
}
