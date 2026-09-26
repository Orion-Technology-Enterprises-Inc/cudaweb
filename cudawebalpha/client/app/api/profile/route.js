import { NextResponse } from 'next/server';

/**
 * The signed-in user's own account.
 *
 * A thin proxy over the control plane's /auth/me so the renderer does not need
 * to know the backend's URL shape, and so the token stays in one place.
 *
 * WHAT CAN AND CANNOT BE CHANGED
 * ------------------------------
 * The control plane exposes exactly two mutations on an account: the display
 * name (PATCH /auth/me) and the password (PATCH /auth/me/password). There is
 * no endpoint for changing an email address, so the Profile tab shows it as
 * read-only rather than offering a field that would fail on save.
 */

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function apiBase() {
  return (process.env.NEXT_PUBLIC_API_URL || '').replace(/\/+$/, '');
}

function requireAuth(request) {
  const auth = request.headers.get('authorization');
  if (!auth) {
    return { error: NextResponse.json({ error: 'not signed in' }, { status: 401 }) };
  }
  const base = apiBase();
  if (!base) {
    return {
      error: NextResponse.json(
        { error: 'NEXT_PUBLIC_API_URL is not configured' },
        { status: 500 }
      )
    };
  }
  return { auth, base };
}

/** Forward the control plane's own error text - it explains itself better than we can. */
async function passthrough(res) {
  let body = null;
  try {
    body = await res.json();
  } catch (_) {
    body = null;
  }
  if (res.ok) return NextResponse.json(body ?? { ok: true });
  return NextResponse.json(
    { error: body?.detail || body?.error || `HTTP ${res.status}` },
    { status: res.status }
  );
}

export async function GET(request) {
  const { auth, base, error } = requireAuth(request);
  if (error) return error;

  try {
    const res = await fetch(`${base}/auth/me`, {
      headers: { Authorization: auth, Accept: 'application/json' },
      signal: AbortSignal.timeout(15000),
      cache: 'no-store'
    });
    return await passthrough(res);
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 502 });
  }
}

export async function PATCH(request) {
  const { auth, base, error } = requireAuth(request);
  if (error) return error;

  const body = await request.json().catch(() => ({}));
  const name = String(body.name || '').trim();
  if (!name) {
    return NextResponse.json({ error: 'name is required' }, { status: 400 });
  }

  try {
    const res = await fetch(`${base}/auth/me`, {
      method: 'PATCH',
      headers: {
        Authorization: auth,
        'Content-Type': 'application/json',
        Accept: 'application/json'
      },
      body: JSON.stringify({ name }),
      signal: AbortSignal.timeout(15000)
    });
    return await passthrough(res);
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 502 });
  }
}
