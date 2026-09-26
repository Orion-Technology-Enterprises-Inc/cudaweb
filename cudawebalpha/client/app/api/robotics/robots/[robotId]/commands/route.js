import { NextResponse } from 'next/server';

import store from '@/lib/robotics/store';
import localCaller from '@/lib/utils/local-caller';

/**
 * POST /api/robotics/robots/:id/commands {type, payload}
 *
 *   ping     the agent answers at once - a round-trip check
 *   prompt   {model, prompt} - the robot runs it through this machine's models
 *            and reports the answer: proves the whole inference path
 *   message / custom  handed to software on the robot (agent's local
 *            /commands endpoint, or the ROS 2 bridge), which reports back
 *
 * Delivered on the robot's next heartbeat (a few seconds). This machine only.
 */

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const { queueCommand } = store.default || store;
const { fromThisMachine } = localCaller.default || localCaller;

export async function POST(request, { params }) {
  if (!fromThisMachine(request)) {
    return NextResponse.json({ error: 'Commands are sent from this machine only.' }, { status: 403 });
  }
  const body = await request.json().catch(() => ({}));
  const result = queueCommand(params.robotId, { type: body.type, payload: body.payload });
  if (result.error) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json(result);
}
