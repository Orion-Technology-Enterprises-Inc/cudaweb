import { NextResponse } from 'next/server';

import { canHoldSpans } from '@/lib/cudawebdc/engines';

/**
 * Placing a model where an admin says, and getting it onto the machines first.
 *
 * TWO ACTIONS, ONE ROUTE, BECAUSE THEY ARE ONE DECISION
 * ----------------------------------------------------
 * `GET` reports what could be placed: the model's shape measured from the
 * checkpoint here, every node the coordinator knows with the memory it offers,
 * and - the part that decides everything - whether each machine actually has
 * the checkpoint on its own disk. Layers are read locally by each node, so a
 * machine without the model can be given layers and will refuse them.
 *
 * `POST { action: 'send' }` asks the machines missing it to download it.
 * `POST { assignments }` hands the coordinator a placement and warms it.
 *
 * The solver at /api/cudawebdc/load remains the default and the right one
 * nearly always. This exists for when it is not: a machine on a slow link, a
 * card wanted for something else, a node being kept clear on purpose.
 */

import { ensureGateway, GATEWAY_URL } from '@/lib/cudawebdc/gateway';
import { blockHealth, ensureBlockServer } from '@/lib/cudawebdc/blockServer';
import { modelRoots, resolveModelPath } from '@/lib/cudawebdc/modelPaths';
import { coordinatorUrl } from '@/lib/messaging/peers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

async function clusterNodes() {
  try {
    const res = await fetch(`${coordinatorUrl()}/v1/nodes`, {
      signal: AbortSignal.timeout(5000),
      cache: 'no-store'
    });
    if (!res.ok) return { nodes: [], error: `coordinator returned ${res.status}` };
    return { nodes: (await res.json()).nodes || [], error: null };
  } catch (err) {
    return { nodes: [], error: err.message };
  }
}

/** Does this machine already hold the checkpoint? Asked of the machine itself. */
async function hasModel(node, modelId) {
  if (node.isSelf) return Boolean(resolveModelPath(modelId, null));
  if (!node.dataAddress) return null;
  try {
    const res = await fetch(
      `http://${node.dataAddress}/api/cudawebdc/v1/blocks/has?model=${encodeURIComponent(modelId)}`,
      { signal: AbortSignal.timeout(8000), cache: 'no-store' }
    );
    if (!res.ok) return null;
    return Boolean((await res.json()).has);
  } catch (_) {
    return null;
  }
}

/**
 * Can this machine actually take layers right now?
 *
 * Asked of the machine itself, over the same path the activations will travel,
 * and reported as one of several named states rather than a boolean. They need
 * different responses from whoever is placing the model - wait, look at that
 * machine's runtime, look at its firewall, or go ahead - and collapsing them
 * into "not answering" is what made this failure so hard to act on.
 */
async function blockServerState(node) {
  if (node.isSelf) {
    const health = await blockHealth();
    if (health.answering && health.error) return { state: 'broken', detail: health.error };
    if (health.answering) {
      return health.ready
        ? { state: 'ready', detail: health.device || null }
        : { state: 'starting', detail: health.stage };
    }
    // Not answering on THIS machine is worth one second to resolve: starting
    // it is something this process can actually do.
    const nudged = await ensureBlockServer({ waitMs: 0, needRuntime: true });
    return { state: nudged.ok ? 'ready' : nudged.state, detail: nudged.reason || null };
  }

  if (!node.dataAddress) return { state: 'unreachable', detail: 'no address published' };

  try {
    const res = await fetch(`http://${node.dataAddress}/api/cudawebdc/v1/blocks/health`, {
      signal: AbortSignal.timeout(15000),
      cache: 'no-store'
    });
    const payload = await res.json().catch(() => ({}));
    if (!res.ok) {
      // The proxy on that machine answers 503 carrying its own reading of why,
      // which is more specific than anything that can be inferred from here.
      return { state: payload.state || 'down', detail: payload.error || `HTTP ${res.status}` };
    }
    if (payload.error) return { state: 'broken', detail: payload.error };
    return payload.ready === false
      ? { state: 'starting', detail: payload.stage || 'starting' }
      : { state: 'ready', detail: payload.device || null };
  } catch (err) {
    // That machine's app is not reachable on 1717 at all, which is a different
    // problem from its worker being cold.
    return { state: 'unreachable', detail: err.message };
  }
}

function describe(modelId) {
  const modelPath = resolveModelPath(modelId, null);
  if (!modelPath) return { shape: null, modelPath: null };
  return { modelPath };
}

export async function GET(request) {
  const modelId = new URL(request.url).searchParams.get('model');
  if (!modelId) {
    return NextResponse.json({ error: 'a model is required' }, { status: 400 });
  }

  const { modelPath } = describe(modelId);
  let shape = null;
  let shapeError = null;
  if (modelPath) {
    try {
      const mod = await import('@/lib/cudawebdc/modelShape.js');
      const { describeModel } = mod.default || mod;
      shape = describeModel(modelPath);
    } catch (err) {
      shapeError = err.message;
    }
  } else {
    shapeError =
      `${modelId} is not on this machine, so its layer count cannot be read. ` +
      `Looked in: ${modelRoots().join(', ')}.`;
  }

  const { nodes, error } = await clusterNodes();
  // Engine-only machines (an Apple Mac through alphaweb) serve whole models
  // and have no block server, so they are not offered layers here - and are
  // not probed for a checkpoint they would never load.
  const detailed = await Promise.all(
    nodes.filter(canHoldSpans).map(async (node) => ({
      id: node.id,
      hostname: node.hostname,
      connected: Boolean(node.connected),
      isSelf: Boolean(node.isSelf),
      dataAddress: node.dataAddress || null,
      vramTotal: node.vramTotal || 0,
      ramTotal: node.ramTotal || 0,
      spans: node.spans || [],
      // null means "could not ask" - a machine that is off is not the same as
      // one that answered and does not have it, and they need different fixes.
      hasModel: await hasModel(node, modelId),
      // Having the checkpoint is only half of being able to hold layers. The
      // other half is a worker that is up and past its torch import, and that
      // was invisible here until it failed mid-placement.
      blockServer: await blockServerState(node)
    }))
  );

  return NextResponse.json({
    model: modelId,
    modelShape: shape,
    shapeError,
    coordinator: coordinatorUrl(),
    coordinatorError: error,
    nodes: detailed
  });
}

export async function POST(request) {
  const body = await request.json().catch(() => ({}));
  const modelId = String(body.model || '').trim();
  if (!modelId) {
    return NextResponse.json({ error: 'a model is required' }, { status: 400 });
  }

  if (body.action === 'send') return sendToNodes(modelId, body.nodeIds);
  return place(modelId, body);
}

/** Ask the machines that do not have the checkpoint to fetch it. */
async function sendToNodes(modelId, nodeIds) {
  const { nodes, error } = await clusterNodes();
  if (error) {
    return NextResponse.json({ error: `coordinator unreachable: ${error}` }, { status: 503 });
  }

  const wanted = Array.isArray(nodeIds) && nodeIds.length
    ? nodes.filter((n) => nodeIds.includes(n.id))
    : nodes;

  const results = await Promise.all(
    wanted.map(async (node) => {
      // This machine downloads through its own route; there is no hop.
      const base = node.isSelf ? '' : node.dataAddress ? `http://${node.dataAddress}` : null;
      if (base === null) {
        return { node: node.hostname, ok: false, reason: 'no address published for that machine' };
      }
      try {
        const res = await fetch(`${base}/api/cudawebdc/models/request`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ modelId }),
          signal: AbortSignal.timeout(30000)
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) return { node: node.hostname, ok: false, reason: data.error || `HTTP ${res.status}` };
        return { node: node.hostname, ok: true, status: data.status || 'queued' };
      } catch (err) {
        return { node: node.hostname, ok: false, reason: err.message };
      }
    })
  );

  return NextResponse.json({
    model: modelId,
    started: results.filter((r) => r.ok).length,
    results
  });
}

/**
 * Refuse, by name, before anything is recorded - or null if all is well.
 *
 * WHAT IS AND IS NOT WORTH REFUSING FOR
 * -------------------------------------
 * Only the states that WAITING WILL NOT FIX. A machine whose worker is cold or
 * still importing torch is fine: the load hop through
 * /api/cudawebdc/v1/blocks/load starts it and waits for it, which is where
 * that wait belongs. Refusing there too would just move a one-minute wait into
 * an error message and make somebody press the button again.
 *
 * What is refused is a machine that cannot be reached at all, one whose Python
 * runtime failed to build, and one that is still installing packages - none of
 * which resolve inside a placement, and all of which need a person to go and
 * do something specific and different.
 */
const CANNOT_WAIT_FOR = new Set(['unreachable', 'broken', 'no-runtime', 'unavailable', 'unknown']);

async function preflight(assignments) {
  const { nodes, error } = await clusterNodes();
  if (error) {
    return NextResponse.json(
      { error: `The coordinator is not answering (${error}), so the placement cannot be checked.` },
      { status: 503 }
    );
  }

  const byId = new Map(nodes.map((node) => [node.id, node]));
  const targets = [...new Set(assignments.map((a) => String(a.nodeId)))];

  const checks = await Promise.all(
    targets.map(async (nodeId) => {
      const node = byId.get(nodeId);
      if (!node) {
        return {
          nodeId,
          hostname: nodeId,
          state: 'unknown',
          detail: 'not a machine this coordinator knows about'
        };
      }
      return { nodeId, hostname: node.hostname, ...(await blockServerState(node)) };
    })
  );

  const blocked = checks.filter((c) => CANNOT_WAIT_FOR.has(c.state));
  if (!blocked.length) return null;

  const sentences = blocked.map((c) => {
    switch (c.state) {
      case 'broken':
      case 'no-runtime':
      case 'unavailable':
        // These already read as a sentence about a machine; they come back
        // from ensureBlockServer written to follow a name.
        return `${c.hostname}: ${c.detail}`;
      case 'unreachable':
        return `${c.hostname} could not be reached on port 1717, which is where a model's ` +
          `activations arrive (${c.detail}). It is in the cluster, so the machine is running ` +
          'and on the network - the port itself is refusing, which is almost always Windows ' +
          'Firewall: allow cudaweb.exe through for all networks on that machine.';
      default:
        return `${c.hostname} cannot take layers: ${c.detail || c.state}.`;
    }
  });

  return NextResponse.json(
    {
      error:
        'The placement was not applied, because ' +
        (blocked.length === 1 ? 'one machine' : `${blocked.length} machines`) +
        ' could not take their layers. ' +
        sentences.join(' '),
      blockedNodes: blocked
    },
    { status: 503 }
  );
}

/** Hand the coordinator a placement somebody decided, then warm it. */
async function place(modelId, body) {
  const assignments = Array.isArray(body.assignments) ? body.assignments : [];
  if (!assignments.length) {
    return NextResponse.json(
      { error: 'assignments are required: one {nodeId, start, end} per span' },
      { status: 400 }
    );
  }

  const modelPath = resolveModelPath(modelId, body.modelPath);
  if (!modelPath) {
    return NextResponse.json(
      {
        error:
          `${modelId} has to be on this machine to be placed - its layer count and layer ` +
          `size are read from the checkpoint. Looked in: ${modelRoots().join(', ')}.`
      },
      { status: 404 }
    );
  }

  let shape;
  try {
    const mod = await import('@/lib/cudawebdc/modelShape.js');
    const { describeModel } = mod.default || mod;
    shape = describeModel(modelPath);
  } catch (err) {
    return NextResponse.json({ error: `Could not read the model: ${err.message}` }, { status: 400 });
  }

  // Every machine being given layers has to be able to take them, BEFORE the
  // coordinator records anything.
  //
  // The order used to be: record the placement, then warm it. A machine that
  // could never have taken its span therefore left the cluster holding a plan
  // nobody was executing, and the failure arrived as an error about the model
  // rather than about the machine. One round trip per node buys the machine's
  // name and what is actually wrong with it, before anything is committed.
  const readiness = await preflight(assignments);
  if (readiness) return readiness;

  let placement;
  try {
    const res = await fetch(`${coordinatorUrl()}/v1/models/place`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: modelId,
        layers: shape.layers,
        bytesPerLayer: shape.bytesPerLayer,
        assignments
      }),
      signal: AbortSignal.timeout(60000)
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      // The coordinator explains a refusal in terms of the layers themselves -
      // which ones nobody was given - so its words pass through intact.
      return NextResponse.json(
        { error: data.error || `The coordinator refused the placement (HTTP ${res.status})`, modelShape: shape },
        { status: res.status }
      );
    }
    placement = data;
  } catch (err) {
    return NextResponse.json(
      { error: `coordinator unreachable at ${coordinatorUrl()}: ${err.message}` },
      { status: 503 }
    );
  }

  const gateway = await ensureGateway();
  if (!gateway.ok) {
    return NextResponse.json(
      { ...placement, modelShape: shape, warmError: gateway.reason },
      { status: 503 }
    );
  }

  // Reading the weights onto the cards, exactly as the solver path does. A
  // placement that has not been warmed is a plan, not a loaded model.
  let warm = null;
  try {
    const preload = await fetch(`${GATEWAY_URL}/v1/preload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ coordinator: coordinatorUrl() }),
      signal: AbortSignal.timeout(1800000)
    });
    warm = await preload.json().catch(() => null);
    if (!preload.ok) {
      return NextResponse.json(
        {
          ...placement,
          modelShape: shape,
          error: warm?.error?.message || `The cluster could not load ${modelId} (HTTP ${preload.status})`
        },
        { status: preload.status }
      );
    }
  } catch (err) {
    return NextResponse.json(
      { ...placement, modelShape: shape, error: `The gateway stopped answering: ${err.message}` },
      { status: 503 }
    );
  }

  return NextResponse.json({ ...placement, modelShape: shape, warm });
}
