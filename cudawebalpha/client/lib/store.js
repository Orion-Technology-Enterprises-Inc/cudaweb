import { atom } from 'jotai';
import { atomWithStorage } from 'jotai/utils';

// 模型配置列表
export const MODEL_CONFIG_LIST_KEY = 'modelConfigList';
export const SELECTED_MODEL_INFO_KEY = 'selectedModelInfo';

export const modelConfigListAtom = atomWithStorage(MODEL_CONFIG_LIST_KEY, []);
export const selectedModelInfoAtom = atomWithStorage(SELECTED_MODEL_INFO_KEY, null);

/**
 * Read a value these atoms persisted, without trusting what is in the slot.
 *
 * Three things can be sitting under one of these keys, and only one of them is
 * a value:
 *
 *   missing       nobody has written it yet - a fresh install, a cleared
 *                 profile, or a project opened before the layout finished its
 *                 first fetch. `JSON.parse(null)` quietly returns null rather
 *                 than throwing, so this surfaced later as "Cannot read
 *                 properties of null (reading 'find')".
 *   "undefined"   the literal four-letter string. `atomWithStorage` stores
 *                 `JSON.stringify(value)`, and stringify of `undefined` is
 *                 `undefined`, which `setItem` coerces to text. One API
 *                 response missing its `data` field writes this, and from then
 *                 on every read throws `Unexpected token 'u', "undefined" is
 *                 not valid JSON` - on every project open, permanently,
 *                 because nothing overwrites a key it cannot read.
 *   valid JSON    the intended case.
 *
 * A bad slot is cleared as it is found. Leaving it would mean the error
 * outlives whatever caused it, which is what made this look like corruption
 * rather than a one-off failed fetch.
 */
export function readStoredValue(key, fallback) {
  if (typeof window === 'undefined') return fallback;

  let raw;
  try {
    raw = window.localStorage.getItem(key);
  } catch (_) {
    // Private mode, disabled storage, quota errors on read.
    return fallback;
  }

  if (raw === null || raw === '' || raw === 'undefined') return fallback;

  try {
    const parsed = JSON.parse(raw);
    return parsed === null || parsed === undefined ? fallback : parsed;
  } catch (_) {
    try {
      window.localStorage.removeItem(key);
    } catch (_) {
      /* nothing more to do */
    }
    return fallback;
  }
}

/** The configured models, always an array - callers .filter and .find on it. */
export function readModelConfigList() {
  const value = readStoredValue(MODEL_CONFIG_LIST_KEY, []);
  return Array.isArray(value) ? value : [];
}

/** The selected model, or null. Never a bare string or a broken object. */
export function readSelectedModelInfo() {
  const value = readStoredValue(SELECTED_MODEL_INFO_KEY, null);
  return value && typeof value === 'object' ? value : null;
}

// Model loading states - tracks which models are currently being loaded
export const modelLoadingStatesAtom = atom({});

// Recently used models - stores model IDs in order of recent usage
export const recentlyUsedModelsAtom = atomWithStorage('recentlyUsedModels', []);

// Loaded Ollama models - tracks which models are loaded in Ollama
export const loadedOllamaModelsAtom = atom([]);

// Trained models being served by the Local HF worker rather than Ollama.
//
// Kept separate from loadedOllamaModelsAtom because that one is replaced
// wholesale from `/api/tags` every few seconds; anything not known to Ollama
// put there would vanish on the next poll. Persisted, because unlike an Ollama
// import there is no external registry to re-read it from on the next launch.
export const loadedLocalModelsAtom = atomWithStorage('loadedLocalModels', []);
