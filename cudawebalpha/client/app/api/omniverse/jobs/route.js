import { NextResponse } from 'next/server';

import jobsClient from '@/lib/omniverse/jobs-client';
import localCaller from '@/lib/utils/local-caller';

/**
 * GET  /api/omniverse/jobs   jobs on this machine's coordinator + who can run them
 * POST /api/omniverse/jobs   create {name, script, shards, args?, nodes?}
 *
 * Uses this machine's coordinator admin token, so only this machine may call
 * it. See coordinator/jobs.py for the trust model.
 */

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const { coordinatorCall, enrolledWorkers } = jobsClient.default || jobsClient;
const { fromThisMachine } = localCaller.default || localCaller;

function refuse() {
  return NextResponse.json({ error: 'Jobs are managed from this machine only.' }, { status: 403 });
}

export async function GET(request) {
  if (!fromThisMachine(request)) return refuse();
  const workers = await enrolledWorkers();
  try {
    const { jobs } = await coordinatorCall('GET', '/v1/jobs');
    return NextResponse.json({ jobs, workers });
  } catch (err) {
    return NextResponse.json({ jobs: [], workers, error: err.message }, { status: 200 });
  }
}

export async function POST(request) {
  if (!fromThisMachine(request)) return refuse();
  const body = await request.json().catch(() => ({}));
  try {
    return NextResponse.json(await coordinatorCall('POST', '/v1/jobs', body));
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: err.status || 500 });
  }
}
