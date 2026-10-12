import { NextResponse } from 'next/server';
import os from 'os';
import { API_BASE_URL } from '@/lib/config';
import { rememberCoordinatorUrl } from '@/lib/messaging/peers';
import { logDiagnostic } from '@/lib/diagnostics';
import { candidateEndpoints, reachabilityAdvice } from '@/lib/network/overlay';
import { DEFAULT_NETWORK_MODE } from '@/lib/network/modes';
import { clusterPlan, joinViaPair } from '@/lib/pair/membership';

/**
 * Find this organization's node network, and join it without being asked.
 *
 * The gap this closes: a member's machine had no way to learn where the
 * coordinator was. It assumed 127.0.0.1, which is only correct on the admin's
 * machine, so a signed-in member was invisible to the swarm and saw nobody in
 * it - which also made every peer-to-peer document fetch fail with "no machine
 * holding it is online", because there were no peers to ask.
 *
 * Two roles, one route:
 *
 *   Admin machine - runs the coordinator. It publishes its address and a
 *   reusable member join code to the control plane, so members can find it.
 *
 *   Member machine - reads that back, points itself at the right coordinator,
 *   and enrolls with the published code if it has not already. Membership of
 *   the organization is the entitlement; nobody should have to copy a code by
 *   hand to be part of a network they already belong to.
 */

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const LOCAL_COORDINATOR = 'http://127.0.0.1:31330';
const JOIN_CODE_TTL_S = 60 * 60 * 24 * 30;
const JOIN_CODE_MAX_USES = 200;

function adminToken() {
  return process.env.CUDAWEBDC_ADMIN_TOKEN || '';
}

/**
 * Every endpoint another machine might reach this one at, best first.
 *
 * This used to return a single LAN address. That only ever worked for members
 * on the same network: two people on different internet connections have
 * private addresses that are not routable between them, so the published
 * address could not be reached no matter how many ports were opened. An
 * overlay address, when one exists, is the only kind that crosses networks.
 */
function candidateEndpointsFor(port, mode) {
  return candidateEndpoints(port, mode).map(({ endpoint, kind, reason, interface: iface }) => ({
    address: endpoint,
    kind,
    reason,
    interface: iface
  }));
}

/** The organization's network mode, as this machine's coordinator holds it. */
async function networkModeHere() {
  try {
    const res = await fetch(`${LOCAL_COORDINATOR}/v1/network`, {
      signal: AbortSignal.timeout(1200),
      cache: 'no-store'
    });
    const body = await res.json().catch(() => ({}));
    return (res.ok && body.mode) || DEFAULT_NETWORK_MODE;
  } catch {
    return DEFAULT_NETWORK_MODE;
  }
}

async function coordinatorRunningHere() {
  try {
    const res = await fetch(`${LOCAL_COORDINATOR}/v1/health`, {
      signal: AbortSignal.timeout(1200),
      cache: 'no-store'
    });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * This user's role in their organization, according to the control plane.
 *
 * The host/member decision cannot be made from "is a coordinator running
 * here", which is what it used to be: EVERY machine starts one at launch
 * (electron/main.js startSwarmCoordinator - any machine can be the parent of
 * its own org), so every machine answered yes. Members therefore took the
 * admin branch and published THEIR OWN LAN address as the organization's
 * coordinator, overwriting the admin's. Whoever ran the loop last won, the
 * published address flapped between machines, and members enrolled against a
 * machine that was not hosting anything.
 *
 * Asked of the control plane rather than taken from the renderer, because the
 * answer decides what this machine publishes on behalf of the whole
 * organization. Returns null when the question cannot be answered - and the
 * caller then does NOT publish, because a wrong answer here is what broke
 * discovery for everyone.
 */
async function orgRoleOf(token) {
  try {
    const res = await fetch(`${API_BASE_URL}/auth/me`, {
      headers: { Authorization: `Bearer ${token}` },
      cache: 'no-store',
      signal: AbortSignal.timeout(8000)
    });
    if (!res.ok) return null;
    const me = await res.json().catch(() => ({}));
    const orgRole = String(me.org_role || '').toLowerCase();
    if (orgRole) return orgRole;
    // A global admin with no org membership row still administers.
    return String(me.role || '').toLowerCase() === 'admin' ? 'admin' : 'member';
  } catch {
    return null;
  }
}

export async function POST(request) {
  const token =
    request.headers.get('authorization')?.replace('Bearer ', '') ||
    request.cookies?.get('auth_token')?.value;

  if (!token) {
    return NextResponse.json({ error: 'Not signed in' }, { status: 401 });
  }

  // --- NVIDIA PAIR first --------------------------------------------------
  //
  // When this machine is in a PAIR cluster, PAIR decides: one cudaweb machine
  // hosts (lib/pair/cluster.js electHost) and every other cudaweb machine in
  // the cluster joins it by proving PAIR membership - whatever the control
  // plane says about roles. Without this, a person signed in as owner on two
  // machines got two hosts, each a cluster of one, and the control plane's
  // coordinator directory that was meant to settle it does not exist.
  const { joinedTo } = await request.json().catch(() => ({}));
  const plan = await clusterPlan().catch(() => ({ cluster: null }));
  const pairInfo = plan.cluster
    ? { cluster: plan.cluster.name, host: plan.host?.name || null, selfIsHost: plan.selfIsHost }
    : null;

  if (plan.cluster && plan.host && !plan.selfIsHost) {
    const host = plan.host;
    const hostCoordinator = `http://${host.ip}:31330`;
    // Already enrolled with this host: keep pointing at it, nothing to redo.
    if (joinedTo && String(joinedTo).replace(/\/+$/, '') === hostCoordinator) {
      rememberCoordinatorUrl(hostCoordinator);
      return NextResponse.json({ role: 'member', via: 'pair', pair: pairInfo, address: hostCoordinator, alreadyJoined: true });
    }
    try {
      const credentials = await joinViaPair(plan);
      return NextResponse.json({ role: 'member', via: 'pair', pair: pairInfo, address: credentials.coordinatorUrl, credentials });
    } catch (err) {
      logDiagnostic('cudawebdc.discover', 'could not join through NVIDIA PAIR', { host: host.name, error: err.message });
      return NextResponse.json({ role: 'member', via: 'pair', pair: pairInfo, joined: false, error: err.message });
    }
  }

  const [coordinatorHere, role] = await Promise.all([
    coordinatorRunningHere(),
    orgRoleOf(token)
  ]);
  const administers = role === 'owner' || role === 'admin';
  // PAIR electing this machine makes it the host as surely as an admin role.
  const isHost = coordinatorHere && (administers || plan.selfIsHost);

  // --- admin machine: publish where we are -------------------------------
  if (isHost && adminToken()) {
    const mode = await networkModeHere();
    const candidates = candidateEndpointsFor(31330, mode);
    const advice = reachabilityAdvice();
    // PAIR mode is local-network-only by choice, so that is not a warning.
    const reachableBeyondLan = candidates.some(c => c.kind === 'overlay');
    const modeAdvice =
      mode === 'pair'
        ? 'PAIR mode: only machines on this network can join. Switch to PAIR + Tailscale ' +
          'to also reach machines elsewhere.'
        : mode === 'tailscale' && !reachableBeyondLan
          ? 'Tailscale only is selected, but this machine has no Tailscale address. Install ' +
            'Tailscale and sign in, or choose a PAIR mode.'
          : advice.message;
    // Best candidate stays in `address` for older clients.
    const address = candidates[0]?.address || '';
    let joinCode = null;

    try {
      const minted = await fetch(`${LOCAL_COORDINATOR}/v1/enroll/code`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${adminToken()}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          note: 'organization auto-join',
          ttlSeconds: JOIN_CODE_TTL_S,
          kind: 'member',
          maxUses: JOIN_CODE_MAX_USES
        }),
        signal: AbortSignal.timeout(8000)
      });
      const payload = await minted.json().catch(() => ({}));
      if (minted.ok) joinCode = payload.code || null;
    } catch {
      // Publishing the address alone is still useful - a member can then be
      // added with a code the admin issues by hand.
    }

    try {
      const put = await fetch(`${API_BASE_URL}/org/coordinator`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ address, join_code: joinCode, addresses: candidates }),
        signal: AbortSignal.timeout(15000)
      });
      // A refusal is not success. Nothing checked the status here, so a
      // control plane that answered 404 - which every deployment without the
      // coordinator directory does - was reported back as "published: true".
      // The admin's machine then settled into its slow five-minute loop
      // believing it had told the organization where it was, while members
      // looked up an address that had never been stored.
      if (!put.ok) {
        const detail = await put.text().catch(() => '');
        const missing = put.status === 404 || put.status === 405;
        const message = missing
          ? 'This control plane has no coordinator directory (PUT /org/coordinator returned ' +
            `${put.status}), so members cannot look this machine up. Until it is deployed, ` +
            'add machines with an enrollment code from the Organization tab.'
          : `The control plane refused the address (${put.status}). ${detail.slice(0, 200)}`;
        logDiagnostic('cudawebdc.discover', 'coordinator address was not published', {
          address,
          status: put.status,
          detail: detail.slice(0, 500)
        });
        return NextResponse.json(
          {
            role: 'host',
            address,
            addresses: candidates,
            published: false,
            joinCode,
            networkMode: mode,
            // With PAIR, the directory does not matter: cudaweb machines in the
            // PAIR cluster find this one through PAIR and join by PAIR identity.
            pair: pairInfo,
            error: plan.selfIsHost
              ? `cudaweb machines in NVIDIA PAIR cluster "${plan.cluster.name}" join this one automatically. ` +
                'Machines outside it need an enrollment code from the Organization tab.'
              : message,
            // The manual path still works, and the code is right here.
            remedy: missing ? 'enroll-by-code' : 'control-plane-refused'
          },
          { status: 200 }
        );
      }
    } catch (err) {
      logDiagnostic('cudawebdc.discover', 'could not publish coordinator address', {
        address,
        error: err.message
      });
      return NextResponse.json(
        { role: 'host', address, published: false, joinCode, error: `Could not publish the address: ${err.message}` },
        { status: 502 }
      );
    }

    rememberCoordinatorUrl(LOCAL_COORDINATOR);

    // Say plainly when this machine can only be reached locally. Without it,
    // a member on another network gets a connection error that reads as a
    // firewall problem and sends everyone looking in the wrong place.
    if (!reachableBeyondLan && mode !== 'pair') {
      logDiagnostic('cudawebdc.discover', 'coordinator has no address that crosses networks', {
        candidates,
        mode
      });
    }

    return NextResponse.json({
      role: 'host',
      address,
      addresses: candidates,
      published: true,
      joinCode,
      networkMode: mode,
      pair: pairInfo,
      reachableBeyondLan,
      advice: modeAdvice
    });
  }

  // An admin whose coordinator has not finished starting is still the host.
  //
  // Falling through to the member branch here would have the admin's machine
  // look up a coordinator address for an organization it is itself supposed to
  // be hosting, and on a first run - where the Python runtime takes minutes -
  // that is the state for most of the session.
  if (administers && !coordinatorHere) {
    return NextResponse.json({
      role: 'host',
      published: false,
      starting: true,
      message:
        'The coordinator on this machine is still starting. Its address is published as ' +
        'soon as it answers.'
    });
  }

  // --- member machine: find the coordinator and join ---------------------
  let discovered;
  try {
    const res = await fetch(`${API_BASE_URL}/org/coordinator`, {
      headers: { Authorization: `Bearer ${token}` },
      cache: 'no-store',
      signal: AbortSignal.timeout(15000)
    });
    discovered = await res.json().catch(() => ({}));
    if (!res.ok) {
      // 404 here is not "no coordinator published yet" - it is a control plane
      // with no coordinator directory at all. Naming the difference is what
      // stops this looking like an admin who has not opened the app.
      const missing = res.status === 404 || res.status === 405;
      if (missing) {
        logDiagnostic('cudawebdc.discover', 'control plane has no coordinator directory', {
          status: res.status
        });
      }
      return NextResponse.json(
        {
          role: 'member',
          joined: false,
          error: missing
            ? `This control plane has no coordinator directory (GET /org/coordinator returned ${res.status}), ` +
              'so machines cannot find each other automatically. Ask the admin for an enrollment ' +
              'code and enter it below - that path does not use the control plane at all.'
            : discovered.detail || `Lookup failed (${res.status})`,
          remedy: missing ? 'enroll-by-code' : undefined
        },
        // 200: this is a state of the world the UI has to render, not a fault
        // in this request. Returning the upstream 404 made the caller treat it
        // as a failed call and retry it forever without saying anything.
        { status: 200 }
      );
    }
  } catch (err) {
    logDiagnostic('cudawebdc.discover', 'control plane unreachable during discovery', err.message);
    return NextResponse.json(
      { role: 'member', error: `Could not reach the control plane: ${err.message}` },
      { status: 502 }
    );
  }

  if (!discovered.address) {
    logDiagnostic('cudawebdc.discover', 'no coordinator published for this organization');
    return NextResponse.json({
      role: 'member',
      joined: false,
      message:
        discovered.message ||
        'No coordinator has been published yet. An organization admin needs to open cudawebDC.'
    });
  }

  rememberCoordinatorUrl(discovered.address);

  return NextResponse.json({
    role: 'member',
    address: discovered.address,
    addresses: discovered.addresses && discovered.addresses.length
      ? discovered.addresses
      : [{ address: discovered.address, kind: 'lan', reason: 'published by an older client' }],
    joinCode: discovered.join_code || null,
    // The caller enrolls via /api/cudawebdc/join, which is also the manual
    // path, so there is one enrollment code path rather than two.
    canAutoJoin: Boolean(discovered.join_code)
  });
}
