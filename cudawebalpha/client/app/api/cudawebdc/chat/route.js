import { NextResponse } from 'next/server';

import { buildDocumentContext, readDocuments } from '@/lib/cudawebdc/documents';
import { coordinatorUrl } from '@/lib/messaging/peers';

/**
 * One chat turn against the model cudawebDC currently has loaded.
 *
 * Where the turn goes depends on how the model was placed:
 *   single      - the local CUDA worker, which is holding the model across
 *                 VRAM and system RAM according to the offload budget chosen
 *                 at load time.
 *   distributed - the cluster gateway, which owns the sharded model.
 *
 * The page called this endpoint before it existed, so every message came back
 * as a 404 body rendered as the assistant's reply.
 */

export const runtime = 'nodejs';

const GATEWAY =
  process.env.CUDAWEBDC_GATEWAY_URL ||
  process.env.NEXT_PUBLIC_CUDAWEBDC_GATEWAY_URL ||
  'http://127.0.0.1:31331';

/**
 * The model this cluster currently has placed, if any.
 *
 * Asked of the coordinator rather than kept locally: the placement belongs to
 * the organization, not to whichever machine happened to press Load.
 */
async function clusterModel() {
  try {
    const res = await fetch(`${coordinatorUrl()}/v1/nodes`, {
      signal: AbortSignal.timeout(5000),
      cache: 'no-store'
    });
    if (!res.ok) return null;
    const data = await res.json();
    return data.loadedModel?.model || null;
  } catch (_) {
    return null;
  }
}

export async function POST(request) {
  const { model, messages = [], documentIds = [], options = {} } = await request.json();

  if (!messages.length) {
    return NextResponse.json({ error: 'messages is required' }, { status: 400 });
  }

  let state = globalThis.__cudawebdcLoaded || null;

  // A model placed by ANOTHER machine is loaded for this one too.
  //
  // The placement lives on the coordinator, and the layers live on whichever
  // machines were given them - none of that is this process's local state. So
  // the machine that did not press Load had no record of the model and refused
  // to talk to it, even though it was holding part of it. Anyone in the
  // organization can now converse with the same instance; each machine runs
  // its own tokenizer and head, and the KV cache is per session, so two people
  // talking at once do not collide.
  if (!state) {
    const placed = await clusterModel();
    if (placed) {
      state = { modelId: placed, placement: 'distributed', modelPath: null };
    }
  }

  if (!state) {
    return NextResponse.json(
      {
        error:
          'No model is loaded. Load one on this machine, or ask whoever runs the cluster ' +
          'to place one across it.'
      },
      { status: 409 }
    );
  }

  // Attached documents ride in front of the conversation as a system message.
  const docs = await readDocuments(documentIds);
  const context = buildDocumentContext(docs);
  const outbound = context
    ? [{ role: 'system', content: context }, ...messages]
    : messages;

  if (state.placement === 'distributed') {
    try {
      const res = await fetch(`${GATEWAY}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: model || state.modelId,
          messages: outbound,
          temperature: options.temperature ?? 0.7,
          max_tokens: options.max_tokens ?? 1024,
          // Reasoning costs a network round trip PER THOUGHT here. A model
          // that thinks for a thousand tokens before answering "Paris" spends
          // ten minutes doing it across two machines, which reads as a hang
          // rather than as care. Passed through from the chat box, which
          // defaults it off; the OpenAI route leaves the model's own default
          // alone, because turning reasoning off silently changes answers.
          enable_thinking: options.enable_thinking ?? false,
          // Which cluster this machine belongs to. A member's gateway would
          // otherwise ask its own idle coordinator, which knows about one node.
          coordinator: coordinatorUrl()
        }),
        signal: AbortSignal.timeout(300000)
      });
      if (!res.ok) {
        return NextResponse.json({ error: await res.text() }, { status: res.status });
      }
      const data = await res.json();
      return NextResponse.json({
        text: data.choices?.[0]?.message?.content ?? '',
        usage: data.usage ?? null,
        placement: 'distributed'
      });
    } catch (err) {
      return NextResponse.json(
        {
          // Say what is missing, not only where it was not found.
          //
          // A distributed load assigns layers to machines; generating a token
          // across them needs the block servers that hold those layers and the
          // gateway that walks a request through them in order. Neither runs
          // in this build, so "gateway unreachable at 127.0.0.1:31331" is
          // literally true and sends people to check a firewall for a service
          // that was never started.
          error:
            `The cluster gateway is not answering (${GATEWAY}: ${err.message}). It holds this ` +
            'model\'s tokenizer and head and walks each token through the machines carrying ' +
            'the layers, and it starts with the app once the Python runtime is ready.',
          placement: 'distributed'
        },
        { status: 503 }
      );
    }
  }

  // ---- single machine ----
  try {
    const localhf = await import('@/lib/llm/core/providers/localhf.js');
    const { getOrCreateLocalHFClient } = localhf.default || localhf;
    const client = await getOrCreateLocalHFClient({
      model: state.modelPath,
      modelId: state.modelPath,
      providerId: 'localhf',
      // Same budgets the load used, so a respawned worker places the model the
      // same way rather than trying to fit it all on the card.
      loadOptions: state.loadOptions || undefined
    });

    const { text } = await client.chat(outbound, {
      temperature: options.temperature ?? 0.7,
      max_tokens: options.max_tokens ?? 1024
    });

    return NextResponse.json({
      text,
      placement: 'single',
      // Restated per turn so the UI can keep showing the split without
      // holding load-time state of its own.
      split: client._placement?.split || state.split || null,
      documents: docs.map((d) => ({ id: d.id, name: d.name, chars: d.chars }))
    });
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
