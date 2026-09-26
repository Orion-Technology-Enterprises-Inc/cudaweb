/**
 * Talking to the LinkdOut service from a server route.
 *
 * One place that knows where the service is and how a caller's identity is
 * passed to it, so the proxy and the OpenAI-compatible endpoint cannot drift
 * apart on either.
 *
 * LinkdOut runs on this machine, started by the app alongside the coordinator
 * and the gateway (electron/modules/swarm.js). It binds loopback: it holds an
 * organization's roster and its invite codes, and nothing about that wants to
 * be reachable from the network unless someone deliberately hosts it
 * elsewhere, which LINKDOUT_API_URL allows.
 */

export const LINKDOUT_API = (
  process.env.LINKDOUT_API_URL ||
  process.env.NEXT_PUBLIC_LINKDOUT_API_URL ||
  'http://127.0.0.1:8100/api/v1'
).replace(/\/+$/, '');

/** The caller's alphaweb token, however this request happens to carry it. */
export function tokenFrom(request) {
  const header = request.headers.get('authorization') || '';
  if (header.toLowerCase().startsWith('bearer ')) return header.slice(7).trim();
  return request.cookies?.get('auth_token')?.value || '';
}

/**
 * Call LinkdOut as the person who made this request.
 *
 * Identity travels with the call rather than being re-derived here: LinkdOut
 * verifies the token against the control plane itself, so this app never has
 * to decide who anyone is.
 */
export async function linkdoutFetch(request, path, init = {}) {
  const token = tokenFrom(request);
  return fetch(`${LINKDOUT_API}/linkdout/${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(init.headers || {})
    },
    signal: init.signal || AbortSignal.timeout(15000)
  });
}
