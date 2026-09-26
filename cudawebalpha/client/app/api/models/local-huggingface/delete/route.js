import { NextResponse } from 'next/server';
import fs from 'fs';
import os from 'os';
import path from 'path';

/**
 * Delete a downloaded model directory.
 *
 * These are the largest things cudaweb puts on a disk - a 7B model is several
 * gigabytes - and until now nothing in the app could remove one. That also
 * left no way to clear a half-finished download, which is worse than wasted
 * space: a directory with a config and no weights looks like a model in every
 * listing and fails only at load time.
 *
 * The path is not taken from the caller. A model id is resolved against the
 * known roots and the result must still sit inside one of them, so a crafted
 * id cannot walk out of the models directory and delete something else.
 */

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function modelRoots() {
  const roots = [];
  const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  for (const appName of ['cudaweb-client', 'cudaweb']) {
    roots.push(path.join(appData, appName, 'models', 'downloaded'));
  }
  roots.push(path.join(os.homedir(), '.cache', 'huggingface', 'hub'));
  return roots;
}

/** True when `target` is inside `root` - the check that makes this safe. */
function isInside(root, target) {
  const rel = path.relative(path.resolve(root), path.resolve(target));
  return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function resolveDeletable(modelId, modelPath) {
  const roots = modelRoots();

  const candidates = [];
  if (modelPath) candidates.push(modelPath);
  if (modelId) {
    for (const root of roots) {
      candidates.push(path.join(root, ...String(modelId).split(/[\\/]/)));
    }
  }

  for (const candidate of candidates) {
    if (!candidate) continue;
    const resolved = path.resolve(candidate);
    if (!roots.some((root) => isInside(root, resolved))) continue;
    if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
      return resolved;
    }
  }
  return null;
}

/** Bytes on disk, so the caller can report what was reclaimed. */
function directorySize(dir) {
  let total = 0;
  const walk = (current) => {
    let entries;
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch (_) {
      return;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      try {
        if (entry.isDirectory()) walk(full);
        else total += fs.statSync(full).size;
      } catch (_) {
        /* vanished mid-walk */
      }
    }
  };
  walk(dir);
  return total;
}

export async function POST(request) {
  const body = await request.json().catch(() => ({}));
  const { modelId, modelPath } = body;

  if (!modelId && !modelPath) {
    return NextResponse.json(
      { error: 'modelId or modelPath is required' },
      { status: 400 }
    );
  }

  const target = resolveDeletable(modelId, modelPath);
  if (!target) {
    return NextResponse.json(
      {
        error:
          `${modelId || modelPath} was not found in any models directory. ` +
          'Nothing was deleted.'
      },
      { status: 404 }
    );
  }

  const freed = directorySize(target);

  try {
    fs.rmSync(target, { recursive: true, force: true });
  } catch (err) {
    return NextResponse.json(
      {
        error:
          `Could not delete ${target}: ${err.message}. ` +
          'If the model is currently loaded, unload it first.'
      },
      { status: 500 }
    );
  }

  // An empty organisation folder left behind reads as a model that failed to
  // delete, so it goes too - but only if nothing else lives in it.
  try {
    const parent = path.dirname(target);
    if (
      modelRoots().some((root) => isInside(root, parent)) &&
      fs.readdirSync(parent).length === 0
    ) {
      fs.rmdirSync(parent);
    }
  } catch (_) {
    /* leaving an empty folder is harmless */
  }

  return NextResponse.json({
    ok: true,
    deleted: target,
    freedBytes: freed,
    freedGb: +(freed / 1024 ** 3).toFixed(2)
  });
}
