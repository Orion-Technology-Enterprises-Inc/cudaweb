import { NextResponse } from 'next/server';

import store from '@/lib/robotics/store';
import localCaller from '@/lib/utils/local-caller';

/**
 * PATCH  /api/robotics/robots/:id {name}  rename
 * DELETE /api/robotics/robots/:id         unpair (its token stops working)
 * This machine only.
 */

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const { renameRobot, removeRobot } = store.default || store;
const { fromThisMachine } = localCaller.default || localCaller;

function refuse() {
  return NextResponse.json({ error: 'Robots are managed from this machine only.' }, { status: 403 });
}

export async function PATCH(request, { params }) {
  if (!fromThisMachine(request)) return refuse();
  const body = await request.json().catch(() => ({}));
  const robot = renameRobot(params.robotId, body.name);
  if (!robot) return NextResponse.json({ error: 'No such robot.' }, { status: 404 });
  return NextResponse.json({ robot });
}

export async function DELETE(request, { params }) {
  if (!fromThisMachine(request)) return refuse();
  if (!removeRobot(params.robotId)) return NextResponse.json({ error: 'No such robot.' }, { status: 404 });
  return NextResponse.json({ ok: true });
}
