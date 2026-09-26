import { NextResponse } from 'next/server';

import store from '@/lib/robotics/store';
import localCaller from '@/lib/utils/local-caller';

/**
 * POST /api/robotics/enroll {code, name?, info?} - called BY a robot.
 *
 * Unauthenticated by necessity: the one-time code is the credential. Returns
 * the robot's id and its token, which is shown exactly once and stored here
 * only as a hash.
 */

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const { enrollRobot, HEARTBEAT_INTERVAL_S } = store.default || store;
const { callerAddress } = localCaller.default || localCaller;

export async function POST(request) {
  const body = await request.json().catch(() => ({}));
  const result = enrollRobot({
    code: body.code,
    name: body.name,
    info: body.info,
    address: callerAddress(request)
  });
  if (result.error) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json({
    robotId: result.robot.id,
    name: result.robot.name,
    token: result.token,
    heartbeatS: HEARTBEAT_INTERVAL_S
  });
}
