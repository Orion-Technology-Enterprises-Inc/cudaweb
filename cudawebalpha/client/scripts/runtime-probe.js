/**
 * What "the Python runtime is ready" actually has to mean.
 *
 * THE FAILURE THIS EXISTS FOR
 * ---------------------------
 * Readiness was checked with `import torch, transformers, peft, ...`. That
 * looks thorough and is very nearly meaningless for transformers 5, whose
 * `__init__.py` is a lazy loader: importing the package binds names without
 * importing any of the submodules behind them. A half-written install passes
 * that check, so the app declared the runtime ready, started the block server,
 * and the first real use failed with
 *
 *     ImportError: cannot import name 'AutoConfig' from 'transformers'
 *
 * which reads like a version incompatibility and is nothing of the kind - the
 * package was simply still being written to disk.
 *
 * So the probe FROM-imports the symbols the app actually calls. Every one of
 * them forces the lazy loader to resolve a real submodule off disk, which is
 * the only way to find out whether the install finished.
 */

/**
 * Symbols, not modules.
 *
 * Chosen to be what this app genuinely uses - the model loading path in
 * cudawebDC/server/backend.py and python/services/cuda_llm_worker.py - so a
 * runtime that passes this can serve a model, and one that cannot is caught
 * here instead of at the first inference.
 */
const PROBE_IMPORTS = [
  'import torch',
  'from transformers import AutoConfig, AutoTokenizer, AutoModelForCausalLM',
  'from safetensors.torch import load_file',
  'import accelerate',
  'import peft'
];

/** A one-liner for `python -c`. Prints a line the caller can look for. */
function probeSource() {
  return [
    ...PROBE_IMPORTS,
    // Touching a torch attribute as well: an interrupted torch install can
    // import and then fail on its first real use, which is the same class of
    // half-finished as the transformers case above.
    'torch.zeros(1)',
    'print("runtime-probe-ok")'
  ].join('; ');
}

/** Did the probe actually succeed, or merely exit zero? */
function probePassed(stdout) {
  return String(stdout || '').includes('runtime-probe-ok');
}

module.exports = { PROBE_IMPORTS, probeSource, probePassed };
