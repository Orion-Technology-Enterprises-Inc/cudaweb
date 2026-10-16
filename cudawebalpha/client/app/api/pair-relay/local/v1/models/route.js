import relayCore from '@/lib/pair/relay-core';
import relayLib from '@/lib/pair/relay';
import localCaller from '@/lib/utils/local-caller';

/**
 * The "NVIDIA PAIR (other networks)" provider's model list: Ollama models on
 * PAIR machines on other networks (e.g. over Tailscale) that run alphaweb or
 * cudaweb, minus those this machine's PAIR already reaches. Each model is listed
 * plain and as "model@machine" to pin one machine.
 *
 * This machine only: it lists another network's machines.
 */
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const relay = relayCore.default || relayCore;
const { pairDir } = relayLib.default || relayLib;
const { fromThisMachine } = localCaller.default || localCaller;

export async function GET(request) {
  if (!fromThisMachine(request)) {
    return Response.json({ error: { message: 'Only this machine can list relayed models.' } }, { status: 403 });
  }
  const offers = await relay.remoteModels(pairDir());
  const data = [];
  const seen = new Set();
  for (const offer of offers) {
    if (!seen.has(offer.name)) {
      seen.add(offer.name);
      data.push({ id: offer.name, object: 'model', owned_by: offer.peerName });
    }
    data.push({ id: `${offer.name}@${offer.peerName}`, object: 'model', owned_by: offer.peerName });
  }
  return Response.json({ object: 'list', data });
}
