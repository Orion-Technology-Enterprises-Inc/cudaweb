import { NextResponse } from 'next/server';

import { addressCandidates } from '@/lib/network/overlay';
import { DEFAULT_NETWORK_MODE, networkMode } from '@/lib/network/modes';
import pair from '@/lib/pair/pair';
import localCaller from '@/lib/utils/local-caller';

/**
 * The organization's connection mode: PAIR, PAIR + Tailscale, or Tailscale only.
 *
 *   GET            the mode, plus what this machine has for each: NVIDIA PAIR
 *                  and its local network address, and a Tailscale address
 *   POST {mode}    set it on this machine's coordinator (this machine only)
 *
 * The coordinator holds the mode and hands it to every node on each
 * heartbeat; see lib/network/modes.js.
 */

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const COORDINATOR = 'http://127.0.0.1:31330';
const { pairStatus } = pair.default || pair;
const { fromThisMachine } = localCaller.default || localCaller;

async function currentMode() {
  try {
    const res = await fetch(`${COORDINATOR}/v1/network`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(1500)
    });
    const body = await res.json().catch(() => ({}));
    return { mode: (res.ok && body.mode) || DEFAULT_NETWORK_MODE, coordinator: res.ok };
  } catch {
    return { mode: DEFAULT_NETWORK_MODE, coordinator: false };
  }
}

export async function GET() {
  const [{ mode, coordinator }, pairInfo] = await Promise.all([currentMode(), pairStatus()]);
  const real = addressCandidates().filter(c => !c.virtual);
  const lan = real.find(c => c.kind === 'lan');
  const overlay = real.find(c => c.kind === 'overlay');
  return NextResponse.json({
    mode,
    coordinator,
    lan: lan ? { address: lan.address, interface: lan.interface } : null,
    tailscale: overlay ? { address: overlay.address, interface: overlay.interface } : null,
    pair: {
      installed: pairInfo.installed,
      running: pairInfo.running,
      // Ready = PAIR's Ollama answering. LM Studio is not needed.
      ready: pairInfo.ready,
      ollamaUrl: pairInfo.ollama.url,
      cluster: pairInfo.cluster,
      registered: pairInfo.cudawebEngine.registered
    }
  });
}

export async function POST(request) {
  if (!fromThisMachine(request)) {
    return NextResponse.json({ error: 'Only this machine can change its connection mode.' }, { status: 403 });
  }
  const { mode } = await request.json().catch(() => ({}));
  if (!networkMode(mode)) {
    return NextResponse.json({ error: 'mode must be pair, pair-tailscale or tailscale' }, { status: 400 });
  }
  const token = process.env.CUDAWEBDC_ADMIN_TOKEN || '';
  if (!token) {
    return NextResponse.json({ error: 'The coordinator on this machine has not started yet.' }, { status: 503 });
  }
  try {
    const res = await fetch(`${COORDINATOR}/v1/network`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode }),
      signal: AbortSignal.timeout(5000)
    });
    const body = await res.json().catch(() => ({}));
    return NextResponse.json(body, { status: res.status });
  } catch (err) {
    return NextResponse.json(
      { error: `The coordinator on this machine is not reachable: ${err.message}` },
      { status: 503 }
    );
  }
}
