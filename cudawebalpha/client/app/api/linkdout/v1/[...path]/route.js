import { NextResponse } from 'next/server';

/**
 * An OpenAI-compatible endpoint for the model a LinkdOut server is running.
 *
 * WHAT THIS IS FOR
 * ----------------
 * A LinkdOut server IS a cudawebDC swarm - the host's coordinator, its members'
 * machines, and a model placed across them. So serving its model needs no new
 * inference path at all: it is the gateway already on this machine, pointed at
 * that server's coordinator instead of this machine's own.
 *
 * That indirection is the whole reason this route exists rather than callers
 * using /api/cudawebdc/v1 directly. A member's own coordinator knows about one
 * node - itself - so asking it for a model hosted somewhere else returns
 * nothing. Naming the LinkdOut server in the request is what makes the answer
 * come from the machine that actually has it.
 *
 * Point API Manager or a project's model settings at
 *
 *     http://127.0.0.1:1717/api/linkdout/v1
 *
 * and choose a model from GET /models, whose ids are `<server id>:<model>`.
 */

import { ensureGateway } from '@/lib/cudawebdc/gateway';
import { linkdoutFetch } from '@/lib/linkdout/client';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const GATEWAY =
  process.env.CUDAWEBDC_GATEWAY_URL ||
  process.env.NEXT_PUBLIC_CUDAWEBDC_GATEWAY_URL ||
  'http://127.0.0.1:31331';

/**
 * A model id carries the server it belongs to: "12:Qwen/Qwen3-4B".
 *
 * A bare model name would be ambiguous the moment somebody is in two servers
 * running the same model, and the two are different machines with different
 * people on them.
 */
function splitModelId(value) {
  const raw = String(value || '');
  const separator = raw.indexOf(':');
  if (separator <= 0) return { serverId: null, model: raw };
  const serverId = Number(raw.slice(0, separator));
  if (!Number.isInteger(serverId)) return { serverId: null, model: raw };
  return { serverId, model: raw.slice(separator + 1) };
}

/** The servers this caller is trusted in, with the model each is running. */
async function servers(request) {
  const res = await linkdoutFetch(request, 'servers');
  if (!res.ok) return [];
  const data = await res.json().catch(() => ({}));
  return (data.servers || []).filter((s) => s.model_id);
}

async function listModels(request) {
  const list = await servers(request);
  return NextResponse.json({
    object: 'list',
    data: list.map((server) => ({
      id: `${server.id}:${server.model_id}`,
      object: 'model',
      created: Math.floor((server.created_at || Date.now() / 1000) * 1),
      owned_by: 'linkdout',
      linkdout: {
        server_id: server.id,
        server_name: server.name,
        model: server.model_id,
        // Where the layers actually are. Null when this caller is not trusted,
        // in which case the model cannot be served to them at all.
        overlay_address: server.overlay_address,
        members: server.member_count
      }
    }))
  });
}

async function completions(request, action) {
  const body = await request.json().catch(() => ({}));
  const { serverId, model } = splitModelId(body.model);

  const list = await servers(request);
  const server = serverId
    ? list.find((s) => s.id === serverId)
    : list.find((s) => s.model_id === model) || list[0];

  if (!server) {
    return NextResponse.json(
      {
        error: {
          message:
            'No LinkdOut server you belong to is running a model. Choose one in the LinkdOut ' +
            'tab, or ask its admin to set one.',
          type: 'no_server',
          code: 404
        }
      },
      { status: 404 }
    );
  }
  if (!server.overlay_address) {
    return NextResponse.json(
      {
        error: {
          message:
            `${server.name} has not published an address, so its model cannot be reached. ` +
            'Its host needs to open cudawebDC on the machine running it.',
          type: 'no_address',
          code: 503
        }
      },
      { status: 503 }
    );
  }

  // The gateway is this app's own process. Start it if it is down rather than
  // reporting it unreachable to somebody who cannot do anything about it.
  const ready = await ensureGateway();
  if (!ready.ok) {
    return NextResponse.json(
      { error: { message: ready.reason, type: 'gateway_unreachable', code: 503 } },
      { status: 503 }
    );
  }

  try {
    const upstream = await fetch(`${GATEWAY}/v1/${action}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...body,
        model: server.model_id,
        // The point of this route: the gateway walks the chain belonging to
        // the LinkdOut server's coordinator, not this machine's.
        coordinator: `http://${server.overlay_address}`
      }),
      signal: AbortSignal.timeout(900000)
    });

    return new NextResponse(upstream.body, {
      status: upstream.status,
      headers: {
        'Content-Type':
          upstream.headers.get('content-type') ||
          (body.stream ? 'text/event-stream' : 'application/json'),
        'Cache-Control': 'no-cache'
      }
    });
  } catch (err) {
    return NextResponse.json(
      {
        error: {
          message:
            `The cluster gateway on this machine is not answering (${GATEWAY}: ${err.message}). ` +
            'It starts with the app once the Python runtime is ready.',
          type: 'gateway_unreachable',
          code: 503
        }
      },
      { status: 503 }
    );
  }
}

export async function GET(request, { params }) {
  const { path } = await params;
  const route = (Array.isArray(path) ? path : [path]).filter(Boolean).join('/');
  if (route === 'models') return listModels(request);
  return NextResponse.json(
    { error: { message: `No route for GET /${route}`, type: 'not_found', code: 404 } },
    { status: 404 }
  );
}

export async function POST(request, { params }) {
  const { path } = await params;
  const route = (Array.isArray(path) ? path : [path]).filter(Boolean).join('/');
  if (route === 'chat/completions') return completions(request, 'chat/completions');
  if (route === 'completions') return completions(request, 'completions');
  return NextResponse.json(
    { error: { message: `No route for POST /${route}`, type: 'not_found', code: 404 } },
    { status: 404 }
  );
}
