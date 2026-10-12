import { coordinatorUrl } from '@/lib/messaging/peers';

/**
 * Engine nodes: machines in the organization that serve whole models.
 *
 * Today that means an Apple M4+ Mac running alphaweb, answering with MLX (or
 * its own Ollama). It is the same idea as NVIDIA PAIR routing a request to the
 * machine that has the model, with two differences: it works over Tailscale as
 * well as the local network, and it is reached through cudaweb's one endpoint,
 * so every API Manager client - and NVIDIA PAIR, through the engine adapter -
 * can use a Mac's model without knowing a Mac is involved.
 *
 * An engine node holds no layers. It has no block server, so placement leaves
 * it out (canHoldSpans) and requests for its models are proxied whole.
 *
 * THE ENGINE KEY
 * --------------
 * Engine routes are reached over the network, so they need a credential. The
 * coordinator mints one key per organization (cudawebDC engine_access.py) and
 * hands it to approved nodes on every heartbeat; the admin's own machine reads
 * it with the admin token. The Mac accepts a call only with the current key AND
 * from a path the organization's connection mode allows - its LAN for PAIR,
 * Tailscale for Tailscale, either for PAIR + Tailscale. Both rotate together:
 * changing the mode, or revoking, pausing or forgetting a machine, issues a new
 * key, and a machine no longer in the organization never receives it.
 *
 * Contract: engineering overview/19 Apple silicon and alphaweb.txt
 */

const ACCESS = '__cudawebdcEngineAccess';
const IN_FLIGHT = '__cudawebdcEngineInFlight';

// How long the admin machine trusts a key it read from its own coordinator.
// Short, because a rotation must reach this machine's requests within about a
// heartbeat, the same as it reaches every member.
const ADMIN_ACCESS_TTL_MS = 5000;

// Separates a model from the machine a request is pinned to:
// "qwen3-30b-a3b@studio-mac". Model ids may not contain it (the coordinator
// refuses them), so the split is unambiguous.
const PIN = '@';

export { canHoldSpans } from './engineNodes';

/**
 * Record what the last heartbeat reply said about engine access.
 *
 * undefined (an older coordinator, which never sends it) changes nothing; null
 * (this machine is pending, paused or down) withdraws it.
 */
export function rememberEngineAccess(access) {
  if (access === undefined) return;
  if (access && access.key) {
    globalThis[ACCESS] = { key: access.key, mode: access.mode || null, at: Date.now(), source: 'heartbeat' };
  } else if (globalThis[ACCESS]?.source === 'heartbeat') {
    globalThis[ACCESS] = null;
  }
}

/** The key and mode this machine calls engine nodes with, or null. */
export async function engineAccess() {
  const held = globalThis[ACCESS] || null;
  if (held?.source === 'heartbeat') return held;
  if (held?.source === 'admin' && Date.now() - held.at < ADMIN_ACCESS_TTL_MS) return held;

  // The admin's machine does not heartbeat to itself; it asks its coordinator.
  const adminToken = process.env.CUDAWEBDC_ADMIN_TOKEN || '';
  if (!adminToken) return null;
  try {
    const res = await fetch(`${coordinatorUrl()}/v1/engine`, {
      headers: { Authorization: `Bearer ${adminToken}` },
      signal: AbortSignal.timeout(3000),
      cache: 'no-store'
    });
    if (!res.ok) return null;
    const { key, mode } = await res.json();
    if (!key) return null;
    globalThis[ACCESS] = { key, mode: mode || null, at: Date.now(), source: 'admin' };
    return globalThis[ACCESS];
  } catch (_) {
    return null;
  }
}

/** "model@host" -> { id: "model", host: "host" }; no pin -> host null. */
export function splitPin(requested) {
  const value = String(requested || '');
  const at = value.lastIndexOf(PIN);
  if (at > 0 && at < value.length - 1) {
    return { id: value.slice(0, at), host: value.slice(at + 1), pinned: true };
  }
  return { id: value, host: null, pinned: false };
}

/**
 * Every model offered by an engine node that can take a request now.
 *
 * ONLINE only: a SUSPECT node keeps serving what it has but is given nothing
 * new, the same rule the coordinator applies to sessions. A node with no data
 * address is known and unreachable, so it is left out rather than tried.
 *
 * Returns Map(modelId -> [{ node, model }]).
 */
export function engineOffers(nodes = []) {
  const offers = new Map();
  for (const node of nodes) {
    if (node?.state !== 'online' || !node.dataAddress) continue;
    for (const model of node.engineModels || []) {
      if (!model?.id) continue;
      if (!offers.has(model.id)) offers.set(model.id, []);
      offers.get(model.id).push({ node, model });
    }
  }
  return offers;
}

function inFlight() {
  if (!globalThis[IN_FLIGHT]) globalThis[IN_FLIGHT] = new Map();
  return globalThis[IN_FLIGHT];
}

/**
 * The machines that could answer `requested`, best first.
 *
 * Least busy first - requests this process has in flight to each machine -
 * then by hostname so ties break the same way every time. That is the rule
 * PAIR uses: the model decides which machines are eligible, load decides which
 * one goes first. A pinned request ("model@host") has exactly one candidate.
 */
export function engineCandidates(nodes, requested) {
  const { id, host, pinned } = splitPin(requested);
  let candidates = engineOffers(nodes).get(id) || [];
  if (host) {
    const wanted = host.toLowerCase();
    candidates = candidates.filter((c) => String(c.node.hostname || '').toLowerCase() === wanted);
  }
  const busy = inFlight();
  candidates = [...candidates].sort(
    (a, b) =>
      (busy.get(a.node.id) || 0) - (busy.get(b.node.id) || 0) ||
      String(a.node.hostname).localeCompare(String(b.node.hostname))
  );
  return { id, host, pinned, candidates };
}

/** Wrap a response body so `done` runs exactly once, however the stream ends. */
function tracked(body, done) {
  if (!body) {
    done();
    return null;
  }
  let finished = false;
  const finish = () => {
    if (!finished) {
      finished = true;
      done();
    }
  };
  const reader = body.getReader();
  return new ReadableStream({
    async pull(controller) {
      try {
        const { value, done: ended } = await reader.read();
        if (ended) {
          finish();
          controller.close();
        } else {
          controller.enqueue(value);
        }
      } catch (err) {
        finish();
        controller.error(err);
      }
    },
    cancel(reason) {
      finish();
      return reader.cancel(reason);
    }
  });
}

/**
 * Send a chat completion to the first engine node that answers.
 *
 * A machine that cannot be reached, or says it cannot serve right now (503),
 * is skipped for the next one. A refusal of the key (401) or of the path (403)
 * is returned as it is: every engine node checks the same key and mode, so the
 * next one would refuse too, and the wording is the diagnosis.
 *
 * Returns { response } for an answer to pass through, or { error, status }.
 */
export async function proxyEngineChat(body, { id, candidates }, access) {
  const failures = [];
  const busy = inFlight();

  for (const { node, model } of candidates) {
    const url = `http://${node.dataAddress}/api/cudawebdc/v1/chat/completions`;
    busy.set(node.id, (busy.get(node.id) || 0) + 1);
    const release = () => busy.set(node.id, Math.max(0, (busy.get(node.id) || 1) - 1));

    let res;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${access.key}`
        },
        body: JSON.stringify({ ...body, model: model.id }),
        signal: AbortSignal.timeout(900000)
      });
    } catch (err) {
      release();
      failures.push(`${node.hostname} (${node.dataAddress}): ${err.cause?.code || err.message}`);
      continue;
    }

    if (res.status === 503 && candidates.length > 1) {
      const detail = await res.text().catch(() => '');
      release();
      failures.push(`${node.hostname}: busy or not ready (${detail.slice(0, 200)})`);
      continue;
    }

    return {
      response: new Response(tracked(res.body, release), {
        status: res.status,
        headers: {
          'Content-Type':
            res.headers.get('content-type') ||
            (body?.stream ? 'text/event-stream' : 'application/json'),
          'Cache-Control': 'no-cache',
          // Which machine answered, for anyone wondering why this one was slower.
          'X-Cudawebdc-Engine-Node': String(node.hostname || node.id)
        }
      })
    };
  }

  return {
    status: 503,
    error:
      `No engine node serving ${id} answered. Tried: ${failures.join('; ') || 'none'}. ` +
      'Check that the machine is on and that the organization connection mode allows a ' +
      'path to it (Organization tab).'
  };
}
