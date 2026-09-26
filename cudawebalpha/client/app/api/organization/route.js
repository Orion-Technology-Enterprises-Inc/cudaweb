import { NextResponse } from 'next/server';

/**
 * Organization view for the org admin.
 *
 * Proxies the control plane (GET /org, GET /org/members) so the renderer does
 * not need to know the backend's URL shape, and merges in the local cluster
 * view — because in cudawebDC the org admin's machine IS the parent node that
 * leads the network, so "who is in my organization" and "which nodes are in my
 * swarm" are two halves of the same screen.
 */

function apiBase() {
  return (process.env.NEXT_PUBLIC_API_URL || '').replace(/\/+$/, '');
}

async function proxy(path, auth) {
  const base = apiBase();
  if (!base || !auth) return { error: 'not signed in' };
  try {
    const res = await fetch(`${base}${path}`, {
      headers: { Authorization: auth, Accept: 'application/json' },
      signal: AbortSignal.timeout(10000),
      cache: 'no-store'
    });
    if (!res.ok) return { error: `HTTP ${res.status}` };
    return { data: await res.json() };
  } catch (err) {
    return { error: err.message };
  }
}

export async function GET(request) {
  const auth = request.headers.get('authorization');

  const [org, members] = await Promise.all([
    proxy('/org', auth),
    proxy('/org/members', auth)
  ]);

  // Local swarm view, from the same probe the cudawebDC tab uses.
  let cluster = null;
  try {
    const origin = new URL(request.url).origin;
    const res = await fetch(`${origin}/api/cudawebdc/nodes`, { cache: 'no-store' });
    cluster = await res.json();
  } catch (_) {
    cluster = null;
  }

  return NextResponse.json({
    org: org.data ?? null,
    orgError: org.error ?? null,
    members: Array.isArray(members.data) ? members.data : (members.data?.members ?? []),
    membersError: members.error ?? null,
    cluster
  });
}

/** Remove a member. Owner/admin only — the backend enforces this as well. */
export async function DELETE(request) {
  const auth = request.headers.get('authorization');
  const { searchParams } = new URL(request.url);
  const userId = searchParams.get('userId');

  if (!userId) {
    return NextResponse.json({ error: 'userId is required' }, { status: 400 });
  }

  const base = apiBase();
  if (!base || !auth) {
    return NextResponse.json({ error: 'not signed in' }, { status: 401 });
  }

  try {
    const res = await fetch(`${base}/org/members/${encodeURIComponent(userId)}`, {
      method: 'DELETE',
      headers: { Authorization: auth },
      signal: AbortSignal.timeout(10000)
    });
    if (!res.ok) {
      return NextResponse.json({ error: `HTTP ${res.status}` }, { status: res.status });
    }
    return NextResponse.json({ ok: true });
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 502 });
  }
}
