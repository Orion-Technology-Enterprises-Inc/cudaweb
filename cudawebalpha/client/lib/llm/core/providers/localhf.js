/**
 * Local HF provider (CUDA / PyTorch).
 *
 * Ported from the Local HF (CUDA) provider this app used on Apple Silicon. Same design:
 * a long-lived Python worker per model, spoken to over stdio in JSON Lines,
 * so a model is loaded into VRAM once and reused across callers.
 *
 * Use this - rather than Ollama - when the target is a raw Hugging Face repo
 * or one of the user's own LoRA adapters, neither of which Ollama can serve
 * without a GGUF conversion first.
 */
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');
const BaseClient = require('./base.js');
const { getStopTokensForModel } = require('./stop-tokens.js');

const DEFAULT_TIMEOUT_MS = 300000; // 5 min for dataset generation

/** One worker per model path; shared across all callers. */
const _pool = new Map();
const _creationPromise = new Map();

function randomId() {
  return `localhf-${Date.now()}-${Math.random().toString(36).slice(2, 11)}`;
}

function _normalizeModelPath(config) {
  return (config.model || config.modelId || config.modelName || '').trim();
}

function _poolRemoveDead(key) {
  _pool.delete(key);
  _creationPromise.delete(key);
}

/**
 * Get or create a single LocalHFClient for the given model (load once, reuse).
 * All callers share one worker per model so a 7B is never loaded twice.
 */
async function getOrCreateLocalHFClient(config) {
  const key = _normalizeModelPath(config);
  if (!key) throw new Error('Local HF model path is empty');
  const existing = _pool.get(key);
  if (existing && existing._worker && !existing._worker.killed) return existing;
  if (_creationPromise.has(key)) return _creationPromise.get(key);
  const promise = (async () => {
    const onExit = () => _poolRemoveDead(key);
    const client = new LocalHFClient(config, key, onExit);
    try {
      await client._ensureWorker();
    } catch (err) {
      // The in-flight entry has to be cleared on failure too. It used to be
      // deleted only on the success path, so one failed load - a load timeout,
      // a card busy with another model, a worker that died on startup - left a
      // permanently rejected promise under this key. Every later attempt to
      // use that model returned the same stale rejection without respawning
      // anything, so the model could not be loaded again until the app was
      // restarted, and the message named the original failure rather than
      // anything currently true.
      _creationPromise.delete(key);
      throw err;
    }
    _pool.set(key, client);
    _creationPromise.delete(key);
    return client;
  })();
  _creationPromise.set(key, promise);
  return promise;
}

/**
 * Resolve path to the local-HF worker Python script.
 */
function getWorkerScriptPath() {
  // Check process.resourcesPath for packaged Electron app
  if (process.resourcesPath) {
    const fromResources = path.join(process.resourcesPath, 'python/services/cuda_llm_worker.py');
    if (fs.existsSync(fromResources)) return fromResources;
  }

  const fromCwd = path.resolve(process.cwd(), 'python/services/cuda_llm_worker.py');
  if (fs.existsSync(fromCwd)) return fromCwd;
  const fromLib = path.resolve(__dirname, '../../../../python/services/cuda_llm_worker.py');
  if (fs.existsSync(fromLib)) return fromLib;
  return process.env.CUDAWEB_LOCALHF_WORKER_SCRIPT || fromCwd;
}

/**
 * Project root: directory that contains the "python" folder (where the worker script lives).
 * Derived from worker path so venv lookup works regardless of process.cwd() (e.g. in Electron or when API runs from another dir).
 */
function getProjectRootFromWorker() {
  const workerPath = getWorkerScriptPath();
  const servicesDir = path.dirname(workerPath); // .../python/services
  const pythonDir = path.dirname(servicesDir); // .../python
  return path.dirname(pythonDir); // project root
}

/**
 * Resolve Python executable for the worker.
 * Prefer: config → CUDAWEB_LOCALHF_PYTHON_PATH → project venv (python/venv, .venv) → Electron runtime → python3.
 * Venv is resolved relative to the worker script's project root so batch/question generation uses the same venv even when process.cwd() differs.
 * The runtime venv already carries torch + transformers - it is the same venv the trainer
 * uses - so unlike the old Local HF (CUDA) path no separate interpreter is normally needed.
 */
function getPythonPath(config) {
  if (config && config.pythonPath) return config.pythonPath;
  if (config && config.localHfPythonPath) return config.localHfPythonPath;
  if (process.env.CUDAWEB_LOCALHF_PYTHON_PATH) return process.env.CUDAWEB_LOCALHF_PYTHON_PATH;
  // Set by Electron main so API routes can use runtime venv without requiring electron/runtime-manager
  const runtimePath = process.env.CUDAWEB_RUNTIME_PYTHON_PATH;
  if (runtimePath && fs.existsSync(runtimePath)) return runtimePath;

  const isWin = process.platform === 'win32';
  const pythonName = isWin ? 'python.exe' : 'python3';
  const binDir = isWin ? 'Scripts' : 'bin';

  // Prefer project root derived from worker path (reliable when cwd differs, e.g. Electron)
  const projectRoot = getProjectRootFromWorker();
  const venvCandidates = [
    path.join(projectRoot, 'python', 'venv', binDir, pythonName),
    path.join(projectRoot, '.venv', binDir, pythonName),
    path.join(projectRoot, 'venv', binDir, pythonName)
  ];
  for (const p of venvCandidates) {
    if (fs.existsSync(p)) return p;
  }

  // Check venv in process.resourcesPath (packaged Electron app)
  if (process.resourcesPath) {
    const resourcesVenv = path.join(process.resourcesPath, 'python', 'venv', binDir, pythonName);
    if (fs.existsSync(resourcesVenv)) return resourcesVenv;
  }

  // Fallback: same paths relative to process.cwd() (e.g. when run from project root in dev)
  const cwd = process.cwd();
  if (cwd !== projectRoot) {
    const cwdCandidates = [
      path.join(cwd, 'python', 'venv', binDir, pythonName),
      path.join(cwd, '.venv', binDir, pythonName),
      path.join(cwd, 'venv', binDir, pythonName)
    ];
    for (const p of cwdCandidates) {
      if (fs.existsSync(p)) return p;
    }
  }

  try {
    const { app } = require('electron');
    if (app && typeof app.isPackaged === 'boolean') {
      const runtime = require('../../../../electron/modules/runtime-manager');
      // Use getRuntimePythonPath (non-throwing); use it only if venv exists (bootstrap may not have completed yet)
      if (typeof runtime.getRuntimePythonPath === 'function') {
        const p = runtime.getRuntimePythonPath();
        if (p && fs.existsSync(p)) return p;
      }
    }
  } catch (_) {
    // Not in Electron or runtime-manager not available
  }

  // The venv bootstrap actually creates, looked up by its own path.
  //
  // Everything above depends on either Electron being importable or
  // CUDAWEB_RUNTIME_PYTHON_PATH having been exported by the main process.
  // Where neither holds - a Next route running outside Electron, a worker
  // started before main set the variable - resolution fell straight through to
  // the literal 'python3', which does not exist on Windows. The result was
  // `spawn python3 ENOENT`, which reads like a missing Python installation
  // rather than a lookup that never considered the interpreter sitting in the
  // user's data directory.
  for (const runtimeVenv of runtimeVenvCandidates(binDir, pythonName)) {
    if (fs.existsSync(runtimeVenv)) return runtimeVenv;
  }

  // Last resort has to be spellable on this platform: Windows installs
  // `python.exe`, and ships no `python3` at all.
  return isWin ? 'python' : 'python3';
}

/**
 * Where `bootstrap` puts the runtime venv, per platform.
 * Mirrors the user-data directory python/services/path_utils.py resolves to.
 */
function runtimeVenvCandidates(binDir, pythonName) {
  const home = os.homedir();
  const roots = [];

  if (process.platform === 'win32') {
    if (process.env.APPDATA) roots.push(path.join(process.env.APPDATA, 'cudaweb'));
    roots.push(path.join(home, 'AppData', 'Roaming', 'cudaweb'));
  } else if (process.platform === 'darwin') {
    roots.push(path.join(home, 'Library', 'Application Support', 'cudaweb'));
  } else {
    roots.push(path.join(process.env.XDG_CONFIG_HOME || path.join(home, '.config'), 'cudaweb'));
  }

  return roots.map(root => path.join(root, 'runtime', 'venv', 'venv', binDir, pythonName));
}

class LocalHFClient extends BaseClient {
  constructor(config, _poolKey, _onPoolExit) {
    super(config);
    this._config = config;
    this._worker = null;
    this._loadPromise = null;
    this._pending = new Map(); // id -> { resolve, reject }
    this._buffer = '';
    this._modelPath = this.model || config.modelId || config.modelName || '';
    this._placement = null;
    this._onPoolExit = typeof _onPoolExit === 'function' ? _onPoolExit : null;
  }

  _getModel() {
    // Inference happens in the Python worker, not through the AI SDK
    return { modelName: this.model };
  }

  _ensureWorker() {
    if (this._worker && !this._worker.killed) return this._loadPromise;
    this._worker = null;
    this._loadPromise = this._spawnAndLoad();
    return this._loadPromise;
  }

  async _spawnAndLoad() {
    const pythonPath = getPythonPath(this._config);
    const workerPath = getWorkerScriptPath();
    if (!fs.existsSync(workerPath)) {
      throw new Error(
        `local-HF worker script not found at ${workerPath}. Check CUDAWEB_LOCALHF_WORKER_SCRIPT or project layout.`
      );
    }
    this._pythonPath = pythonPath;
    const child = spawn(pythonPath, [workerPath], {
      stdio: ['pipe', 'pipe', 'pipe'],
      cwd: path.dirname(path.dirname(workerPath)) || process.cwd(),
      env: {
        ...process.env,
        // Belt and braces with the worker's own reconfigure(). Python picks
        // the ANSI code page for its streams on Windows, and a model replying
        // with an emoji then crashed the worker on the write.
        PYTHONIOENCODING: 'utf-8',
        PYTHONUTF8: '1',
        // Tracebacks arrive line by line instead of being held in a buffer we
        // only see if the process exits cleanly - which, when it crashes, it
        // does not.
        PYTHONUNBUFFERED: '1'
      }
    });
    this._worker = child;
    this._buffer = '';
    this._pending.clear();

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      this._buffer += chunk;
      let idx = this._buffer.indexOf('\n');
      while (idx !== -1) {
        const line = this._buffer.slice(0, idx).trim();
        this._buffer = this._buffer.slice(idx + 1);
        idx = this._buffer.indexOf('\n');
        if (!line) continue;
        try {
          const msg = JSON.parse(line);
          const id = msg.id;
          const pending = this._pending.get(id);
          if (pending) {
            this._pending.delete(id);
            if (msg.type === 'error') {
              let message = msg.message || msg.code;
              // Only for a genuinely absent package. This used to fire on
              // any message mentioning transformers or torch, so an
              // incompatible bundled-modeling-code error - where the install
              // is complete and correct - was answered with "reinstall your
              // requirements", which changes nothing and hides the real cause.
              const missingDependency =
                /no module named|modulenotfounderror|not installed|cannot find module/i.test(
                  message
                );
              if (this._pythonPath && missingDependency) {
                message +=
                  ` Python used: ${this._pythonPath}. Run: ${this._pythonPath} ` +
                  `-m pip install -r python/requirements-cuda.txt`;
              }
              const err = new Error(message);
              err.code = msg.code;
              pending.reject(err);
            } else if (msg.type === 'loaded' || msg.type === 'result') {
              if (msg.type === 'loaded') {
                // Where the modules actually landed; the caller asked for a
                // split and accelerate rounds it to module boundaries.
                this._placement = {
                  device: msg.device,
                  offload: Boolean(msg.offload),
                  split: msg.split || null,
                  maxMemory: msg.max_memory || null,
                  quantized: Boolean(msg.quantized)
                };
              }
              pending.resolve(msg);
            } else if (msg.type === 'stream_token' || msg.type === 'stream_end') {
              if (pending.stream) pending.stream(msg);
              if (msg.type === 'stream_end') pending.resolve({ done: true });
            }
          }
        } catch (_) {
          // ignore parse errors for non-protocol lines
        }
      }
    });

    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (data) => {
      console.error('[local-hf worker stderr]', data.trim());
    });

    child.on('error', (err) => {
      for (const [, p] of this._pending) p.reject(err);
      this._pending.clear();
      this._worker = null;
    });
    child.on('exit', (code, signal) => {
      if (code !== 0 && code !== null) {
        for (const [, p] of this._pending) {
          p.reject(new Error(`local-HF worker exited with code ${code}${signal ? ` signal ${signal}` : ''}`));
        }
      }
      this._pending.clear();
      this._worker = null;
      if (this._onPoolExit) this._onPoolExit();
    });

    return new Promise((resolve, reject) => {
      const id = randomId();
      // Loading a model is slow, and how slow depends on things this side
      // cannot see: a cold page cache, a 4-bit quantisation pass, a first
      // touch of a 16 GB checkpoint. Two minutes was tight enough that an
      // ordinary first load raced it, and the failure surfaced as the
      // unhelpful "HF worker has stopped" with no indication that the worker
      // was in fact still working.
      const loadTimeoutMs = Number(process.env.CUDAWEB_LOCALHF_LOAD_TIMEOUT_MS) || 900000; // 15 min
      const timeout = setTimeout(() => {
        if (this._pending.has(id)) {
          this._pending.delete(id);
          const looksLikeRepoId = /^[\w.-]+\/[\w.-]+$/.test(this._modelPath || '');
          reject(
            new Error(
              `local-HF worker load timeout after ${Math.round(loadTimeoutMs / 1000)}s for "${this._modelPath}"` +
                (looksLikeRepoId
                  ? ' - this looks like a Hugging Face repo id rather than a local folder, so the worker is ' +
                    'downloading it. Point the model config at the downloaded copy on disk, or wait for the ' +
                    'download to finish and try again.'
                  : ' - the model may be too large for this machine, or the first load is still reading from disk.')
            )
          );
        }
      }, loadTimeoutMs);
      this._pending.set(id, {
        resolve: (msg) => {
          clearTimeout(timeout);
          resolve(msg);
        },
        reject: (err) => {
          clearTimeout(timeout);
          reject(err);
        }
      });
      const loadPayload = { type: 'load', id, model: this._modelPath };
      const adapterPath = this._config.adapterPath || this._config.adapter_path;
      if (adapterPath) loadPayload.adapter_path = adapterPath;
      // Load-time options (VRAM/RAM offload budgets, quantization). Without
      // these the worker always claims the whole card, so a model larger than
      // VRAM could only fail - cudawebDC needs the split.
      const loadOptions = this._config.loadOptions || this._config.load_options;
      if (loadOptions && Object.keys(loadOptions).length) loadPayload.options = loadOptions;
      child.stdin.write(JSON.stringify(loadPayload) + '\n');
    });
  }

  _send(cmd, timeoutMs = DEFAULT_TIMEOUT_MS) {
    return new Promise((resolve, reject) => {
      if (!this._worker || this._worker.killed) {
        reject(new Error('local-HF worker not running'));
        return;
      }
      const id = cmd.id || randomId();
      cmd.id = id;
      let t;
      if (timeoutMs > 0) {
        t = setTimeout(() => {
          if (this._pending.has(id)) {
            this._pending.delete(id);
            this._send({ type: 'cancel', id }).catch(() => {});
            reject(new Error(`Local HF request timeout (${timeoutMs}ms)`));
          }
        }, timeoutMs);
      }
      this._pending.set(id, {
        resolve: (msg) => {
          if (t) clearTimeout(t);
          resolve(msg);
        },
        reject: (err) => {
          if (t) clearTimeout(t);
          reject(err);
        }
      });
      this._worker.stdin.write(JSON.stringify(cmd) + '\n');
    });
  }

  async _sendStream(cmd, onToken, signal, timeoutMs = DEFAULT_TIMEOUT_MS) {
    return new Promise((resolve, reject) => {
      if (!this._worker || this._worker.killed) {
        reject(new Error('local-HF worker not running'));
        return;
      }
      const id = cmd.id || randomId();
      cmd.id = id;
      let t;
      if (timeoutMs > 0) {
        t = setTimeout(() => {
          if (this._pending.has(id)) {
            this._pending.delete(id);
            this._send({ type: 'cancel', id }).catch(() => {});
            reject(new Error(`Local HF stream timeout (${timeoutMs}ms)`));
          }
        }, timeoutMs);
      }
      const onAbort = () => {
        if (this._pending.has(id)) {
          this._pending.delete(id);
          if (t) clearTimeout(t);
          this._send({ type: 'cancel', id }).catch(() => {});
          reject(new Error('Local HF request cancelled'));
        }
      };
      if (signal) {
        if (signal.aborted) return onAbort();
        signal.addEventListener('abort', onAbort, { once: true });
      }
      this._pending.set(id, {
        resolve: (msg) => {
          if (t) clearTimeout(t);
          if (signal) signal.removeEventListener('abort', onAbort);
          resolve(msg);
        },
        reject: (err) => {
          if (t) clearTimeout(t);
          if (signal) signal.removeEventListener('abort', onAbort);
          reject(err);
        },
        stream: (msg) => {
          if (msg.type === 'stream_token' && msg.token) onToken(msg.token);
        }
      });
      this._worker.stdin.write(JSON.stringify(cmd) + '\n');
    });
  }

  /**
   * Shape messages for the worker, keeping image parts intact.
   *
   * This used to flatten any array content down to `content[0].text`, which
   * threw the image away: `getVisionResponse` builds an OpenAI-style
   * `[{type:'text'}, {type:'image_url', image_url:{url}}]` pair, and only the
   * text survived. A local vision model was therefore asked to describe an
   * image it had never been shown, and answered from the prompt alone - which
   * is what image question and answer generation looked like when it "did not
   * load the model properly". The worker had handled image parts all along.
   *
   * Text-only messages still collapse to a plain string, because that is the
   * cheaper path through the worker's chat template.
   */
  _normalizeMessages(messages) {
    return (messages || []).map((m) => {
      const role = m.role || 'user';
      if (typeof m.content === 'string' || !Array.isArray(m.content)) {
        return { role, content: typeof m.content === 'string' ? m.content : '' };
      }

      const parts = [];
      let hasImage = false;
      for (const part of m.content) {
        if (!part || typeof part !== 'object') continue;
        if (part.type === 'text' && typeof part.text === 'string') {
          parts.push({ type: 'text', text: part.text });
        } else if (part.type === 'image' || part.type === 'image_url') {
          // Accept every shape in circulation: {image}, {image_url:'...'},
          // {image_url:{url}}, {url}. The worker resolves a path, an http(s)
          // URL or a data: URI.
          const raw = part.image ?? part.image_url ?? part.url;
          const ref = raw && typeof raw === 'object' ? raw.url : raw;
          if (ref) {
            parts.push({ type: 'image', image: ref });
            hasImage = true;
          }
        }
      }

      if (!hasImage) {
        return { role, content: parts.map((p) => p.text || '').join('\n').trim() };
      }
      return { role, content: parts };
    });
  }

  _optionsToWorker(options) {
    // Same default cap as Ollama when not overridden; allow caller to pass higher for JSON/CoT tasks
    const modelNameLower = (this.model || '').toLowerCase();
    const isQwen = modelNameLower.includes('qwen');
    const defaultCap = isQwen ? 512 : 2048;
    const rawMax =
      options.max_tokens ??
      options.maxTokens ??
      this.modelConfig.max_tokens ??
      (isQwen ? 512 : 1024);
    const callerSetMax = options.max_tokens !== undefined || options.maxTokens !== undefined;
    const max_tokens = callerSetMax ? Math.min(rawMax, 4096) : Math.min(rawMax, defaultCap);

    return {
      temperature: options.temperature ?? this.modelConfig.temperature,
      top_p: options.top_p ?? options.topP ?? this.modelConfig.top_p,
      max_tokens,
      repeat_penalty:
        options.repeat_penalty ??
        options.repetition_penalty ??
        this.modelConfig.repeat_penalty,
      stop: options.stop || getStopTokensForModel(this.model)
    };
  }

  async chat(messages, options = {}) {
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    let lastErr;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        await this._ensureWorker();
        const id = randomId();
        const msg = await this._send(
          {
            type: 'generate',
            id,
            messages: this._normalizeMessages(messages),
            options: this._optionsToWorker({ ...this.modelConfig, ...options })
          },
          timeoutMs
        );
        // Worker sends { type: 'result', id, text }. Ensure text is always a string for getResponse -> extractJsonFromLLMOutput
        const text =
          typeof msg.text === 'string'
            ? msg.text
            : msg.text != null
              ? String(msg.text)
              : '';
        return { text, reasoning: undefined };
      } catch (err) {
        lastErr = err;
        this._worker = null;
        this._loadPromise = null;
        if (attempt === 1) break;
      }
    }
    const msg = lastErr.message || lastErr.code || 'Local HF generation failed';
    throw new Error(msg);
  }

  async chatStream(messages, options = {}) {
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    await this._ensureWorker();
    const id = randomId();
    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      start: (controller) => {
        this._sendStream(
          {
            type: 'stream',
            id,
            messages: this._normalizeMessages(messages),
            options: this._optionsToWorker({ ...this.modelConfig, ...options })
          },
          (token) => controller.enqueue(encoder.encode(token)),
          options.signal,
          timeoutMs
        )
          .then(() => controller.close())
          .catch((err) => controller.error(err));
      }
    });
    return new Response(stream, {
      headers: { 'Content-Type': 'text/plain', 'Cache-Control': 'no-cache', Connection: 'keep-alive' }
    });
  }

  async chatStreamAPI(messages, options = {}) {
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    let attempt = 0;
    while (true) {
      try {
        await this._ensureWorker();
        const id = randomId();
        const encoder = new TextEncoder();
        const stream = new ReadableStream({
          start: (controller) => {
            const onToken = (token) => controller.enqueue(encoder.encode(token));
            this._sendStream(
              {
                type: 'stream',
                id,
                messages: this._normalizeMessages(messages),
                options: this._optionsToWorker({ ...this.modelConfig, ...options })
              },
              onToken,
              options.signal,
              timeoutMs
            )
              .then(() => controller.close())
              .catch((err) => controller.error(err));
          }
        });
        return new Response(stream, {
          headers: { 'Content-Type': 'text/plain', 'Cache-Control': 'no-cache', Connection: 'keep-alive' }
        });
      } catch (err) {
        this._worker = null;
        this._loadPromise = null;
        attempt++;
        if (attempt >= 2) throw err;
      }
    }
  }
}

module.exports = LocalHFClient;
module.exports.LocalHFClient = LocalHFClient;
module.exports.getOrCreateLocalHFClient = getOrCreateLocalHFClient;
module.exports.getLoadedLocalHFClient = (modelPath) => _pool.get((modelPath || '').trim()) || null;
/**
 * Every model this process currently has resident, and where it was placed.
 *
 * The pool is the only record of what is servable right now: a model is in it
 * because a worker is alive holding its weights. The model listing needs
 * exactly that - a checkpoint sitting on disk cannot answer a completion, and
 * one that is loaded can, whichever page happened to load it.
 */
module.exports.listLoadedLocalHFModels = () =>
  [..._pool.entries()].map(([modelPath, client]) => ({
    modelPath,
    modelId: client?.config?.modelId || client?.config?.model || modelPath,
    placement: client?._placement || null
  }));
module.exports.releaseLocalHFClient = (modelPath) => {
  const key = (modelPath || '').trim();
  const client = _pool.get(key);
  if (!client) return false;
  try {
    client._worker?.kill();
  } catch (_) {
    /* already gone */
  }
  _poolRemoveDead(key);
  return true;
};
module.exports.getOrCreateLocalHFClient = getOrCreateLocalHFClient;