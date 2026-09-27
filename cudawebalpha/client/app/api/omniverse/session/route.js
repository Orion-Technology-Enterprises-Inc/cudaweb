import { NextResponse } from 'next/server';

import sessions from '@/lib/omniverse/sessions';
import localCaller from '@/lib/utils/local-caller';

/**
 * POST   /api/omniverse/session {appId, publicIp, acceptEula?}  start streaming
 * DELETE /api/omniverse/session                                stop
 *
 * This machine only. Starting an app on ANOTHER machine is deliberately not
 * offered yet: it is remote process launch, and needs an authorization model
 * (org admin, per-node consent) before it exists.
 */

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const { startSession, stopSession, currentSession } = sessions.default || sessions;
const { fromThisMachine } = localCaller.default || localCaller;

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

function refuse() {
  return NextResponse.json({ error: 'Streams are started from this machine only.' }, { status: 403 });
}

export async function POST(request) {
  if (!fromThisMachine(request)) return refuse();
  const body = await request.json().catch(() => ({}));
  const publicIp = body.publicIp ? String(body.publicIp).trim() : null;
  if (publicIp && !(IPV4.test(publicIp) && publicIp.split('.').every((n) => Number(n) <= 255))) {
    return NextResponse.json({ error: 'publicIp must be an IPv4 address of this machine.' }, { status: 400 });
  }
  const result = await startSession({
    appId: body.appId,
    publicIp,
    acceptEula: body.acceptEula === true
  });
  if (result.error) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json(result);
}

export async function DELETE(request) {
  if (!fromThisMachine(request)) return refuse();
  const stopped = stopSession();
  return NextResponse.json({ ok: stopped, session: await currentSession() });
}
