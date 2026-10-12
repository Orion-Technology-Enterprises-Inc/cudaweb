import { NextResponse } from 'next/server';

import { hostJoinStep } from '@/lib/pair/membership';
import localCaller from '@/lib/utils/local-caller';

/**
 * Admit a member of this machine's NVIDIA PAIR cluster to cudaweb's node
 * network - on the machine PAIR's cluster elects as cudaweb's host.
 *
 * Reached by other machines on the local network, so it trusts nothing in the
 * request: every step is checked against PAIR's own member list and the
 * certificate PAIR pinned for the caller. See lib/pair/membership.js.
 */

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const { callerAddress } = localCaller.default || localCaller;

export async function POST(request) {
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== 'object') {
    return NextResponse.json({ error: 'expected a JSON body' }, { status: 400 });
  }
  try {
    const { status, body: reply } = await hostJoinStep(body, callerAddress(request));
    return NextResponse.json(reply, { status });
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
