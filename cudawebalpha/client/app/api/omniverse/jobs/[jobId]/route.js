import { NextResponse } from 'next/server';

import jobsClient from '@/lib/omniverse/jobs-client';
import localCaller from '@/lib/utils/local-caller';

/**
 * GET  /api/omniverse/jobs/:id                 one job, with its script
 * POST /api/omniverse/jobs/:id {action:'cancel'}
 * This machine only.
 */

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const { coordinatorCall } = jobsClient.default || jobsClient;
const { fromThisMachine } = localCaller.default || localCaller;

const safeId = (id) => /^job_[0-9a-f]{6,20}$/.test(String(id || ''));

export async function GET(request, { params }) {
  if (!fromThisMachine(request)) return NextResponse.json({ error: 'This machine only.' }, { status: 403 });
  if (!safeId(params.jobId)) return NextResponse.json({ error: 'bad job id' }, { status: 400 });
  try {
    return NextResponse.json(await coordinatorCall('GET', `/v1/jobs/${params.jobId}`));
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: err.status || 500 });
  }
}

export async function POST(request, { params }) {
  if (!fromThisMachine(request)) return NextResponse.json({ error: 'This machine only.' }, { status: 403 });
  if (!safeId(params.jobId)) return NextResponse.json({ error: 'bad job id' }, { status: 400 });
  const body = await request.json().catch(() => ({}));
  if (body.action !== 'cancel') return NextResponse.json({ error: 'action must be cancel' }, { status: 400 });
  try {
    return NextResponse.json(await coordinatorCall('POST', `/v1/jobs/${params.jobId}/cancel`, {}));
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: err.status || 500 });
  }
}
