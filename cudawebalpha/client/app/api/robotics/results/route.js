import { NextResponse } from 'next/server';

import store from '@/lib/robotics/store';
import localCaller from '@/lib/utils/local-caller';

/** POST /api/robotics/results {commandId, ok, result} - called BY a robot. */

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const { robotForToken, recordResult } = store.default || store;
const { bearerToken } = localCaller.default || localCaller;

export async function POST(request) {
  const robot = robotForToken(bearerToken(request));
  if (!robot) return NextResponse.json({ error: 'Unknown robot token.' }, { status: 401 });
  const body = await request.json().catch(() => ({}));
  const outcome = recordResult(robot, body);
  if (outcome.error) return NextResponse.json({ error: outcome.error }, { status: outcome.status });
  return NextResponse.json({ ok: true });
}
