import { NextResponse } from 'next/server';

/**
 * Change the signed-in user's password.
 *
 * Proxied rather than called directly from the renderer so the control plane's
 * URL lives in one place, and so a failure comes back with the backend's own
 * wording - "current password is incorrect" is worth passing through verbatim.
 *
 * Neither password is logged, here or anywhere downstream.
 */

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function PATCH(request) {
  const auth = request.headers.get('authorization');
  if (!auth) {
    return NextResponse.json({ error: 'not signed in' }, { status: 401 });
  }

  const base = (process.env.NEXT_PUBLIC_API_URL || '').replace(/\/+$/, '');
  if (!base) {
    return NextResponse.json(
      { error: 'NEXT_PUBLIC_API_URL is not configured' },
      { status: 500 }
    );
  }

  const body = await request.json().catch(() => ({}));
  const currentPassword = body.currentPassword || body.current_password || '';
  const newPassword = body.newPassword || body.new_password || '';

  if (!currentPassword || !newPassword) {
    return NextResponse.json(
      { error: 'currentPassword and newPassword are both required' },
      { status: 400 }
    );
  }

  try {
    const res = await fetch(`${base}/auth/me/password`, {
      method: 'PATCH',
      headers: {
        Authorization: auth,
        'Content-Type': 'application/json',
        Accept: 'application/json'
      },
      // The control plane names these current_password / new_password.
      body: JSON.stringify({
        current_password: currentPassword,
        new_password: newPassword
      }),
      signal: AbortSignal.timeout(20000)
    });

    let payload = null;
    try {
      payload = await res.json();
    } catch (_) {
      payload = null;
    }

    if (!res.ok) {
      return NextResponse.json(
        { error: payload?.detail || payload?.error || `HTTP ${res.status}` },
        { status: res.status }
      );
    }
    return NextResponse.json({ ok: true, ...(payload || {}) });
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 502 });
  }
}
