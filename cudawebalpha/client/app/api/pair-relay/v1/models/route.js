import relayCore from '@/lib/pair/relay-core';
import relayLib from '@/lib/pair/relay';

/**
 * PAIR relay: this machine's PAIR router model list, for a request signed by a
 * member of the same PAIR cluster. See docs/PAIR_RELAY.md.
 */
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const relay = relayCore.default || relayCore;
const { pairDir } = relayLib.default || relayLib;
const guard = relay.createReplayGuard();

export async function GET(request) {
  return relay.handleModels(pairDir(), request, guard);
}
