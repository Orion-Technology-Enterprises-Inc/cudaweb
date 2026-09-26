/**
 * Finding a downloaded checkpoint on this machine.
 *
 * Lifted out of app/api/cudawebdc/load so more than one route can use it. A
 * Next route module may only export HTTP handlers, so anything two routes need
 * to agree on has to live somewhere like this - and these three functions are
 * exactly the kind of thing that must not be reimplemented per caller. A route
 * that resolves a model id differently from the one that placed it produces
 * the worst class of failure here: a valid placement whose nodes report they
 * do not have a model that is plainly on their disk.
 */

import fs from 'fs';
import os from 'os';
import path from 'path';

/** Where downloaded models live, in the order they are searched. */
export function modelRoots() {
  const roots = [];
  const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  // Both app-name variants: cudaweb-client in dev, cudaweb when packaged.
  for (const appName of ['cudaweb-client', 'cudaweb']) {
    roots.push(path.join(appData, appName, 'models', 'downloaded'));
  }
  roots.push(path.join(os.homedir(), '.cache', 'huggingface', 'hub'));
  return roots;
}

/** A directory holding a config and at least one weights file. */
export function looksLikeModel(dir) {
  try {
    if (!dir || !fs.existsSync(path.join(dir, 'config.json'))) return false;
    return fs.readdirSync(dir).some((f) => /\.(safetensors|bin|gguf|pt|pth)$/i.test(f));
  } catch (_) {
    return false;
  }
}

/** The checkpoint for a model id, or null when it is not on this machine. */
export function resolveModelPath(modelId, modelPath) {
  // The page already knows the path from the same scan that filled its picker,
  // so trusting it when it checks out avoids resolving anything at all.
  if (looksLikeModel(modelPath)) return modelPath;

  if (!modelId) return null;

  const looksAbsolute = /^[a-zA-Z]:/.test(modelId) || modelId.startsWith('/');
  if (looksAbsolute && looksLikeModel(modelId)) return modelId;

  for (const root of modelRoots()) {
    const candidate = path.join(root, ...modelId.split(/[\\/]/));
    if (looksLikeModel(candidate)) return candidate;
  }
  return null;
}
