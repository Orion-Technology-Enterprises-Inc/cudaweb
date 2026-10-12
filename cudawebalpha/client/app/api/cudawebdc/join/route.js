import { NextResponse } from 'next/server';
import os from 'os';

/**
 * Redeem an enrollment code against another machine's coordinator.
 *
 * This is the other half of the code flow. `../enroll` mints codes and talks to
 * the coordinator running on THIS machine, because only an org admin's machine
 * runs one. This route is for the joining machine, which has no coordinator of
 * its own and must reach the admin's over the network - so the coordinator
 * address is supplied by the person joining rather than read from the
 * environment.
 *
 * No admin token is involved. POST /v1/enroll is unauthenticated by necessity:
 * the code IS the credential, and it is single-use and expiring.
 */

import { logDiagnostic } from '@/lib/diagnostics';
import { probeHardware, toWireGpus } from '@/lib/hardware';
import { peerPort, rememberCoordinatorUrl } from '@/lib/messaging/peers';
import { bestDataAddress, orderForJoin } from '@/lib/network/overlay';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Accept "host:port", "host", or a full URL, and return a base URL. */
function normalizeCoordinator(raw) {
  const value = String(raw || '').trim();
  if (!value) return null;
  const withScheme = /^https?:\/\//i.test(value) ? value : `http://${value}`;
  try {
    const url = new URL(withScheme);
    if (!url.port && !/^https:/i.test(withScheme)) url.port = '31330';
    return url.origin;
  } catch {
    return null;
  }
}

/**
 * This machine's data-plane address, which is how peers reach it back.
 *
 * This used to be the FIRST non-loopback interface in whatever order the OS
 * listed them. On Linux that is regularly docker0 (172.17.0.1) and on Windows
 * a WSL or Hyper-V vEthernet adapter - private addresses nobody else can
 * reach, so the node enrolled, looked healthy, and timed out on every block
 * request. It is now the address the OS routes toward the coordinator being
 * joined, which is by construction one that coordinator's network can reach.
 * The port is the app's own server (see electron/main.js), never 31340.
 */
function localDataAddress(towardBase) {
  const port = peerPort();
  let host = null;
  try {
    host = towardBase ? new URL(towardBase).hostname : null;
  } catch (_) {
    host = null;
  }
  return bestDataAddress(port, host);
}

export async function POST(request) {
  const body = await request.json().catch(() => ({}));
  const code = String(body.code || '').trim().toUpperCase();

  // Every endpoint the coordinator published. A LAN address on this machine's
  // own subnet is tried first - same network, direct and fastest - then
  // overlay, then other LAN addresses, which from another network are
  // usually unroutable however the firewall is configured.
  const rawCandidates = Array.isArray(body.addresses) && body.addresses.length
    ? body.addresses.map(c => (typeof c === 'string' ? { address: c, kind: 'lan' } : c))
    : [{ address: body.coordinatorUrl, kind: 'lan' }];

  const candidates = orderForJoin(
    rawCandidates
      .map(c => ({ ...c, base: normalizeCoordinator(c.address) }))
      .filter(c => c.base)
  );

  const base = candidates[0]?.base || null;

  if (!base) {
    return NextResponse.json(
      { error: 'Enter the coordinator address of the machine running cudawebDC, e.g. 192.168.1.20:31330' },
      { status: 400 }
    );
  }
  if (!code) {
    return NextResponse.json({ error: 'Enter the enrollment code you were given' }, { status: 400 });
  }

  // Measure this machine here rather than taking the caller's word for it.
  //
  // The browser cannot see a GPU, and neither caller ever sent one: the manual
  // join box posts an address and a code, and the automatic join posts the
  // published address. `gpus` was therefore always an empty array, so a machine
  // enrolled with no GPU on record - it showed up in the Organization tab as
  // having none, and placement skipped it, because a node with no VRAM is
  // never given layers. The route runs on the joining machine, so it can just
  // look.
  let hardware = null;
  try {
    hardware = await probeHardware();
  } catch (err) {
    logDiagnostic('cudawebdc.join', 'could not probe local hardware before enrolling', err.message);
  }
  const gpus = hardware?.gpus?.length
    ? toWireGpus(hardware.gpus)
    : toWireGpus(Array.isArray(body.gpus) ? body.gpus : []);

  const attempts = [];

  for (const candidate of candidates) {
    try {
      const dataAddress = await localDataAddress(candidate.base);
      const joined = await tryEnroll(candidate, code, { ...body, gpus }, dataAddress);

      // This machine now belongs to that coordinator, so everything else in
      // this process should be asking it - the node listing, the peer lookup,
      // document fetches. Without this a machine that had just enrolled
      // successfully went straight back to querying its own loopback and
      // reported an empty cluster.
      rememberCoordinatorUrl(candidate.base);

      return NextResponse.json({
        ...joined,
        // What this machine brings. Joining with no usable GPU succeeds - the
        // machine is a member of the organization either way - but it will
        // never be given layers, and saying so at the moment of joining is
        // better than leaving someone to wonder why their node sits idle.
        gpuCount: gpus.length,
        vramTotal: gpus.reduce((sum, g) => sum + g.vram_total, 0),
        eligible: hardware ? hardware.eligible : null,
        hardwareReason: hardware && !hardware.eligible ? hardware.reason : null
      });
    } catch (err) {
      attempts.push({ address: candidate.address, kind: candidate.kind, error: err.message });
      // A refusal from the coordinator is final - the code is wrong, used or
      // expired - and trying the same code against another address of the same
      // machine would only repeat it.
      if (err.refused) {
        logDiagnostic('cudawebdc.join', 'coordinator refused the enrollment code', {
          address: candidate.address,
          reason: err.message
        });
        return NextResponse.json({ error: err.message }, { status: err.status || 403 });
      }
    }
  }

  logDiagnostic('cudawebdc.join', 'no published address could be reached', { attempts });

  const onlyLan = candidates.every(c => c.kind !== 'overlay');
  return NextResponse.json(
    {
      error: onlyLan
        ? 'Could not reach the coordinator for this organization. Every address it published ' +
          'is a local network address, which only works when both machines are on the same ' +
          'network. ' +
          'If the other machine is on a different internet connection, install Tailscale on ' +
          'both and sign in to the same account - cudaweb picks it up automatically, with no ' +
          'router changes.'
        : 'Could not reach the coordinator at any published address. Check that cudaweb is ' +
          'open on the admin machine and that both machines are on the overlay.',
      attempts,
      remedy: onlyLan ? 'overlay-required' : 'unreachable'
    },
    { status: 503 }
  );
}

/**
 * One enrollment attempt against one endpoint.
 *
 * Returns the joined node on success. Throws on failure so the caller can move
 * to the next candidate - with `refused` set when the coordinator itself said
 * no, because that verdict is about the CODE and will be identical at every
 * other address of the same machine.
 */
async function tryEnroll(candidate, code, body, dataAddress) {
  const base = candidate.base;

  let res;
  try {
    res = await fetch(`${base}/v1/enroll`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        code,
        hostname: os.hostname(),
        platform: `${os.platform()}-${os.arch()}`,
        gpus: Array.isArray(body.gpus) ? body.gpus : [],
        dataAddress,
        stability: 0.5
      }),
      signal: AbortSignal.timeout(15000)
    });
  } catch (err) {
    const reason =
      err.name === 'TimeoutError' || err.name === 'AbortError'
        ? `${base} did not respond within 15 seconds`
        : `could not reach ${base}: ${err.message}`;
    throw new Error(reason);
  }

  const payload = await res.json().catch(() => ({}));

  if (!res.ok) {
    // The coordinator answered and declined. Pass its words through - already
    // used, expired, wrong protocol - and stop trying other addresses.
    const refusal = new Error(
      payload.error || `the coordinator refused the code (HTTP ${res.status})`
    );
    refusal.refused = true;
    refusal.status = res.status;
    throw refusal;
  }

  return {
    ...payload,
    coordinatorUrl: base,
    reachedVia: { address: candidate.address, kind: candidate.kind },
    dataAddress,
    // A member code lands ONLINE; a plain node code lands PENDING and waits for
    // an admin. The caller shows a different message for each.
    autoApproved: String(payload.state || '').toLowerCase() !== 'pending'
  };
}
