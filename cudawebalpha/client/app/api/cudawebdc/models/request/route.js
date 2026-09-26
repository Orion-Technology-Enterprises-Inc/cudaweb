import { NextResponse } from 'next/server';

/**
 * "Get this model onto that machine."
 *
 * WHY A MACHINE CAN BE TOLD TO DOWNLOAD
 * -------------------------------------
 * Layers are read from each machine's own disk - nothing is streamed from the
 * machine that planned the placement - so every participant needs the
 * checkpoint locally before it can hold any part of the model. Until now the
 * only way to arrange that was to walk to each machine and download it there,
 * and the load path could do nothing but refuse the placement and name the
 * machines that were missing it.
 *
 * POST here starts a download on THIS machine. An admin reaches the other
 * machines by posting to the same path on each of them, over the port peers
 * already use - the same surface the block protocol crosses, inside the
 * program Windows already trusts.
 *
 * WHAT THIS IS NOT
 * ----------------
 * Not a push of bytes. It asks a machine to fetch a public checkpoint by id
 * from where it normally would, which keeps this a request that machine could
 * have made itself rather than a way to write files onto it.
 */

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Model ids name a repository, so they look like `Qwen/Qwen3-4B`.
 *
 * Checked because this value ends up in a path on the receiving machine, and
 * an id arriving over the network is not this app's own string.
 */
const MODEL_ID = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;

export async function POST(request) {
  const body = await request.json().catch(() => ({}));
  const modelId = String(body.modelId || '').trim();

  if (!MODEL_ID.test(modelId)) {
    return NextResponse.json(
      { error: `"${modelId}" is not a model id of the form owner/name` },
      { status: 400 }
    );
  }

  // The manager lives in the Electron main process, which is also where this
  // route runs - see electron/modules/server.js. Handed over through a global
  // rather than imported, because importing electron/ from a route would put a
  // main-process module through the Next client bundler.
  const manager = globalThis.__cudawebDownloadManager;
  if (!manager?.addDownload) {
    return NextResponse.json(
      {
        error:
          'Downloads are managed by the desktop app, and this process is not it. ' +
          'Start the download on that machine directly.'
      },
      { status: 501 }
    );
  }

  try {
    const result = await manager.addDownload(modelId, {});
    return NextResponse.json({
      ok: true,
      modelId,
      // Already-present and newly-queued are different answers and the caller
      // shows them differently; the manager distinguishes them, so pass it on.
      status: result?.status || 'queued',
      detail: result || null
    });
  } catch (err) {
    return NextResponse.json(
      { error: `Could not start the download of ${modelId}: ${err.message}` },
      { status: 502 }
    );
  }
}
