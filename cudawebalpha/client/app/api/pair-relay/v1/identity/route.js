import relayCore from '@/lib/pair/relay-core';
import relayLib from '@/lib/pair/relay';

/**
 * PAIR relay identity (public, secret-free): tells a PAIR member on another
 * network that this machine runs the relay. See docs/PAIR_RELAY.md.
 */
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const relay = relayCore.default || relayCore;
const { pairDir } = relayLib.default || relayLib;

export async function GET() {
  return Response.json(relay.identityBody(pairDir(), 'cudaweb'));
}
