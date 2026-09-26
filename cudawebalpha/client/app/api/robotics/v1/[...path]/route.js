import { NextResponse } from 'next/server';

import store from '@/lib/robotics/store';
import localCaller from '@/lib/utils/local-caller';

/**
 * OpenAI-compatible inference FOR ROBOTS.
 *
 *   GET  /api/robotics/v1/models
 *   POST /api/robotics/v1/chat/completions   (streaming passes through)
 *
 * Same models as /api/cudawebdc/v1 - one machine or a whole cluster - but
 * reached from the robot's network and therefore authenticated with the
 * robot's token. Robot software does not call this directly: the agent on the
 * robot serves http://127.0.0.1:8765/v1 and adds the token.
 */

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const { robotForToken } = store.default || store;
const { bearerToken } = localCaller.default || localCaller;

const ALLOWED = new Set(['models', 'chat/completions']);

async function forward(request, params) {
  if (!robotForToken(bearerToken(request))) {
    return NextResponse.json(
      { error: { message: 'Unknown robot token. Pair the robot again.', type: 'invalid_request_error' } },
      { status: 401 }
    );
  }
  const sub = (params.path || []).join('/');
  if (!ALLOWED.has(sub)) {
    return NextResponse.json(
      { error: { message: `Not available to robots: ${sub}`, type: 'invalid_request_error' } },
      { status: 404 }
    );
  }
  const port = Number(process.env.CUDAWEB_PEER_PORT) || 1717;
  const target = `http://127.0.0.1:${port}/api/cudawebdc/v1/${sub}`;
  try {
    const upstream = await fetch(target, {
      method: request.method,
      headers: { 'Content-Type': 'application/json' },
      body: request.method === 'POST' ? await request.text() : undefined,
      signal: AbortSignal.timeout(900000),
      cache: 'no-store'
    });
    return new NextResponse(upstream.body, {
      status: upstream.status,
      headers: {
        'Content-Type': upstream.headers.get('content-type') || 'application/json',
        'Cache-Control': 'no-cache'
      }
    });
  } catch (err) {
    return NextResponse.json(
      { error: { message: `cudaweb could not answer: ${err.message}`, type: 'server_error' } },
      { status: 503 }
    );
  }
}

export async function GET(request, { params }) {
  return forward(request, params);
}

export async function POST(request, { params }) {
  return forward(request, params);
}
