import { NextResponse } from 'next/server';
import os from 'os';
import fs from 'fs';
import path from 'path';

import { probeGpus, toWireGpus } from '@/lib/hardware';
import { peerPort, rememberCoordinatorUrl } from '@/lib/messaging/peers';
import { bestDataAddress } from '@/lib/network/overlay';
import { rememberEngineAccess } from '@/lib/cudawebdc/engines';

/**
 * Keep this machine present on its organization's node network.
 *
 * A node is "online" because it is beating, not because it once enrolled.
 * Without this, a member who joined would appear once and then decay to
 * SUSPECT and DOWN the moment they closed the app - and on the next launch
 * they would have to paste a code again to come back.
 *
 * The credentials come from the caller because they are stored client-side by
 * the join flow. The node token is a bearer credential scoped to one machine
 * in one organization; it grants heartbeat and shard work, nothing
 * administrative.
 */

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Persist the node credentials where the Electron main process reads them.
 *
 * Written through the filesystem rather than an IPC channel: this route runs
 * inside the main process already, but it is bundled by Next and cannot
 * require an Electron module, and one file is a smaller surface than a preload
 * bridge for a single token.
 */
function rememberForMainProcess(body) {
  const userData = process.env.CUDAWEB_USER_DATA;
  if (!userData || !body?.nodeToken || !body?.coordinatorUrl) return;
  try {
    fs.writeFileSync(
      path.join(userData, 'cudawebdc-node.json'),
      JSON.stringify({
        coordinatorUrl: body.coordinatorUrl,
        nodeId: body.nodeId || null,
        nodeToken: body.nodeToken,
        dataAddress: body.dataAddress || null
      }),
      { encoding: 'utf8', mode: 0o600 }
    );
  } catch (_) {
    // A machine that cannot write here still beats from the renderer.
  }
}

/**
 * This machine's GPUs, measured here and cached briefly.
 *
 * The caller is a browser and cannot see a GPU, so `gpus` was never present on
 * the beat and the coordinator kept whatever it had from enrollment - which
 * was nothing. A node therefore reported no GPU for its whole life, displayed
 * as having none, and was passed over by placement.
 *
 * Cached because a beat is every few seconds and nvidia-smi is a process
 * launch. Ten seconds is short enough that free VRAM is current for a
 * placement decision and long enough that beating does not spawn a process a
 * second.
 */
let gpuProbe = { at: 0, gpus: [], eligible: null, reason: null };
const GPU_PROBE_TTL_MS = 10000;

async function localGpus() {
  if (Date.now() - gpuProbe.at < GPU_PROBE_TTL_MS) return gpuProbe;
  try {
    // probeGpus, not probeHardware: the full probe also asks Windows for the
    // physical core count through PowerShell, which is a second of process
    // launch that has no business happening on a beat every few seconds. The
    // GPU query is what changes between beats.
    const probed = await probeGpus();
    gpuProbe = {
      at: Date.now(),
      gpus: toWireGpus(probed.gpus || []),
      eligible: (probed.gpus || []).length > 0,
      reason: probed.reason || null
    };
  } catch (err) {
    // A failed probe must not stop the beat. Reporting no GPUs for one beat
    // costs nothing; missing the beat entirely ages this node towards DOWN.
    gpuProbe = { at: Date.now(), gpus: [], eligible: null, reason: err.message };
  }
  return gpuProbe;
}

// The organization's network mode, from the coordinator's last reply.
let networkMode = null;

/**
 * The address peers should use for this machine, worked out every beat.
 *
 * Re-derived rather than replayed from enrollment so that a change of network
 * mode by the admin - or a new DHCP lease - takes effect on the next beat
 * instead of needing the machine to join again.
 */
async function currentDataAddress(base, fallback) {
  let host = null;
  try {
    host = new URL(base).hostname;
  } catch (_) {
    host = null;
  }
  try {
    return (await bestDataAddress(peerPort(), host, networkMode)) || fallback;
  } catch (_) {
    return fallback;
  }
}

export async function POST(request) {
  const body = await request.json().catch(() => ({}));
  const base = String(body.coordinatorUrl || '').replace(/\/+$/, '');
  const token = String(body.nodeToken || '');

  if (!base || !token) {
    // Not an error: most machines have never joined a swarm, and the caller
    // beats unconditionally rather than checking first.
    return NextResponse.json({ joined: false }, { status: 200 });
  }

  // Hand the credentials to the main process, which beats independently of
  // this window. That is what keeps a machine on the network while it is busy
  // generating a dataset - the renderer's timers slip under load, and the beat
  // that matters is the one nothing else is competing with.
  const dataAddress = await currentDataAddress(base, String(body.dataAddress || ''));
  rememberForMainProcess({ ...body, dataAddress });

  const hardware = await localGpus();

  try {
    const res = await fetch(`${base}/v1/heartbeat`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        // Measured on this machine every beat. Free VRAM is what placement
        // divides, and it moves as soon as anything else uses the card.
        gpus: hardware.gpus.length
          ? hardware.gpus
          : Array.isArray(body.gpus)
            ? body.gpus
            : undefined,
        onBattery: Boolean(body.onBattery),
        dataAddress,
        // Reported every beat so the cluster's combined budget reflects the
        // machines actually present. Free RAM moves constantly, which is
        // exactly why it is sent on the beat rather than only at enrollment.
        ramTotal: os.totalmem(),
        ramFree: os.freemem()
      }),
      signal: AbortSignal.timeout(8000)
    });

    const payload = await res.json().catch(() => ({}));
    if (!res.ok) {
      // 401 means the admin revoked this machine. Say so plainly: the stored
      // credentials are now dead and re-entering a code is the only way back.
      const revoked = res.status === 401;
      return NextResponse.json(
        {
          joined: false,
          revoked,
          error: revoked
            ? 'This machine is no longer enrolled. Ask an admin for a new code.'
            : payload.error || `Heartbeat failed (${res.status})`
        },
        { status: res.status }
      );
    }

    // A beat that was accepted proves which coordinator this machine belongs
    // to, and it arrives every few seconds from credentials the renderer keeps.
    // That is what lets the server side recover the right address after a
    // restart on a machine joined by hand with a code, where there is no
    // control-plane discovery to ask.
    rememberCoordinatorUrl(base);
    if (payload.networkMode) networkMode = payload.networkMode;

    // The organization's engine key stays in this process, where the
    // completions route uses it to reach engine nodes. It is not handed to the
    // window: nothing there needs it.
    const { engineAccess, ...forWindow } = payload;
    rememberEngineAccess(engineAccess);

    return NextResponse.json({
      joined: true,
      ...forWindow,
      dataAddress,
      // What this machine just reported about itself, so the tab can show why
      // a node holds no layers without a second round trip.
      gpuCount: hardware.gpus.length,
      hardwareReason: hardware.reason
    });
  } catch (err) {
    // The coordinator being unreachable is ordinary - the admin's machine is
    // simply off - so this is not surfaced as an error to the user.
    return NextResponse.json({ joined: false, unreachable: true, error: err.message }, { status: 200 });
  }
}
