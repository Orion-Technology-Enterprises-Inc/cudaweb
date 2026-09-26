import { NextResponse } from 'next/server';
import os from 'os';

import { coordinatorUrl } from '@/lib/messaging/peers';
import { ensureGateway } from '@/lib/cudawebdc/gateway';
import { modelRoots, resolveModelPath } from '@/lib/cudawebdc/modelPaths';

/**
 * Load / unload a model, on this machine or across the approved nodes.
 *
 * Distributed placement needs the coordinator. Single-machine loading goes
 * through the local CUDA worker that already backs the Local HF provider, so
 * it works with no cluster at all.
 *
 * Single-machine loading also carries the VRAM/RAM split. The worker is told a
 * memory ceiling per device, so modules that do not fit on the card are placed
 * in system RAM and executed on the CPU instead of failing the load - the
 * llama.cpp/Ollama behaviour that lets a 6 GB laptop card run a model several
 * times its VRAM. See /api/cudawebdc/capacity for how the budgets are derived.
 */
/**
 * The coordinator THIS machine belongs to.
 *
 * Resolved per call through the same helper the node listing uses, not frozen
 * into a constant at import.
 *
 * This route used to read NEXT_PUBLIC_CUDAWEBDC_COORDINATOR_URL, which is set
 * in .env to loopback and therefore always won. On a member's machine that is
 * its OWN idle coordinator - which knows about exactly one node, itself - so
 * "load across the cluster" solved a placement for a one-machine swarm and put
 * the whole model on the machine that asked. The cluster was connected, the
 * node list showed both machines, and the model still landed on one.
 */
function coordinator() {
  return coordinatorUrl();
}

// The gateway on this machine: it holds the tokenizer, the embedding table and
// the LM head, and walks each token through the nodes holding the layers.
const GATEWAY =
  process.env.CUDAWEBDC_GATEWAY_URL ||
  process.env.NEXT_PUBLIC_CUDAWEBDC_GATEWAY_URL ||
  'http://127.0.0.1:31331';

const GB = 1024 ** 3;
const VRAM_RESERVE_RATIO = 0.15;
const RAM_RESERVE_BYTES = 4 * GB;

/**
 * What this process currently has resident, so /api/cudawebdc/chat knows
 * which model to talk to and the UI can show the split it actually got.
 *
 * Module scope survives between route invocations in the same server process,
 * which is where the worker pool lives too.
 */
export const runtime = 'nodejs';

globalThis.__cudawebdcLoaded = globalThis.__cudawebdcLoaded || null;

function currentState() {
  return globalThis.__cudawebdcLoaded;
}

/**
 * Where downloaded models live.
 *
 * Mirrors the roots that /api/models/local-huggingface scans. Resolved here
 * rather than reached for over HTTP: this route used to find the path by
 * fetching that endpoint from inside itself, and in the packaged app that
 * request never left the process - the server logged the POST with no
 * corresponding GET. The failure was swallowed by a catch and surfaced as
 * "not found on disk" for a model that was sitting right there, complete.
 */

/** A directory is a usable model if it carries a config and some weights. */

/**
 * Resolve the on-disk path for a model id.
 *
 * Order: an explicit path from the caller, then the id treated as a path, then
 * the id as org/name under each known root. All filesystem, no HTTP.
 */

/**
 * Turn the requested placement into the per-device ceiling the worker wants.
 *
 * gpuFraction is the share of the model the user wants kept on the card:
 * 1 means GPU-only, and anything less hands the remainder to system RAM.
 */
function budgetsFor(offload) {
  const vramTotalBytes = Number(offload?.vramTotalBytes) || 0;
  const ramTotalBytes = Number(offload?.ramTotalBytes) || os.totalmem();

  const vramCeiling = Math.max(0, vramTotalBytes * (1 - VRAM_RESERVE_RATIO));
  const ramCeiling = Math.max(0, ramTotalBytes - RAM_RESERVE_BYTES);

  const enabled = offload?.mode === 'shared';

  const clamp = (value) =>
    value == null ? 1 : Math.min(1, Math.max(0, Number(value) || 0));
  const gpuFraction = clamp(offload?.gpuFraction);
  // Defaults to the whole ceiling when the caller says nothing, which keeps
  // older clients that only send gpuFraction behaving as they did.
  const ramFraction = clamp(offload?.ramFraction);

  return {
    enabled,
    // A GPU-only load still passes its ceiling so the desktop keeps its slice.
    vramBudgetGb: +((vramCeiling * (enabled ? gpuFraction : 1)) / GB).toFixed(2),
    ramBudgetGb: +((ramCeiling * ramFraction) / GB).toFixed(2)
  };
}

/**
 * Let this machine's block server drop whatever it is holding.
 *
 * The block server and the local HF worker are separate processes competing
 * for one card. After a distributed load this machine may be holding a span of
 * some other model, and loading a second model here then asks a 6GB card for
 * memory that is already spoken for. The worker does not report that as an
 * out-of-memory error: it dies inside the CUDA allocator with an access
 * violation, exit code 3221225794 (0xC0000005), which reads as a crash in the
 * model rather than a machine that is simply full.
 */
async function releaseLocalBlocks() {
  const worker = `http://127.0.0.1:${process.env.CUDAWEB_BLOCK_PORT || 31333}`;
  try {
    const res = await fetch(`${worker}/v1/blocks/unload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
      signal: AbortSignal.timeout(30000)
    });
    const payload = await res.json().catch(() => ({}));
    if (payload.dropped) {
      // The OS reclaims VRAM when the process frees it, but not instantly.
      await new Promise((resolve) => setTimeout(resolve, 1500));
    }
    return payload.dropped || 0;
  } catch (_) {
    // No block server running is the ordinary case on a machine that has
    // never taken part in a distributed model.
    return 0;
  }
}

/**
 * Tell every machine in the cluster to let go of its layers.
 *
 * Done over the same path activations travel, so a node that cannot be reached
 * is reported rather than silently left holding a model. This machine's own
 * block server is included: it is a node like any other.
 */
async function releaseEveryNode() {
  const released = [];

  const drop = async (label, base) => {
    try {
      const res = await fetch(`${base}/v1/blocks/unload`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
        signal: AbortSignal.timeout(30000)
      });
      const payload = await res.json().catch(() => ({}));
      released.push({ node: label, dropped: payload.dropped ?? 0 });
    } catch (err) {
      released.push({ node: label, error: err.message });
    }
  };

  await drop('this machine', `http://127.0.0.1:${process.env.CUDAWEB_BLOCK_PORT || 31333}`);

  try {
    const res = await fetch(`${coordinator()}/v1/nodes`, {
      signal: AbortSignal.timeout(5000),
      cache: 'no-store'
    });
    if (res.ok) {
      const nodes = (await res.json()).nodes || [];
      await Promise.all(
        nodes
          .filter((n) => n.connected && n.dataAddress && !n.isSelf)
          .map((n) => drop(n.hostname || n.id, `http://${n.dataAddress}/api/cudawebdc`))
      );
    }
  } catch (_) {
    // No coordinator means no remote nodes to release.
  }

  return released;
}

/**
 * The cluster model this machine is currently holding layers for, if any.
 *
 * Two questions, both of which have to be yes: is a model placed across the
 * cluster, and is this machine's block server actually holding part of it.
 * A stale placement nobody has loaded is not a reason to refuse anything.
 */
async function clusterModelHeldHere() {
  const worker = `http://127.0.0.1:${process.env.CUDAWEB_BLOCK_PORT || 31333}`;
  let spans = [];
  try {
    const res = await fetch(`${worker}/v1/blocks/health`, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) return null;
    spans = (await res.json()).spans || [];
  } catch (_) {
    return null;
  }
  if (!spans.length) return null;

  try {
    const res = await fetch(`${coordinator()}/v1/nodes`, {
      signal: AbortSignal.timeout(5000),
      cache: 'no-store'
    });
    if (!res.ok) return null;
    const placed = (await res.json()).loadedModel?.model;
    if (!placed) return null;
    return spans.some((s) => s.model_id === placed || s.model_id?.endsWith(placed))
      ? placed
      : null;
  } catch (_) {
    return null;
  }
}

/**
 * Which connected machines do NOT have this checkpoint.
 *
 * Each node is asked over the same path activations travel, so a node that
 * cannot be reached at all is reported here rather than at the first token.
 * A node that does not answer is treated as missing the model: placing layers
 * on a machine we cannot even ask is how a chain acquires a hop that times
 * out.
 */
async function nodesMissingModel(modelId) {
  let nodes = [];
  try {
    const res = await fetch(`${coordinator()}/v1/nodes`, {
      signal: AbortSignal.timeout(5000),
      cache: 'no-store'
    });
    if (!res.ok) return [];
    nodes = (await res.json()).nodes || [];
  } catch (_) {
    // No coordinator means no cluster; the caller's own errors cover it.
    return [];
  }

  const remote = nodes.filter((n) => n.connected && n.dataAddress && !n.isSelf);

  const checks = await Promise.all(
    remote.map(async (node) => {
      const url =
        `http://${node.dataAddress}/api/cudawebdc/v1/blocks/has` +
        `?model=${encodeURIComponent(modelId)}`;
      try {
        const res = await fetch(url, { signal: AbortSignal.timeout(60000), cache: 'no-store' });
        const payload = await res.json().catch(() => ({}));
        if (!res.ok) {
          // A 503 here is that machine's block server, not its disk. Reported
          // as "not downloaded" it sent people to download a checkpoint that
          // was already sitting there, onto a machine whose only problem was
          // a worker that had not finished starting.
          const detail = payload.error || `HTTP ${res.status}`;
          return {
            hostname: node.hostname,
            id: node.id,
            reason: res.status === 503 ? `worker: ${detail}` : `unreachable: ${detail}`
          };
        }
        return payload.has
          ? null
          : { hostname: node.hostname, id: node.id, reason: 'not downloaded' };
      } catch (err) {
        return { hostname: node.hostname, id: node.id, reason: `unreachable: ${err.message}` };
      }
    })
  );

  return checks.filter(Boolean);
}

export async function POST(request) {
  const body = await request.json();
  const { modelId, placement, offload } = body;
  if (!modelId) {
    return NextResponse.json({ error: 'modelId is required' }, { status: 400 });
  }

  if (placement === 'distributed') {
    // The shape of the model, measured from the checkpoint on this machine.
    //
    // The coordinator will not place a model without a layer count and a
    // per-layer size, because placement divides layers by each node's memory
    // and a guessed layer size produces an assignment that does not fit. This
    // route sent neither, so every distributed load came back refused - which
    // read as a sharding bug when what was actually missing were two numbers
    // sitting in the checkpoint's own headers.
    const distributedPath = resolveModelPath(modelId, body.modelPath);
    if (!distributedPath) {
      return NextResponse.json(
        {
          error:
            `${modelId} has to be present on this machine to be placed across the cluster - ` +
            'its layer count and layer size are read from the checkpoint. ' +
            `Looked in: ${modelRoots().join(', ')}.`,
          searched: modelRoots()
        },
        { status: 404 }
      );
    }

    let shape;
    try {
      const shapeModule = await import('@/lib/cudawebdc/modelShape.js');
      const { describeModel } = shapeModule.default || shapeModule;
      shape = describeModel(distributedPath);
    } catch (err) {
      return NextResponse.json({ error: `Load failed: ${err.message}` }, { status: 400 });
    }

    // Ask every machine whether it has this checkpoint, before placing anything.
    //
    // Layers are assigned by memory, not by who happens to have the files, so
    // a machine missing the model was still given a span - and the first
    // anyone heard of it was that node refusing its layers after the placement
    // had been recorded, leaving the cluster holding a plan it could not run.
    // The check costs a directory listing per node.
    const missing = await nodesMissingModel(modelId);
    if (missing.length) {
      // Two different problems, two different fixes. Reporting them with one
      // sentence sent people to download a model onto a machine that was
      // actually just unreachable.
      const unreachable = missing.filter((n) => n.reason.startsWith('unreachable'));
      const worker = missing.filter((n) => n.reason.startsWith('worker:'));
      const absent = missing.filter(
        (n) => !n.reason.startsWith('unreachable') && !n.reason.startsWith('worker:')
      );

      const parts = [];
      if (worker.length) {
        parts.push(
          worker
            .map((n) => `${n.hostname}: ${n.reason.slice('worker: '.length)}`)
            .join(' ')
        );
      }
      if (absent.length) {
        const names = absent.map((n) => n.hostname).join(', ');
        parts.push(
          `${modelId} is not downloaded on ${names}. Every machine holding part of a model ` +
            'needs the checkpoint on its own disk - layers are read locally, not streamed ' +
            `from here. Download ${modelId} there, or load it on this machine alone.`
        );
      }
      if (unreachable.length) {
        const names = unreachable.map((n) => n.hostname).join(', ');
        parts.push(
          `${names} could not be reached on port 1717, which is where a model's activations ` +
            'arrive. That machine is heartbeating, so it is running and on the network - the ' +
            'port itself is refusing connections, which is almost always Windows Firewall: ' +
            'the rule cudaweb installs is scoped to the local subnet, and an overlay peer ' +
            '(Tailscale, 100.x) is not on it. Allow cudaweb.exe through the firewall on that ' +
            'machine for all networks.'
        );
      }

      return NextResponse.json(
        { error: parts.join(' '), missingNodes: missing },
        { status: 409 }
      );
    }

    try {
      const res = await fetch(`${coordinator()}/v1/models/load`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: modelId,
          layers: shape.layers,
          bytesPerLayer: shape.bytesPerLayer,
          // One copy of the model. Replication buys surviving a node that
          // leaves mid-generation, and costs a second copy of every layer
          // across the swarm - a deliberate choice rather than a default.
          replication: Number(body.replication) || 1,
          // Layers a node cannot fit in VRAM may sit in its system RAM. The
          // same trade as the single-machine path, made per node.
          allowCpuOffload: offload?.mode !== 'gpu',
          offload: offload || null
        }),
        signal: AbortSignal.timeout(120000)
      });
      if (!res.ok) {
        // The coordinator's refusals carry their arithmetic - what the model
        // needs against what the swarm offers - so its words pass through
        // rather than being flattened into "placement failed".
        const detail = await res.json().catch(() => null);
        return NextResponse.json(
          {
            error: detail?.error || `The coordinator refused the placement (HTTP ${res.status})`,
            modelShape: shape
          },
          { status: res.status }
        );
      }
      const data = await res.json();
      globalThis.__cudawebdcLoaded = {
        modelId,
        modelPath: distributedPath,
        placement: 'distributed',
        offload: offload || null,
        modelShape: shape,
        loadedAt: Date.now()
      };

      // Let go of anything loaded on this machine alone first: this node is
    // about to be asked for its own span, on the same card.
    const previous = globalThis.__cudawebdcLoaded;
    if (previous?.placement === 'single' && previous.modelPath) {
      try {
        const localhf = await import('@/lib/llm/core/providers/localhf.js');
        const { releaseLocalHFClient } = localhf.default || localhf;
        releaseLocalHFClient(previous.modelPath);
        await new Promise((resolve) => setTimeout(resolve, 1500));
      } catch (_) {
        /* already gone */
      }
    }

    // Now actually put the layers on the machines.
      //
      // Placement is arithmetic; this is the part that reads weights off disk
      // and onto each card. Doing it here means the wait happens where someone
      // has just pressed Load and expects one, instead of inside the first
      // message, where the same minute reads as a hung chat. It is also the
      // only honest test of a placement: a node that does not have the
      // checkpoint says so here, by name, rather than at the first token.
      // The gateway is a local process this app starts. If it is not up, start
      // it and wait, rather than reporting a placement that succeeded as a
      // failure the person reading cannot act on.
      const gateway = await ensureGateway();
      if (!gateway.ok) {
        return NextResponse.json(
          {
            error: `${modelId} was placed across the cluster, but ${gateway.reason}`,
            placement: 'assigned',
            byNode: data.byNode,
            modelShape: shape
          },
          { status: 503 }
        );
      }

      let warm = null;
      try {
        const preload = await fetch(`${GATEWAY}/v1/preload`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          // The gateway starts pointed at loopback, which is only the right
          // coordinator on the machine hosting the swarm. This machine knows
          // which cluster it belongs to, so it says so.
          body: JSON.stringify({ coordinator: coordinator() }),
          signal: AbortSignal.timeout(1800000)
        });
        warm = await preload.json().catch(() => null);
        if (!preload.ok) {
          return NextResponse.json(
            {
              error:
                warm?.error?.message ||
                `The cluster could not load ${modelId} (HTTP ${preload.status})`,
              placement: 'assigned',
              byNode: data.byNode,
              modelShape: shape
            },
            { status: preload.status }
          );
        }
      } catch (err) {
        return NextResponse.json(
          {
            error:
              `${modelId} was placed, but the gateway did not answer (${GATEWAY}: ${err.message}). ` +
              'It starts with the app once the Python runtime is ready.',
            placement: 'assigned',
            byNode: data.byNode,
            modelShape: shape
          },
          { status: 503 }
        );
      }

      return NextResponse.json({ ...data, modelShape: shape, warm });
    } catch (err) {
      return NextResponse.json(
        { error: `coordinator unreachable at ${coordinator()}: ${err.message}` },
        { status: 503 }
      );
    }
  }

  // ---- single machine ----
  const modelPath = resolveModelPath(modelId, body.modelPath);
  if (!modelPath) {
    return NextResponse.json(
      {
        // Name where it looked. "Not found" without a location sent us hunting
        // for a download problem when the model was present all along.
        error:
          `${modelId} was not found on disk. Looked in: ${modelRoots().join(', ')}. ` +
          'A model directory needs a config.json and at least one weights file.',
        searched: modelRoots()
      },
      { status: 404 }
    );
  }

  const budgets = budgetsFor(offload);

  // Free the card before asking for it - but not out from under the cluster.
  //
  // This machine may be holding a span of a model placed across the whole
  // organization, in a different process. Dropping that silently would free
  // the VRAM and break the model for everyone still talking to it, mid
  // sentence, with nothing anywhere saying why. So a load that would do that
  // is refused and explains itself; `force` exists for when the person asking
  // knows and means it.
  const heldFor = await clusterModelHeldHere();
  if (heldFor && !body.force) {
    return NextResponse.json(
      {
        error:
          `This machine is holding part of ${heldFor}, which is loaded across the cluster. ` +
          `Loading ${modelId} here would take the memory those layers are using and break ` +
          `${heldFor} for everyone using it. Unload the cluster model first, or send this ` +
          'load again with "force" to take the card anyway.',
        holdingFor: heldFor
      },
      { status: 409 }
    );
  }

  // Nothing depends on them, so reclaim whatever this machine still holds.
  // Loading onto an occupied card is what produced "local-HF worker exited
  // with code 3221225794" - an access violation from inside the CUDA
  // allocator rather than a clean out-of-memory error.
  const droppedSpans = await releaseLocalBlocks();
  if (droppedSpans) {
    console.log(`[cudawebdc] released ${droppedSpans} span(s) before loading ${modelId} locally`);
  }

  try {
    // localhf.js is CommonJS; through a dynamic import the exports arrive on
    // .default, so destructuring the namespace directly yields undefined.
    const localhf = await import('@/lib/llm/core/providers/localhf.js');
    const { getOrCreateLocalHFClient, releaseLocalHFClient } = localhf.default || localhf;

    // Let go of whatever was loaded before.
    //
    // The worker pool is keyed by model path, so loading a second model spawns
    // a second Python process while the first still holds its weights and its
    // CUDA context. Nothing released it: a 4B model loaded after a previous
    // one exhausted a 6 GB card and the worker died with 0xC0000005 - an
    // access violation from inside the CUDA allocator rather than a clean
    // out-of-memory error, which made it look like a crash in the model.
    //
    // cudawebDC serves one model at a time on a single machine, so the
    // previous one goes before the next arrives.
    const previous = globalThis.__cudawebdcLoaded;
    if (previous?.modelPath && previous.modelPath !== modelPath) {
      try {
        releaseLocalHFClient(previous.modelPath);
        globalThis.__cudawebdcLoaded = null;
        // The OS reclaims VRAM when the process exits, but not instantly.
        await new Promise((resolve) => setTimeout(resolve, 1500));
      } catch (_) {
        /* already gone */
      }
    }

    const loadOptions = {
      offload: budgets.enabled,
      vram_budget_gb: budgets.vramBudgetGb,
      ram_budget_gb: budgets.ramBudgetGb
    };

    const client = await getOrCreateLocalHFClient({
      model: modelPath,
      modelId: modelPath,
      providerId: 'localhf',
      loadOptions
    });

    const placementInfo = client._placement || null;

    globalThis.__cudawebdcLoaded = {
      modelId,
      modelPath,
      placement: 'single',
      offload: { ...budgets, requested: offload || null },
      // Kept so a worker that dies mid-session is rebuilt with the same
      // budgets. Reloading a model that needed offload without it just OOMs.
      loadOptions,
      split: placementInfo?.split || null,
      loadedAt: Date.now()
    };

    return NextResponse.json({
      ok: true,
      placement: 'single',
      model: modelId,
      modelPath,
      offload: budgets,
      // What the worker reported after accelerate placed the modules: the
      // asked-for split and the achieved split differ, because placement
      // happens at module granularity.
      placementInfo,
      note: budgets.enabled
        ? `Sharing VRAM and system RAM: up to ${budgets.vramBudgetGb} GB on the GPU, ` +
          `up to ${budgets.ramBudgetGb} GB in RAM. Offloaded modules run on the CPU and generate more slowly.`
        : `Resident on the GPU within ${budgets.vramBudgetGb} GB.`
    });
  } catch (err) {
    return NextResponse.json(
      { error: `Load failed: ${err.message}` },
      { status: 500 }
    );
  }
}

export async function GET() {
  const local = currentState();
  if (local) return NextResponse.json({ loaded: local });

  // Nothing loaded on this machine, but the cluster may be holding one that
  // another machine placed. Reporting it means the tab shows the same model as
  // ready on every machine in the organization, rather than only on the one
  // that pressed Load.
  try {
    const res = await fetch(`${coordinator()}/v1/nodes`, {
      signal: AbortSignal.timeout(5000),
      cache: 'no-store'
    });
    if (res.ok) {
      const data = await res.json();
      const placed = data.loadedModel;
      if (placed?.model) {
        return NextResponse.json({
          loaded: {
            modelId: placed.model,
            placement: 'distributed',
            modelPath: null,
            placedElsewhere: true,
            plan: placed.plan || null,
            loadedAt: (placed.requestedAt || 0) * 1000 || null
          }
        });
      }
    }
  } catch (_) {
    /* no coordinator, so no cluster model */
  }

  return NextResponse.json({ loaded: null });
}

export async function DELETE() {
  const state = currentState();

  if (state?.placement === 'single' && state.modelPath) {
    try {
      const localhf = await import('@/lib/llm/core/providers/localhf.js');
      const { releaseLocalHFClient } = localhf.default || localhf;
      releaseLocalHFClient(state.modelPath);
    } catch (_) {
      /* worker already gone */
    }
  }

  try {
    await fetch(`${coordinator()}/v1/models/unload`, {
      method: 'POST',
      signal: AbortSignal.timeout(10000)
    });
  } catch (_) {
    // Nothing to unload when there is no coordinator.
  }

  // The gateway is holding this model's embedding table and LM head, which on
  // a large vocabulary is gigabytes. Clearing the placement without telling it
  // would leave that resident for the life of the app.
  try {
    await fetch(`${GATEWAY}/v1/unload`, {
      method: 'POST',
      signal: AbortSignal.timeout(15000)
    });
  } catch (_) {
    // No gateway running is the ordinary case on a machine that has never
    // loaded anything across the cluster.
  }

  // Now the part that actually frees the cards.
  //
  // Clearing the placement only told the coordinator to forget the plan. Every
  // machine went on holding its layers, so unloading a distributed model freed
  // no VRAM anywhere - the figures on the tab did not move, because nothing
  // had actually been released. System RAM appeared to recover only because
  // the local worker had let go of its own copy.
  const released = await releaseEveryNode();

  // Forget what this machine thought was loaded.
  //
  // Without this the tab goes on offering a chat box for a model whose layers
  // have just been dropped everywhere, and the next single-machine load is
  // refused for clashing with a cluster model that no longer exists.
  globalThis.__cudawebdcLoaded = null;

  // AND RETURN. This function ended here, having done all of its work and
  // answered nothing, so Next raised "No response is returned from route
  // handler" and the unload - which had in fact succeeded on every machine -
  // was reported to the person who pressed the button as a failure. Three of
  // those in the last session's log alone.
  return NextResponse.json({ ok: true, unloaded: true, released });
}
