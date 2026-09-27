import { NextResponse } from 'next/server';

import worker from '@/lib/omniverse/worker';
import localCaller from '@/lib/utils/local-caller';
import { getUserDataDirectory } from '@/lib/utils/platform-paths';

/**
 * GET  /api/omniverse/worker            this machine's batch-worker status
 * POST /api/omniverse/worker {enabled}  the owner's consent switch
 *
 * Consent lets this machine's organization admin run Python (in Isaac Sim) on
 * this machine as part of batch jobs. Off by default; this machine only.
 */

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const { getConsent, setConsent } = worker.default || worker;
const { fromThisMachine } = localCaller.default || localCaller;

function status() {
  const live = globalThis.__cudawebOmniverseWorker;
  if (live) return { ...live.status(), running: true };
  // `next dev` has no Electron main process, so no worker is running there.
  return { enabled: getConsent(getUserDataDirectory()), running: false, note: 'The worker runs inside the desktop app.' };
}

export async function GET(request) {
  if (!fromThisMachine(request)) return NextResponse.json({ error: 'This machine only.' }, { status: 403 });
  return NextResponse.json(status());
}

export async function POST(request) {
  if (!fromThisMachine(request)) return NextResponse.json({ error: 'This machine only.' }, { status: 403 });
  const body = await request.json().catch(() => ({}));
  setConsent(getUserDataDirectory(), body.enabled === true);
  // Ask for work straight away rather than at the next poll.
  if (body.enabled === true) globalThis.__cudawebOmniverseWorker?.tickNow?.().catch?.(() => {});
  return NextResponse.json(status());
}
