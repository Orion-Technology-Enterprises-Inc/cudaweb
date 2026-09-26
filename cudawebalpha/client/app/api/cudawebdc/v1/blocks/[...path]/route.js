import { NextResponse } from 'next/server';

/**
 * This machine's block server, reachable from the rest of the cluster.
 *
 * The gateway on whichever machine is running a model sends hidden states to
 * every node holding layers of it. That traffic has to arrive somewhere, and
 * the somewhere cannot be the Python worker directly: Windows Firewall permits
 * inbound connections per PROGRAM, and the permission a user has already
 * granted is for cudaweb.exe. python.exe has none, so a worker listening on
 * the network has its SYNs dropped on any connection Windows has classified
 * Public - the exact failure that cost the coordinator its LAN reachability,
 * found the hard way on real hardware (see electron/modules/coordinator-proxy.js).
 *
 * So the worker binds loopback and this route is the LAN surface. It is served
 * by the app's own HTTP server on the port peers already use, inside the
 * program Windows already trusts. No new port, no new rule, no elevation, and
 * python.exe is never exposed to the network.
 *
 * Bodies are raw tensors - little-endian floats with shape and dtype in
 * headers - so they pass through as bytes. Parsing them here would cost more
 * than the hop itself.
 */

import { blockServerUrl, ensureBlockServer } from '@/lib/cudawebdc/blockServer';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Everything the worker needs to know about the tensor it is being handed.
const FORWARDED = [
  'content-type',
  'x-model-id',
  'x-block-start',
  'x-block-end',
  'x-session-id',
  'x-tensor-shape',
  'x-tensor-dtype',
  'x-tensor-wire-dtype',
  'authorization'
];

const RETURNED = [
  'content-type',
  'x-tensor-shape',
  'x-tensor-dtype',
  'x-tensor-wire-dtype'
];

/**
 * Paths this route is willing to reach on the worker.
 *
 * An allowlist rather than blind forwarding: this endpoint is open to the
 * local network by design, and it must be able to reach exactly the block
 * protocol and nothing else on the loopback port.
 */
const ALLOWED = new Set(['forward', 'load', 'unload', 'health', 'has', 'session/close']);

/**
 * Which actions are worth waiting for the worker to warm up, and which are not.
 *
 * `load` is the one that matters: it is another machine's gateway asking this
 * one to take its share of a model, once, at the start. If the worker here is
 * still importing torch, the right answer is to wait - the alternative is the
 * placement failing at the exact moment it was supposed to succeed, which is
 * the whole bug.
 *
 * `has` only reads a directory listing, so it waits for the worker to be
 * ANSWERING but not for the runtime behind it. `forward` deliberately waits
 * for nothing: it runs per token, inside a generation, and a worker that has
 * gone away mid-conversation is a failure to report immediately rather than a
 * cold start to sit through. `health` waits for nothing either, for a
 * different reason - its job is to REPORT the state, and a health check that
 * blocks until the state is good cannot report a bad one.
 */
const WARM_UP = {
  load: { waitMs: 180000, needRuntime: true },
  has: { waitMs: 45000, needRuntime: false }
};

async function proxy(request, action, method) {
  if (!ALLOWED.has(action)) {
    return NextResponse.json({ error: `no such block action: ${action}` }, { status: 404 });
  }

  const WORKER = blockServerUrl();

  // Start it, or wait for it, before reporting it missing.
  //
  // This route is how the REST OF THE CLUSTER reaches this machine's worker,
  // and it used to forward blindly: a worker that had not finished starting
  // produced "fetch failed", which the asking machine relayed as "the block
  // server on this machine is not answering" about a machine that was
  // perfectly healthy and forty seconds from ready. The supervisor in
  // electron/modules/swarm.js would have started it on its next tick anyway -
  // this just does not make a placement fail while waiting for a timer.
  const warmUp = WARM_UP[action];
  if (warmUp) {
    const ready = await ensureBlockServer(warmUp);
    if (!ready.ok) {
      return NextResponse.json(
        {
          error: `The block server on this machine could not take the request: ${ready.reason}`,
          state: ready.state,
          blockServer: ready.health
        },
        { status: 503 }
      );
    }
  }

  const headers = {};
  for (const name of FORWARDED) {
    const value = request.headers.get(name);
    if (value) headers[name] = value;
  }

  const body = method === 'POST' ? Buffer.from(await request.arrayBuffer()) : undefined;

  // The query string is part of the request for `has?model=...`; dropping it
  // would turn a specific question into a 400.
  const query = new URL(request.url).search || '';

  let upstream;
  try {
    upstream = await fetch(`${WORKER}/v1/blocks/${action}${query}`, {
      method,
      headers,
      body,
      // Loading a span reads gigabytes off disk and onto a card. A minute is
      // not enough; a request that gives up mid-load leaves the worker doing
      // the work anyway and the caller believing the node is broken.
      signal: AbortSignal.timeout(action === 'load' ? 900000 : 300000)
    });
  } catch (err) {
    // Reached for the actions that deliberately do not wait: a forward inside
    // a generation, a session close, and health.
    //
    // "Not answering" alone has already cost hours, because it is the same
    // sentence whether the process is missing, still starting, or running with
    // a runtime that never built. So the worker is STARTED here - waiting for
    // nothing, which takes about a second - purely to find out which of those
    // it is, and the answer goes back as a state the caller can branch on
    // rather than a sentence it has to read.
    const nudged = await ensureBlockServer({ waitMs: 0, needRuntime: true }).catch(() => null);
    return NextResponse.json(
      {
        error: nudged?.reason
          ? `The block server on this machine is not answering: ${nudged.reason}`
          : `The block server on this machine is not answering (${WORKER}: ${err.message}).`,
        state: nudged?.state || 'down',
        blockServer: nudged?.health || null
      },
      { status: 503 }
    );
  }

  const responseHeaders = {};
  for (const name of RETURNED) {
    const value = upstream.headers.get(name);
    if (value) responseHeaders[name] = value;
  }

  return new NextResponse(upstream.body, {
    status: upstream.status,
    headers: responseHeaders
  });
}

/** "session/close" arrives as two segments, so the path is joined back up. */
async function actionFrom(params) {
  const { path } = await params;
  return (Array.isArray(path) ? path : [path]).filter(Boolean).join('/');
}

export async function POST(request, { params }) {
  return proxy(request, await actionFrom(params), 'POST');
}

export async function GET(request, { params }) {
  return proxy(request, await actionFrom(params), 'GET');
}
