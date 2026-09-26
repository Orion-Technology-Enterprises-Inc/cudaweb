import { NextResponse } from 'next/server';

/**
 * Approve, pause, revoke or forget one enrolled node.
 *
 * The approval gate is the whole trust model: a machine that enrolls holds a
 * PENDING record and nothing else until an admin acts here. Keeping that
 * decision on the coordinator - and the admin token in the main process -
 * means the renderer can ask for an approval but can never grant itself one.
 */

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const ACTIONS = new Set(['approve', 'revoke', 'pause', 'resume']);

function coordinatorUrl() {
  return (
    process.env.CUDAWEBDC_COORDINATOR_URL ||
    process.env.NEXT_PUBLIC_CUDAWEBDC_COORDINATOR_URL ||
    'http://127.0.0.1:31330'
  );
}

async function forward(path, method, token) {
  const res = await fetch(`${coordinatorUrl()}${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(15000)
  });
  const body = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, body };
}

export async function POST(request, { params }) {
  const token = process.env.CUDAWEBDC_ADMIN_TOKEN || '';
  if (!token) {
    return NextResponse.json(
      { error: 'No coordinator admin token in this process; not an admin machine.' },
      { status: 403 }
    );
  }

  const { nodeId } = params;
  const { action } = await request.json().catch(() => ({}));

  if (!ACTIONS.has(action)) {
    return NextResponse.json(
      { error: `action must be one of ${[...ACTIONS].join(', ')}` },
      { status: 400 }
    );
  }

  try {
    const { ok, status, body } = await forward(
      `/v1/nodes/${encodeURIComponent(nodeId)}/${action}`,
      'POST',
      token
    );
    if (!ok) {
      return NextResponse.json({ error: body.error || `HTTP ${status}` }, { status });
    }
    return NextResponse.json(body);
  } catch (err) {
    return NextResponse.json(
      { error: `coordinator unreachable: ${err.message}` },
      { status: 503 }
    );
  }
}

/** DELETE — forget the node entirely, including its token. */
export async function DELETE(request, { params }) {
  const token = process.env.CUDAWEBDC_ADMIN_TOKEN || '';
  if (!token) {
    return NextResponse.json(
      { error: 'No coordinator admin token in this process; not an admin machine.' },
      { status: 403 }
    );
  }

  try {
    const { ok, status, body } = await forward(
      `/v1/nodes/${encodeURIComponent(params.nodeId)}`,
      'DELETE',
      token
    );
    if (!ok) {
      return NextResponse.json({ error: body.error || `HTTP ${status}` }, { status });
    }
    return NextResponse.json(body);
  } catch (err) {
    return NextResponse.json(
      { error: `coordinator unreachable: ${err.message}` },
      { status: 503 }
    );
  }
}
