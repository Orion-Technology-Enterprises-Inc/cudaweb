import os from 'os';
import { NextResponse } from 'next/server';

import apps from '@/lib/omniverse/apps';
import sessions from '@/lib/omniverse/sessions';

/**
 * GET /api/omniverse/status - what OTHER cudaweb machines see about this one.
 *
 * Readable by peers on purpose, like the coordinator's node list: it lets the
 * Omniverse tab on a laptop show "the workstation in the lab is streaming
 * Isaac Sim - connect to 100.x.y.z". It carries names, versions and the
 * stream endpoint only - no install paths, no command lines, no logs.
 */

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const { listApps, SIGNAL_PORT, STREAM_PORT } = apps.default || apps;
const { currentSession } = sessions.default || sessions;

export async function GET() {
  const session = await currentSession();
  return NextResponse.json({
    hostname: os.hostname(),
    platform: `${process.platform}-${process.arch}`,
    apps: listApps().map((a) => ({ id: a.id, kind: a.kind, name: a.name, version: a.version })),
    session: session
      ? {
          appName: session.appName,
          appVersion: session.appVersion,
          running: session.running,
          listening: session.listening,
          publicIp: session.publicIp,
          signalPort: session.signalPort,
          streamPort: session.streamPort,
          startedAt: session.startedAt
        }
      : null,
    ports: { signal: SIGNAL_PORT, stream: STREAM_PORT }
  });
}
