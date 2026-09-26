import { NextResponse } from 'next/server';

/**
 * Load a LinkdOut server's model across the machines in that server.
 *
 * WHY THIS EXISTS
 * ---------------
 * Creating a LinkdOut server records which model it runs. It does not put that
 * model anywhere. So the server looked ready - it had a model id, members, and
 * an address - and the first thing anyone asked of it ("Evaluate & share")
 * failed, because no layers had been placed on any machine and the gateway had
 * nothing to walk.
 *
 * The mechanism is cudawebDC's, unchanged: measure the checkpoint, ask a
 * coordinator to divide its layers across the nodes it knows, then have the
 * local gateway read the weights in. The ONE difference is which coordinator
 * is asked - this server's, at the address its host published, rather than the
 * one this machine belongs to. That difference is the whole distinction
 * between the two tabs: cudawebDC pools machines inside one organization,
 * LinkdOut pools them across organizations, and the placement arithmetic does
 * not care which.
 */

import { ensureGateway, GATEWAY_URL } from '@/lib/cudawebdc/gateway';
import { modelRoots, resolveModelPath } from '@/lib/cudawebdc/modelPaths';
import { LINKDOUT_API, tokenFrom } from '@/lib/linkdout/client';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** The coordinator of a LinkdOut server: its published address, port 31330. */
function coordinatorFor(server) {
  const host = String(server?.overlay_address || '').split(':')[0];
  return host ? `http://${host}:31330` : null;
}

async function serverFor(token, serverId) {
  const res = await fetch(`${LINKDOUT_API}/linkdout/servers/${serverId}`, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(15000)
  });
  if (!res.ok) return null;
  return res.json();
}

export async function POST(request) {
  const token = tokenFrom(request);
  if (!token) {
    return NextResponse.json({ error: 'Sign in to use LinkdOut' }, { status: 401 });
  }

  const body = await request.json().catch(() => ({}));
  const serverId = Number(body.serverId);
  if (!Number.isInteger(serverId) || serverId <= 0) {
    return NextResponse.json({ error: 'A serverId is required' }, { status: 400 });
  }

  // Placement is measured from a checkpoint on the machine doing it and handed
  // to that server's coordinator. Both of those are the host's, not this
  // machine's, so this runs there.
  if (body.host) {
    return NextResponse.json(
      {
        error:
          'A server\u2019s model is loaded from the machine hosting it, where the ' +
          'checkpoint is measured and its coordinator lives. Ask an admin on that ' +
          'machine to load it.'
      },
      { status: 409 }
    );
  }

  const server = await serverFor(token, serverId);
  if (!server) {
    return NextResponse.json({ error: 'No such server, or you are not in it' }, { status: 404 });
  }
  if (!server.model_id) {
    return NextResponse.json(
      {
        error:
          `${server.name} has no model set, so there is nothing to load. ` +
          'Its admin chooses one when creating it.'
      },
      { status: 409 }
    );
  }

  const coordinator = coordinatorFor(server);
  if (!coordinator) {
    return NextResponse.json(
      {
        error:
          `${server.name} has not published an address, so its machines cannot be reached. ` +
          'Its host needs to open the cudawebDC tab on the machine running it.'
      },
      { status: 503 }
    );
  }

  // The checkpoint has to be on THIS machine to be measured: layer count and
  // per-layer size come out of its own headers, and a coordinator will not
  // divide a model it has no dimensions for.
  const modelPath = resolveModelPath(server.model_id, body.modelPath);
  if (!modelPath) {
    return NextResponse.json(
      {
        error:
          `${server.model_id} is not on this machine, so its layers cannot be measured. ` +
          `Download it first - joining the server queues that. Looked in: ${modelRoots().join(', ')}.`,
        searched: modelRoots()
      },
      { status: 404 }
    );
  }

  let shape;
  try {
    const shapeModule = await import('@/lib/cudawebdc/modelShape.js');
    const { describeModel } = shapeModule.default || shapeModule;
    shape = describeModel(modelPath);
  } catch (err) {
    return NextResponse.json({ error: `Could not read the model: ${err.message}` }, { status: 400 });
  }

  let placement;
  try {
    const res = await fetch(`${coordinator}/v1/models/load`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: server.model_id,
        layers: shape.layers,
        bytesPerLayer: shape.bytesPerLayer,
        replication: Number(body.replication) || 1,
        // Same trade cudawebDC makes per node: layers that do not fit in a
        // card's VRAM may sit in that machine's system RAM rather than
        // failing the placement outright.
        allowCpuOffload: body.offload?.mode !== 'gpu',
        offload: body.offload || null
      }),
      signal: AbortSignal.timeout(120000)
    });
    if (!res.ok) {
      // The coordinator's refusals carry their arithmetic - what the model
      // needs against what the machines offer - so they pass through intact.
      const detail = await res.json().catch(() => null);
      return NextResponse.json(
        {
          error: detail?.error || `${server.name} refused the placement (HTTP ${res.status})`,
          modelShape: shape
        },
        { status: res.status }
      );
    }
    placement = await res.json();
  } catch (err) {
    return NextResponse.json(
      {
        error:
          `${server.name}'s coordinator is not answering at ${coordinator} (${err.message}). ` +
          'The machine hosting the server has to be running cudaweb, and reachable from here.'
      },
      { status: 503 }
    );
  }

  const gateway = await ensureGateway();
  if (!gateway.ok) {
    return NextResponse.json(
      {
        error: `${server.model_id} was placed across ${server.name}, but ${gateway.reason}`,
        placement: 'assigned',
        byNode: placement.byNode,
        modelShape: shape
      },
      { status: 503 }
    );
  }

  // Reading the weights onto the cards, pointed at THIS server's coordinator.
  // Done here rather than at the first message so the wait happens where
  // somebody just pressed a button and expects one.
  let warm = null;
  try {
    const preload = await fetch(`${GATEWAY_URL}/v1/preload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ coordinator }),
      signal: AbortSignal.timeout(1800000)
    });
    warm = await preload.json().catch(() => null);
    if (!preload.ok) {
      return NextResponse.json(
        {
          error:
            warm?.error?.message ||
            `${server.name} could not load ${server.model_id} (HTTP ${preload.status})`,
          placement: 'assigned',
          byNode: placement.byNode,
          modelShape: shape
        },
        { status: preload.status }
      );
    }
  } catch (err) {
    return NextResponse.json(
      {
        error: `${server.model_id} was placed, but the gateway stopped answering (${err.message}).`,
        placement: 'assigned',
        byNode: placement.byNode,
        modelShape: shape
      },
      { status: 503 }
    );
  }

  return NextResponse.json({
    ...placement,
    server: { id: server.id, name: server.name, model_id: server.model_id },
    coordinator,
    modelShape: shape,
    warm
  });
}
