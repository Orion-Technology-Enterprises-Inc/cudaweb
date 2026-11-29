import { NextResponse } from 'next/server';

/**
 * Probe an OpenAI-compatible endpoint.
 *
 * GET {base}/models is the cheapest call that proves both the URL and the key
 * are right: it needs no model loaded and returns the catalogue, which the UI
 * then shows as the model list.
 */
/**
 * Is this address this very application?
 *
 * Only loopback, and only the cudawebDC base path: an endpoint on another
 * machine, or a different local server that happens to be OpenAI-compatible,
 * must still be probed over the network - that is what the test is for.
 */
function isOwnCudawebdcEndpoint(base) {
  try {
    const url = new URL(base);
    const loopback = ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(url.hostname);
    const ownPort = String(url.port || '80') === String(process.env.PORT || '1717');
    return loopback && ownPort && url.pathname.replace(/\/+$/, '') === '/api/cudawebdc/v1';
  } catch (_) {
    return false;
  }
}

export async function POST(request) {
  let endpoint, apiKey;
  try {
    ({ endpoint, apiKey } = await request.json());
  } catch (_) {
    return NextResponse.json({ ok: false, error: 'invalid request body' }, { status: 400 });
  }

  if (!endpoint) {
    return NextResponse.json({ ok: false, error: 'endpoint is required' }, { status: 400 });
  }

  const base = String(endpoint).replace(/\/+$/, '');

  // OUR OWN ENDPOINT IS ANSWERED IN PROCESS, NOT OVER THE LOOPBACK.
  //
  // The cudawebDC entry points at http://127.0.0.1:1717/api/cudawebdc/v1,
  // which is THIS server. Probing it with fetch makes the Next server open an
  // HTTP connection to itself and wait for its own event loop to come back
  // round - and this app has been bitten by exactly that before: a route that
  // resolved a path by fetching a sibling endpoint logged the request and
  // never saw a response. With models loaded and generating, the ten-second
  // deadline expires and API Manager reports the endpoint dead while it is
  // serving completions perfectly well.
  //
  // The handler is an ordinary exported function, so it is called as one.
  if (isOwnCudawebdcEndpoint(base)) {
    try {
      const mod = await import('@/app/api/cudawebdc/v1/models/route');
      const res = await mod.GET();
      const data = await res.json();
      const models = (data?.data || []).map((m) => m.id).filter(Boolean);
      return NextResponse.json({
        ok: true,
        message: models.length ? 'reachable' : 'reachable — nothing loaded yet',
        models
      });
    } catch (err) {
      return NextResponse.json({ ok: false, message: err.message }, { status: 200 });
    }
  }

  // Ollama's native API (base ending in /api, as the built-in Ollama entry
  // is stored) lists models at /api/tags; /api/models is a 404, which made a
  // running Ollama show as down. OpenAI-compatible bases use /models.
  const url = /\/api$/.test(base) ? `${base}/tags` : `${base}/models`;
  const headers = { Accept: 'application/json' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  try {
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(10000) });

    if (!res.ok) {
      // 401/403 means we reached a real server that rejected the key - worth
      // distinguishing from "nothing is listening".
      const hint =
        res.status === 401 || res.status === 403
          ? 'endpoint reachable but rejected the API key'
          : `endpoint returned HTTP ${res.status}`;
      return NextResponse.json({ ok: false, message: hint }, { status: 200 });
    }

    const data = await res.json().catch(() => ({}));
    const models = Array.isArray(data?.data)
      ? data.data.map((m) => m.id).filter(Boolean)
      : Array.isArray(data?.models)
        ? data.models.map((m) => m.name || m.id).filter(Boolean)
        : [];

    return NextResponse.json({ ok: true, message: 'reachable', models });
  } catch (err) {
    const message =
      err.name === 'TimeoutError'
        ? 'timed out after 10s'
        : err.cause?.code === 'ECONNREFUSED'
          ? 'connection refused - is the server running on that port?'
          : err.message;
    return NextResponse.json({ ok: false, message }, { status: 200 });
  }
}
