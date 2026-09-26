import { NextResponse } from 'next/server';

import { coordinatorUrl } from '@/lib/messaging/peers';
import { modelRoots, resolveModelPath } from '@/lib/cudawebdc/modelPaths';

/**
 * OpenAI-compatible chat completions, served by whatever cudawebDC has loaded.
 *
 * This is the endpoint that makes a locally loaded model reachable from API
 * Manager, and from anything else that speaks the OpenAI protocol - curl, the
 * OpenAI SDKs, an IDE plugin. Point a provider at
 *
 *     http://127.0.0.1:1717/api/cudawebdc/v1
 *
 * and it behaves like any other OpenAI-compatible backend.
 *
 * ONE ADDRESS, TWO BACKENDS
 * -------------------------
 * Which one serves a request depends on how the model was placed, and callers
 * never have to know:
 *
 *   single      - the local CUDA worker, resident in this very process from
 *                 /api/cudawebdc/load. Routing that through another service
 *                 would add a hop and a lifecycle for no gain.
 *   distributed - the cudawebDC gateway on 31331, which owns the tokenizer,
 *                 the embedding table and the LM head, and walks each token
 *                 through the machines holding the layers.
 *
 * The address stays the same either way, so an application configured against
 * this endpoint keeps working when a model moves from one machine to several.
 *
 * No authentication. It binds to the Next server the desktop app already runs
 * on loopback, so it is reachable only by processes on this machine. An
 * Authorization header is accepted and ignored, because clients like to send
 * one and refusing it would break them for no benefit.
 */

export const runtime = 'nodejs';

const GATEWAY =
  process.env.CUDAWEBDC_GATEWAY_URL ||
  process.env.NEXT_PUBLIC_CUDAWEBDC_GATEWAY_URL ||
  'http://127.0.0.1:31331';

/** The model this cluster currently has placed, if any. */
async function clusterModel() {
  try {
    const res = await fetch(`${coordinatorUrl()}/v1/nodes`, {
      signal: AbortSignal.timeout(5000),
      cache: 'no-store'
    });
    if (!res.ok) return null;
    return (await res.json()).loadedModel?.model || null;
  } catch (_) {
    return null;
  }
}

/**
 * Does this request carry a picture?
 *
 * Every shape in circulation, because the callers differ: dataset generation
 * builds OpenAI's `image_url` parts, other code sends `image` or `input_image`.
 */
function hasImages(messages) {
  return (messages || []).some(
    (m) =>
      Array.isArray(m?.content) &&
      m.content.some(
        (part) =>
          part && typeof part === 'object' &&
          ['image', 'image_url', 'input_image'].includes(part.type)
      )
  );
}

function completionId() {
  return `chatcmpl-${Math.random().toString(36).slice(2, 12)}`;
}

/** Rough token estimate. The tokenizer lives in the Python worker. */
function estimateTokens(text) {
  return Math.max(1, Math.ceil(String(text || '').length / 4));
}

export async function POST(request) {
  let body;
  try {
    body = await request.json();
  } catch (err) {
    return NextResponse.json(
      { error: { message: `invalid JSON body: ${err.message}`, type: 'invalid_request_error' } },
      { status: 400 }
    );
  }

  const { messages, stream, temperature, max_tokens, model } = body || {};

  if (!Array.isArray(messages) || messages.length === 0) {
    return NextResponse.json(
      { error: { message: 'messages is required', type: 'invalid_request_error' } },
      { status: 400 }
    );
  }

  let state = globalThis.__cudawebdcLoaded || null;

  // A model the CLUSTER is holding is available here too, even if this machine
  // was not the one that placed it. Without this, dataset generation pointed at
  // the cudawebDC provider worked on the machine that pressed Load and refused
  // on every other one, which is the opposite of shared compute.
  if (!state) {
    const placed = await clusterModel();
    if (placed) state = { modelId: placed, placement: 'distributed', modelPath: null };
  }

  if (!state) {
    // 503 rather than 404: the route exists, the backend simply has nothing
    // resident. That is the distinction a client needs to decide whether to
    // retry or to give up.
    return NextResponse.json(
      {
        error: {
          message:
            'No model is loaded in cudawebDC. Open the cudawebDC tab and load one, ' +
            'then retry.',
          type: 'server_error',
          code: 'model_not_loaded'
        }
      },
      { status: 503 }
    );
  }

  // ---- a picture goes to the machine that can actually look at it ----
  //
  // The cluster cannot route images. The vision tower has to run before the
  // first hop and splice its output into the hidden states, and that is not
  // built - so the gateway refuses rather than dropping the image and
  // answering confidently about nothing.
  //
  // The refusal was correct and its advice was "load the model on this machine
  // alone". That is a fine instruction and a poor experience halfway through
  // generating an image dataset, when the checkpoint is already on this disk
  // and the local worker has handled image parts all along. So the request
  // takes that path by itself, and the response says so.
  //
  // Only images divert. Text through the same model keeps using the cluster,
  // which is the whole point of having placed it.
  if (state.placement === 'distributed' && hasImages(messages)) {
    const localPath = resolveModelPath(model || state.modelId, state.modelPath);
    if (!localPath) {
      return NextResponse.json(
        {
          error: {
            message:
              `${model || state.modelId} is placed across the cluster, which cannot route ` +
              'images yet - the vision tower has to run before the first hop, and that is ' +
              'not built. This request would normally be answered on this machine instead, ' +
              'but the checkpoint is not on this disk. Looked in: ' +
              `${modelRoots().join(', ')}.`,
            type: 'invalid_request_error',
            code: 'image_needs_local_model'
          }
        },
        { status: 400 }
      );
    }
    state = { ...state, placement: 'single', modelPath: localPath, divertedForImages: true };
  }

  // ---- distributed: the gateway owns this ----
  //
  // Passed through rather than reimplemented, body and status alike, so the
  // gateway's own error wording survives - "Node sagax did not answer for
  // layers 18-35" is the fix, and a rewritten message here would lose it.
  // Streaming works on this path because the gateway streams: the SSE body is
  // forwarded as it arrives.
  if (state.placement === 'distributed') {
    try {
      const upstream = await fetch(`${GATEWAY}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...body,
          model: model || state.modelId,
          coordinator: coordinatorUrl()
        }),
        signal: AbortSignal.timeout(900000)
      });

      return new NextResponse(upstream.body, {
        status: upstream.status,
        headers: {
          'Content-Type':
            upstream.headers.get('content-type') ||
            (stream ? 'text/event-stream' : 'application/json'),
          'Cache-Control': 'no-cache'
        }
      });
    } catch (err) {
      return NextResponse.json(
        {
          error: {
            message:
              `The cluster gateway is not answering (${GATEWAY}: ${err.message}). It starts ` +
              'with the app once the Python runtime is ready.',
            type: 'server_error',
            code: 'gateway_unreachable'
          }
        },
        { status: 503 }
      );
    }
  }

  if (stream) {
    // Better an honest refusal than a fabricated single-chunk "stream". The
    // single-machine worker returns a completed string; only the distributed
    // path above streams today.
    return NextResponse.json(
      {
        error: {
          message: state.divertedForImages
            ? 'This request carries an image, so it was answered on this machine rather ' +
              'than across the cluster - and the single-machine path does not stream yet. ' +
              'Send the same request with "stream": false.'
            : 'Streaming is not implemented for a model loaded on this machine. Send the ' +
              'same request with "stream": false, or load the model across the cluster, ' +
              'which does stream.',
          type: 'invalid_request_error',
          code: 'stream_unsupported'
        }
      },
      { status: 400 }
    );
  }

  const started = Date.now();

  try {
    const localhf = await import('@/lib/llm/core/providers/localhf.js');
    const { getOrCreateLocalHFClient } = localhf.default || localhf;

    const client = await getOrCreateLocalHFClient({
      model: state.modelPath,
      modelId: state.modelPath,
      providerId: 'localhf',
      // Same budgets the load used, so a worker respawned under this route
      // places the model the way the user asked rather than trying to fit it
      // all on the card.
      loadOptions: state.loadOptions || undefined
    });

    const { text } = await client.chat(messages, {
      temperature: temperature ?? 0.7,
      max_tokens: max_tokens ?? 1024
    });

    const promptText = messages.map((m) => m.content || '').join(' ');

    return NextResponse.json({
      id: completionId(),
      object: 'chat.completion',
      created: Math.floor(started / 1000),
      model: model || state.modelId,
      choices: [
        {
          index: 0,
          message: { role: 'assistant', content: text },
          finish_reason: 'stop'
        }
      ],
      usage: {
        prompt_tokens: estimateTokens(promptText),
        completion_tokens: estimateTokens(text),
        total_tokens: estimateTokens(promptText) + estimateTokens(text)
      },
      // Not part of the OpenAI schema; harmless to clients that ignore unknown
      // fields, and useful when the answer came back slowly and you want to
      // know whether half the model is sitting in system RAM.
      cudawebdc: {
        placement: state.placement,
        split: state.split || null,
        // Said plainly: this answer did not come from the cluster, and the
        // person wondering why it was slower than the last one deserves to
        // know that without reading the source.
        divertedForImages: Boolean(state.divertedForImages) || undefined,
        elapsedMs: Date.now() - started
      }
    });
  } catch (err) {
    return NextResponse.json(
      { error: { message: err.message, type: 'server_error' } },
      { status: 500 }
    );
  }
}
