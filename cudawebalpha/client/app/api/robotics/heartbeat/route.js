import { NextResponse } from 'next/server';

import store from '@/lib/robotics/store';
import localCaller from '@/lib/utils/local-caller';

/**
 * POST /api/robotics/heartbeat {info?, telemetry?} - called BY a robot, with
 * its token. Records telemetry and returns any queued commands; the robot has
 * no open port, so this is how commands reach it.
 */

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const { robotForToken, heartbeat } = store.default || store;
const { bearerToken, callerAddress } = localCaller.default || localCaller;

export async function POST(request) {
  const robot = robotForToken(bearerToken(request));
  if (!robot) {
    return NextResponse.json({ error: 'Unknown robot token. Pair the robot again.' }, { status: 401 });
  }
  const body = await request.json().catch(() => ({}));
  const reply = heartbeat(robot, {
    info: body.info,
    telemetry: body.telemetry,
    address: callerAddress(request)
  });
  if (!reply) return NextResponse.json({ error: 'Robot was removed.' }, { status: 410 });
  return NextResponse.json(reply);
}
