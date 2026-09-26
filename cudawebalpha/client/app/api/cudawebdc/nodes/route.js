import { NextResponse } from 'next/server';
import { execFile } from 'child_process';
import { promisify } from 'util';
import path from 'path';
import fs from 'fs';
import os from 'os';
import { coordinatorUrl } from '@/lib/messaging/peers';
import { probeHardware } from '@/lib/hardware';

const execFileAsync = promisify(execFile);

/**
 * Approved devices in this organization that are currently connected.
 *
 * This machine is ALWAYS reported when it has a CUDA GPU, whether or not a
 * coordinator is running. A single machine is a valid one-node cluster: it can
 * load and serve a model on its own, and with llama.cpp CPU offload it can run
 * models larger than its VRAM. Returning 503 because no coordinator answered
 * was wrong - it made a perfectly usable node look like a broken cluster.
 *
 * Remote peers still need the coordinator; when it is down we report the local
 * node plus a coordinatorError, so the UI can say "no peers yet" rather than
 * "everything is broken".
 */

/**
 * Locate nvidia-smi directly rather than through electron/modules.
 * Next bundles this route server-side, where a relative require into
 * electron/ does not resolve - which is exactly what produced the 503.
 */
function nvidiaSmiPath() {
  if (process.platform === 'win32') {
    const win = process.env.WINDIR || 'C:\\Windows';
    // Sysnative first: the un-redirected view of System32 for 32-bit hosts.
    for (const dir of ['Sysnative', 'System32']) {
      const p = path.join(win, dir, 'nvidia-smi.exe');
      if (fs.existsSync(p)) return p;
    }
  }
  return 'nvidia-smi';
}

async function probeLocalNode() {
  // One measured picture of this machine: CPU, RAM and GPU. The numbers decide
  // how many layers this node is given, so a guess becomes a placement that
  // does not fit.
  const hw = await probeHardware();

  if (!hw.eligible) {
    // An NVIDIA GPU is required. Returning null used to be the whole answer,
    // which lost the reason - and "nothing appeared in cudawebDC" is not
    // something anyone can act on. The reason travels so the UI can say it.
    return { ineligible: true, reason: hw.reason, cpu: hw.cpu, memory: hw.memory };
  }

  return {
    id: 'self',
    hostname: os.hostname(),
    platform: `${process.platform}-${process.arch}`,
    role: 'parent',
    state: 'online',
    connected: true,
    isSelf: true,
    gpuName:
      hw.gpus.length === 1 ? hw.gpus[0].name : `${hw.gpus.length}x ${hw.gpus[0].name}`,
    gpuCount: hw.gpuCount,
    vramTotal: hw.vramTotal,
    vramFree: hw.vramFree,
    // RAM supplements the card - it is what lets a 6GB GPU carry layers it
    // could not otherwise hold. It never substitutes for one.
    ramTotal: hw.memory.total,
    ramFree: hw.memory.free,
    // CPU governs how fast offloaded layers actually run. Physical cores, not
    // logical: two hyperthreads sharing one core's vector units do not do two
    // cores' worth of matrix multiply.
    cpu: hw.cpu,
    offloadBudget: hw.offloadBudget,
    driverVersion: hw.gpus[0].driverVersion,
    gpus: hw.gpus,
    shards: []
  };
}

export async function GET() {
  // Same resolution as the messaging transport, so both agree on which
  // coordinator this machine belongs to. Hardcoding loopback here meant a
  // member's machine listed only itself and reported an empty cluster, because
  // the coordinator it was asking did not exist on that host.
  const coordinator = coordinatorUrl();

  const local = await probeLocalNode();

  let remote = [];
  let mine = null;
  let coordinatorError = null;
  try {
    const res = await fetch(`${coordinator}/v1/nodes`, {
      signal: AbortSignal.timeout(3000),
      cache: 'no-store'
    });
    if (!res.ok) throw new Error(`coordinator returned ${res.status}`);
    const data = await res.json();

    // Drop only THIS machine from the listing, and decide which one that is
    // from where the coordinator lives.
    //
    // `isSelf` is set by the coordinator on the PARENT node, which is the same
    // thing as "this machine" only when the coordinator is running here. On a
    // member's machine it marks the ADMIN's node - so filtering on it deleted
    // the one peer a member actually had, and the tab showed the member alone
    // in an empty cluster it had just successfully joined.
    const coordinatorIsLocal = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:|\/|$)/i.test(
      coordinator
    );
    const myHostname = os.hostname().toLowerCase();
    const isMe = (n) =>
      coordinatorIsLocal ? Boolean(n.isSelf) : String(n.hostname || '').toLowerCase() === myHostname;
    remote = (data.nodes || []).filter((n) => !isMe(n));

    // What the coordinator says THIS machine is currently holding.
    //
    // The local entry is built from a hardware probe, which knows about cards
    // and memory and nothing about placement - so this machine was the one
    // node in the cluster that never showed its own layers. The spans belong
    // to the coordinator either way; they are merged rather than recomputed.
    mine = (data.nodes || []).find(isMe) || null;
  } catch (err) {
    coordinatorError = err.message;
  }

  // An ineligible machine is not a node, but it is not nothing either: the UI
  // needs to explain why it cannot share compute.
  const eligible = local && !local.ineligible ? local : null;
  const withPlacement =
    eligible && mine
      ? {
          ...eligible,
          spans: mine.spans || [],
          layerCount: mine.layerCount || 0,
          model: mine.model || null,
          // The coordinator's id for this machine, which is what the layer
          // assignment panel keys on.
          id: mine.id || eligible.id
        }
      : eligible;
  const nodes = withPlacement ? [withPlacement, ...remote] : remote;

  return NextResponse.json({
    nodes,
    coordinatorError,
    // hasLocalGpu must reflect ELIGIBILITY, not merely that the probe returned
    // something. It now returns a description of an ineligible machine too, and
    // treating that as a GPU would tell the UI this node can share compute when
    // it cannot.
    hasLocalGpu: Boolean(eligible),
    localIneligible: local && local.ineligible ? { reason: local.reason, cpu: local.cpu, memory: local.memory } : null,
    coordinatorUrl: coordinator
  });
}
