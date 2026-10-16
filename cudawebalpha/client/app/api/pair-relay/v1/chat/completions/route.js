import relayCore from '@/lib/pair/relay-core';
import relayLib from '@/lib/pair/relay';

/**
 * PAIR relay: a chat completion from a member of the same PAIR cluster on
 * another network, forwarded to this machine's own PAIR router and streamed
 * back. The request must be signed with that member's PAIR key.
 * See docs/PAIR_RELAY.md.
 */
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const relay = relayCore.default || relayCore;
const { pairDir } = relayLib.default || relayLib;
const guard = relay.createReplayGuard();

export async function POST(request) {
  return relay.handleChat(pairDir(), request, guard);
}
