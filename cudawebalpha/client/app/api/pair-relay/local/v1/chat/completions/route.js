import relayCore from '@/lib/pair/relay-core';
import relayLib from '@/lib/pair/relay';
import localCaller from '@/lib/utils/local-caller';

/**
 * The "NVIDIA PAIR (other networks)" provider's chat endpoint (OpenAI shape).
 * "model" goes to the first PAIR machine on another network offering it;
 * "model@machine" to that machine. The request is signed with this machine's
 * PAIR key and streamed back from that machine's PAIR router.
 *
 * This machine only: it spends this machine's PAIR identity.
 */
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const relay = relayCore.default || relayCore;
const { pairDir, resolveRequest } = relayLib.default || relayLib;
const { fromThisMachine } = localCaller.default || localCaller;

function fail(status, message) {
  return Response.json({ error: { message, type: 'pair_relay' } }, { status });
}

export async function POST(request) {
  if (!fromThisMachine(request)) return fail(403, 'Only this machine can use the PAIR relay.');
  let body;
  try {
    body = await request.json();
  } catch (_) {
    return fail(400, 'The request body must be JSON.');
  }
  const target = await resolveRequest(body?.model);
  if (!target) {
    return fail(404, `No PAIR machine on another network offers ${body?.model || 'that model'} right now.`);
  }
  let upstream;
  try {
    upstream = await relay.relayChat(pairDir(), target.peer, JSON.stringify({ ...body, model: target.model }), request.signal);
  } catch (err) {
    return fail(502, `Couldn't reach ${target.peer.name} over the network: ${err.message}`);
  }
  return new Response(upstream.body, {
    status: upstream.status,
    headers: {
      'Content-Type': upstream.headers.get('content-type') || 'application/json',
      'Cache-Control': 'no-cache',
      'X-Pair-Relay-Machine': target.peer.name
    }
  });
}
