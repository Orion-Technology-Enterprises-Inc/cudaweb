import { NextResponse } from 'next/server';

/**
 * Where the LinkdOut service lives.
 *
 * Its own deployment, not the alphaweb control plane: LinkdOut keeps servers,
 * rosters and feeds, and it verifies identities by asking alphaweb rather than
 * sharing its signing key. That separation is the reason it can be hosted and
 * upgraded on its own. See cudawebalpha/linkdout-backend.
 */
import { LINKDOUT_API } from '@/lib/linkdout/client';

/**
 * Proxy for the LinkdOut API.
 *
 * Everything LinkdOut needs lives on the control plane: account level is
 * derived from organization membership, and profiles and channels are shared
 * across machines, so none of it can be answered locally.
 *
 * Proxied rather than called from the browser so requests carry this app's own
 * origin, matching every other API call here and avoiding a dependency on CORS
 * being configured for the desktop app.
 */

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function tokenFrom(request) {
  const header = request.headers.get('authorization') || '';
  if (header.toLowerCase().startsWith('bearer ')) return header.slice(7).trim();
  return request.cookies?.get('auth_token')?.value || '';
}

/** Only these paths are reachable, so the proxy cannot be used as a general
 *  tunnel into the control plane with the user's token. */
const ALLOWED = [
  /^me$/,
  // Who administers cudaweb for this organization. Kept by LinkdOut because
  // it is cudaweb's own designation - the control plane owns membership,
  // seats and billing, and none of that is touched by granting it.
  /^org\/admins$/,
  /^org\/admins\/\d+$/,
  /^connections$/,
  /^profile$/,
  /^profiles\/pending$/,
  /^profiles\/\d+\/approve$/,
  /^servers$/,
  /^servers\/join$/,
  /^servers\/\d+$/,
  /^servers\/\d+\/allocation$/,
  /^servers\/\d+\/invites$/,
  // Revoking one. Adding a route to the service and a button to the page is
  // not enough: every LinkdOut call is proxied through here, and a path that
  // is not on this list comes back as
  //   Unknown LinkdOut path: servers/3/invites/4
  // which reads like a missing endpoint rather than a missing allowlist
  // entry. If you add a route to linkdout-backend, add it here too.
  /^servers\/\d+\/invites\/\d+$/,
  /^servers\/\d+\/members$/,
  /^servers\/\d+\/members\/\d+\/trust$/,
  /^servers\/\d+\/feed$/,
  /^servers\/\d+\/feed\/\d+$/,
  // Listing what you have staged is JSON. The bytes themselves go through
  // app/api/linkdout/files, which is the only route here that speaks binary.
  /^servers\/\d+\/files$/
];

/**
 * Where a LinkdOut server actually lives.
 *
 * THE PROBLEM THIS SOLVES
 * -----------------------
 * Every machine runs its own LinkdOut with its own database. An invite minted
 * on the machine hosting a server is a row in THAT machine's database, so a
 * second machine redeeming it searched its own empty table and answered
 * "invalid code" - correctly, and uselessly. LinkdOut exists to pool machines
 * across organizations, and it could not admit a second machine at all.
 *
 * So a request may name the host it belongs to, and this proxy forwards to
 * that machine's app rather than to the service on this one. The remote app
 * applies its own allowlist and its own identity check; nothing here is
 * trusted there.
 *
 * WHAT IS SENT, AND TO WHOM
 * -------------------------
 * The caller's bearer token goes to the named host, because that host has to
 * ask the control plane who is calling. That is a real disclosure, so a host
 * is only ever named by a person pasting an invite they were given - never
 * discovered, never followed from a response.
 */
function remoteBase(request) {
  const host = new URL(request.url).searchParams.get('host');
  if (!host) return null;
  // host:port only - no scheme, no path, nothing that could redirect this
  // somewhere other than a machine on the network.
  if (!/^[A-Za-z0-9.\-]{1,253}:\d{2,5}$/.test(host)) return null;
  return `http://${host}`;
}

async function forward(request, path, method) {
  const token = tokenFrom(request);
  if (!token) {
    return NextResponse.json({ error: 'Sign in to use LinkdOut' }, { status: 401 });
  }

  const subPath = (path || []).join('/');
  if (!ALLOWED.some(rule => rule.test(subPath))) {
    return NextResponse.json({ error: `Unknown LinkdOut path: ${subPath}` }, { status: 404 });
  }

  const remote = remoteBase(request);
  if (remote) return forwardToHost(request, remote, subPath, method, token);

  const search = new URL(request.url).search || '';
  const init = {
    method,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }
  };
  if (method !== 'GET' && method !== 'DELETE') {
    init.body = JSON.stringify(await request.json().catch(() => ({})));
  }

  try {
    const res = await fetch(`${LINKDOUT_API}/linkdout/${subPath}${search}`, init);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      // FastAPI reports failures as `detail`; the UI reads `error`.
      return NextResponse.json(
        { error: data.detail || `LinkdOut request failed (${res.status})` },
        { status: res.status }
      );
    }
    return NextResponse.json(data);
  } catch (err) {
    return NextResponse.json(
      {
        error:
          `Could not reach the LinkdOut service at ${LINKDOUT_API} (${err.message}). ` +
          'The app starts it and keeps retrying every 20 seconds, so this usually ' +
          'clears on its own within a minute of launch. It needs only a Python 3 ' +
          'interpreter - not the model runtime - so if it persists, check that the ' +
          'app found one. Hosting it elsewhere is what LINKDOUT_API_URL is for.'
      },
      { status: 502 }
    );
  }
}

/**
 * Ask another machine's app the same question.
 *
 * Its /api/linkdout route is the one door, so nothing here needs a second
 * endpoint on the host and the host's own allowlist still applies. The `host`
 * parameter is stripped so it cannot be chained onward.
 */
async function forwardToHost(request, base, subPath, method, token) {
  const search = new URL(request.url).searchParams;
  search.delete('host');
  const query = search.toString();

  const init = {
    method,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(20000)
  };
  if (method !== 'GET' && method !== 'DELETE') {
    init.body = JSON.stringify(await request.json().catch(() => ({})));
  }

  try {
    const res = await fetch(`${base}/api/linkdout/${subPath}${query ? `?${query}` : ''}`, init);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return NextResponse.json(
        { error: data.error || data.detail || `That machine refused the request (${res.status})` },
        { status: res.status }
      );
    }
    return NextResponse.json(data);
  } catch (err) {
    return NextResponse.json(
      {
        error:
          `Could not reach the machine hosting that server (${base}: ${err.message}). ` +
          'It has to be running cudaweb and reachable from here - on the same network, ' +
          'or both on the same overlay.'
      },
      { status: 502 }
    );
  }
}

export async function GET(request, { params }) {
  return forward(request, params.path, 'GET');
}

export async function POST(request, { params }) {
  return forward(request, params.path, 'POST');
}

export async function PUT(request, { params }) {
  return forward(request, params.path, 'PUT');
}

/** Removing a post from a feed. Whether the caller may is the service's call,
 *  not this proxy's - it holds the roster this app does not. */
export async function DELETE(request, { params }) {
  return forward(request, params.path, 'DELETE');
}
