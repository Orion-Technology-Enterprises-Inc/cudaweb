import { NextResponse } from 'next/server';

/**
 * Enrollment codes and node approval, proxied to the local coordinator.
 *
 * This is what lets a second machine join the swarm, including one belonging
 * to a different organization. The control plane has no cross-organization
 * membership - every invite endpoint there is scoped to a single org_id - but
 * the coordinator was built without that constraint on purpose: a code is a
 * bearer credential for one machine, and the approval gate is what decides
 * whether that machine is trusted, not which company its owner belongs to.
 *
 * The admin token never reaches the renderer. Electron's main process holds it
 * and puts it in this server's environment, so the browser side asks this
 * route and this route is the only thing that can mint a code or approve a
 * node.
 */

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function coordinatorUrl() {
  return (
    process.env.CUDAWEBDC_COORDINATOR_URL ||
    process.env.NEXT_PUBLIC_CUDAWEBDC_COORDINATOR_URL ||
    'http://127.0.0.1:31330'
  );
}

function adminToken() {
  return process.env.CUDAWEBDC_ADMIN_TOKEN || '';
}

function unreachable(err) {
  return NextResponse.json(
    {
      error:
        `The cudawebDC coordinator is not reachable at ${coordinatorUrl()}. ` +
        'It starts automatically for organization admins; if this persists, ' +
        `check the app log. (${err.message})`,
      coordinatorUrl: coordinatorUrl()
    },
    { status: 503 }
  );
}

function needsToken() {
  return NextResponse.json(
    {
      error:
        'No coordinator admin token is available in this process. The ' +
        'coordinator only runs on an organization admin machine.'
    },
    { status: 403 }
  );
}

/** GET — outstanding codes, so the admin can see what is still redeemable. */
export async function GET() {
  const token = adminToken();
  if (!token) return needsToken();

  try {
    const res = await fetch(`${coordinatorUrl()}/v1/enroll/code`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(10000),
      cache: 'no-store'
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      return NextResponse.json({ error: body.error || `HTTP ${res.status}` }, { status: res.status });
    }
    return NextResponse.json(body);
  } catch (err) {
    return unreachable(err);
  }
}

/** POST — mint a single-use code to hand to the machine that should join. */
export async function POST(request) {
  const token = adminToken();
  if (!token) return needsToken();

  const body = await request.json().catch(() => ({}));

  try {
    const res = await fetch(`${coordinatorUrl()}/v1/enroll/code`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        note: String(body.note || ''),
        ttlSeconds: Number(body.ttlSeconds) || 900,
        // 'node' (default) joins PENDING for hand approval; 'member' joins
        // approved, for someone already invited into the organization.
        kind: body.kind === 'member' ? 'member' : 'node'
      }),
      signal: AbortSignal.timeout(10000)
    });
    const payload = await res.json().catch(() => ({}));
    if (!res.ok) {
      return NextResponse.json(
        { error: payload.error || `HTTP ${res.status}` },
        { status: res.status }
      );
    }
    // Returned in clear exactly once - the coordinator stores only its hash.
    return NextResponse.json(payload);
  } catch (err) {
    return unreachable(err);
  }
}
