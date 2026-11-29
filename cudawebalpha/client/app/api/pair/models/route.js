import { NextResponse } from 'next/server';

import relayCore from '@/lib/pair/relay-core';
import relayLib from '@/lib/pair/relay';
import localCaller from '@/lib/utils/local-caller';

/**
 * Models reachable through NVIDIA PAIR, shaped as chat model entries.
 *
 * The chat picker (Trained Models) only knew about Ollama on this machine and
 * the Local HF worker, so models offered by paired machines - e.g. an alphaweb
 * Mac serving its MLX models through PAIR - were never selectable. This lists
 * them from both PAIR paths the app already speaks:
 *
 *   router  PAIR's OpenAI facade on this machine (provider 'pair'), which
 *           reaches paired machines on the same network
 *   relay   machines on other networks through the PAIR relay (provider
 *           'pair-relay', docs/PAIR_RELAY.md), pinned as "model@machine"
 *
 * Without PAIR installed both return nothing quickly; this never errors.
 * This machine only: the relay list describes another network's machines.
 */

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const relay = relayCore.default || relayCore;
const { pairDir } = relayLib.default || relayLib;
const { fromThisMachine } = localCaller.default || localCaller;

const ROUTER_ENDPOINT = (process.env.PAIR_ROUTER_OPENAI_URL || 'http://127.0.0.1:1234/v1/').replace(/\/?$/, '/');
const TIMEOUT_MS = 2500;

async function routerModels() {
  try {
    const res = await fetch(`${ROUTER_ENDPOINT}models`, { cache: 'no-store', signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) return [];
    const json = await res.json();
    return (Array.isArray(json?.data) ? json.data : [])
      .filter(m => m?.id)
      .map(m => ({
        id: `pair:${m.id}`,
        modelId: m.id,
        modelName: m.id,
        providerId: 'pair',
        providerName: 'NVIDIA PAIR',
        endpoint: ROUTER_ENDPOINT,
        machine: typeof m.owned_by === 'string' && m.owned_by !== 'system' ? m.owned_by : null,
        source: 'router'
      }));
  } catch (_) {
    return [];
  }
}

async function relayModels(origin) {
  try {
    const offers = await relay.remoteModels(pairDir());
    const endpoint = `${origin}/api/pair-relay/local/v1/`;
    return offers.map(offer => {
      const pinned = `${offer.name}@${offer.peerName}`;
      return {
        id: `pair-relay:${pinned}`,
        modelId: pinned,
        modelName: offer.name,
        providerId: 'pair-relay',
        providerName: 'NVIDIA PAIR (other networks)',
        endpoint,
        machine: offer.peerName,
        app: offer.app,
        source: 'relay'
      };
    });
  } catch (_) {
    return [];
  }
}

export async function GET(request) {
  if (!fromThisMachine(request)) {
    return NextResponse.json({ error: 'Only this machine can list its PAIR models.' }, { status: 403 });
  }
  // The relay endpoint is this app's own server; use the port it is actually on
  // (1717 packaged, something else in development) rather than a fixed one.
  const origin = new URL(request.url).origin.replace('localhost', '127.0.0.1');
  const [router, relayed] = await Promise.all([routerModels(), relayModels(origin)]);
  const models = [...router, ...relayed].map(m => ({ ...m, type: 'text', apiKey: '', status: 1, isTrained: false, fromPair: true }));
  return NextResponse.json({ models });
}
