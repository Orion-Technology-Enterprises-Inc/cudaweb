import { NextResponse } from 'next/server';

import { coordinatorUrl } from '@/lib/messaging/peers';

/**
 * OpenAI-compatible model list for the cudawebDC endpoint.
 *
 * API Manager calls this to populate the "Live models" column, a project's
 * settings calls it to fill the model picker for the cudawebDC provider, and
 * every OpenAI client calls it to discover what it can ask for.
 *
 * It reports what is actually SERVABLE right now, not the catalogue of
 * everything on disk: a model that is downloaded but not resident cannot
 * answer a completion, and listing it would promise something this endpoint
 * cannot deliver. Three things qualify, and only the first was reported:
 *
 *   1. a model loaded on this machine through the cudawebDC tab
 *   2. a model placed across the CLUSTER, which any member can serve - not
 *      only the machine that pressed Load
 *   3. any model resident in this process's worker pool, which is what API
 *      Manager loads
 *
 * So choosing "cudawebDC cluster" in a project offered an empty model list on
 * every machine except the one that had loaded it, and never offered a model
 * API Manager was serving perfectly well.
 *
 * An empty list remains the right answer when nothing is loaded anywhere, and
 * is what tells API Manager the endpoint is reachable but idle.
 */

export const runtime = 'nodejs';

// Rendered per request, never prerendered.
//
// This handler takes no arguments and read only module state, so Next treated
// it as static and baked the build-time answer - an empty list - into the
// output. It then reported no models no matter what was loaded, while the
// completions endpoint right next to it served that same model happily.
export const dynamic = 'force-dynamic';
export const revalidate = 0;

function entry(id, extra = {}) {
  return {
    id,
    object: 'model',
    created: Math.floor((extra.loadedAt || Date.now()) / 1000),
    owned_by: 'cudawebdc',
    // Non-standard and useful: clients ignore fields they do not know, and it
    // saves a second call to find out how the model was placed.
    cudawebdc: {
      placement: extra.placement || 'single',
      split: extra.split || null,
      offload: extra.offload || null,
      nodes: extra.nodes || null,
      totalLayers: extra.totalLayers || null
    }
  };
}

/** What the cluster has placed, which every member can serve. */
async function clusterEntry() {
  try {
    const res = await fetch(`${coordinatorUrl()}/v1/nodes`, {
      signal: AbortSignal.timeout(4000),
      cache: 'no-store'
    });
    if (!res.ok) return null;
    const placed = (await res.json()).loadedModel;
    if (!placed?.model) return null;
    return entry(placed.model, {
      placement: 'distributed',
      loadedAt: (placed.requestedAt || 0) * 1000 || Date.now(),
      nodes: placed.nodes || null,
      totalLayers: placed.totalLayers || null
    });
  } catch (_) {
    return null;
  }
}

/** Models resident in this process's worker pool - what API Manager loaded. */
async function localWorkerEntries() {
  try {
    const localhf = await import('@/lib/llm/core/providers/localhf.js');
    const { listLoadedLocalHFModels } = localhf.default || localhf;
    if (typeof listLoadedLocalHFModels !== 'function') return [];
    return listLoadedLocalHFModels().map((m) =>
      entry(m.modelId, { placement: 'single', split: m.placement?.split || null })
    );
  } catch (_) {
    return [];
  }
}

export async function GET() {
  const seen = new Set();
  const data = [];

  const add = (item) => {
    if (!item?.id || seen.has(item.id)) return;
    seen.add(item.id);
    data.push(item);
  };

  const state = globalThis.__cudawebdcLoaded || null;
  if (state?.modelId) {
    add(
      entry(state.modelId, {
        placement: state.placement,
        split: state.split,
        offload: state.offload,
        loadedAt: state.loadedAt
      })
    );
  }

  const [cluster, workers] = await Promise.all([clusterEntry(), localWorkerEntries()]);
  if (cluster) add(cluster);
  for (const item of workers) add(item);

  return NextResponse.json({ object: 'list', data });
}
