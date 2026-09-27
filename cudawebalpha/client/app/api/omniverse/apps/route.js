import { NextResponse } from 'next/server';

import apps from '@/lib/omniverse/apps';
import localCaller from '@/lib/utils/local-caller';

/**
 * POST   /api/omniverse/apps {name, launcher, args?, appendStreamArgs?}
 *        add a Kit app (e.g. a kit-app-template streaming build)
 * DELETE /api/omniverse/apps?id=...   forget it (the files stay)
 *
 * This machine only: it names a program cudaweb may later start.
 */

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const { addCustomApp, removeCustomApp } = apps.default || apps;
const { fromThisMachine } = localCaller.default || localCaller;

function refuse() {
  return NextResponse.json({ error: 'Omniverse apps are managed from this machine only.' }, { status: 403 });
}

export async function POST(request) {
  if (!fromThisMachine(request)) return refuse();
  const body = await request.json().catch(() => ({}));
  const result = addCustomApp(body);
  if (result.error) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json(result);
}

export async function DELETE(request) {
  if (!fromThisMachine(request)) return refuse();
  const id = new URL(request.url).searchParams.get('id');
  if (!removeCustomApp(id)) return NextResponse.json({ error: 'No such added app.' }, { status: 404 });
  return NextResponse.json({ ok: true });
}
