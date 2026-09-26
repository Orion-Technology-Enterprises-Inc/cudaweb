import { NextResponse } from 'next/server';

import store from '@/lib/robotics/store';
import localCaller from '@/lib/utils/local-caller';

/**
 * POST /api/robotics/pair {name?} - a one-time code a robot redeems to pair.
 * Valid 15 minutes, single use. This machine only.
 */

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const { createPairCode } = store.default || store;
const { fromThisMachine } = localCaller.default || localCaller;

export async function POST(request) {
  if (!fromThisMachine(request)) {
    return NextResponse.json({ error: 'Pairing codes are created on this machine only.' }, { status: 403 });
  }
  const body = await request.json().catch(() => ({}));
  return NextResponse.json(createPairCode({ name: body.name }));
}
