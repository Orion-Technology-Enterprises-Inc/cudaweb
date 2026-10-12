/**
 * NVIDIA Personal AI Router (PAIR) - detection and engine registration.
 *
 * PAIR (github.com/NVIDIA/Personal-AI-Router) pairs RTX PCs and DGX Sparks on
 * one LAN and presents two local facades that route each request to one node:
 *
 *   11434  Ollama-compatible   (the real Ollama engine moves to 11435)
 *   1234   LM Studio / OpenAI-compatible (the real LM Studio moves to 1235)
 *
 * Both facades accept plaintext only from LOOPBACK; machines talk to each
 * other over PAIR's own pin-based mTLS. So a cudaweb node never dials another
 * machine's PAIR port - it uses the PAIR on its own machine, and PAIR carries
 * the request to whichever paired node has the model.
 *
 * cudaweb works with PAIR through OLLAMA. Requests go to PAIR's Ollama facade
 * on this machine, which routes them to whichever paired machine has the
 * model; models cudaweb trains are published to this machine's Ollama engine
 * (localOllamaEngineUrl), which makes them available to the whole cluster.
 * PAIR's cluster also decides cudaweb's node network - see ./cluster.js.
 *
 * OPTIONAL, NOT NEEDED WITH OLLAMA: cudaweb can also join PAIR as an ENGINE,
 * for serving a model split across machines. PAIR ships engine definitions as JSON
 * manifests and overlays per-user manifests from <PAIR data>/engines/ onto
 * them. Today PAIR only routes to its two built-in engine types, so the
 * manifest this writes places cudaweb in the LM Studio slot: PAIR starts,
 * health-checks and routes to cudaweb exactly as it would to LM Studio. What
 * cudaweb serves behind that slot can be a model spread over several machines
 * on a Tailscale overlay - reach PAIR's LAN-only discovery does not have.
 *
 * The file sorts after PAIR's own port override (lmstudio.json) so it wins.
 * PAIR reads manifests at service start, so PAIR must be restarted after
 * registering or unregistering.
 *
 * CommonJS on purpose: the Electron main process requires it and Next routes
 * import it.
 */

const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

/** Where cudaweb's PAIR engine adapter listens. Loopback only. */
const CUDAWEB_ENGINE_PORT = Number(process.env.CUDAWEB_PAIR_ENGINE_PORT) || 31334;

const PAIR_OLLAMA_FACADE = 11434;
const PAIR_OLLAMA_ENGINE = 11435;
const PAIR_OPENAI_FACADE = 1234;

const MANIFEST_FILE = 'zz-cudaweb-engine.json';

/** PAIR's per-user data directory (mirrors services/shared/appdir). */
function pairDataDir() {
  const home = os.homedir();
  if (process.platform === 'win32') {
    const base = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    return path.join(base, 'Nvidia Corporation', 'Personal AI Router');
  }
  if (process.platform === 'darwin') {
    return path.join(home, 'Library', 'Application Support', 'Nvidia Corporation', 'Personal AI Router');
  }
  const base = process.env.XDG_CONFIG_HOME || path.join(home, '.config');
  return path.join(base, 'Nvidia Corporation', 'Personal AI Router');
}

function engineOverrideDir() {
  return path.join(pairDataDir(), 'engines');
}

function manifestPath() {
  return path.join(engineOverrideDir(), MANIFEST_FILE);
}

/** A saved proxy port, read leniently: the file format is PAIR's, not ours. */
function readSavedPort(fileName) {
  try {
    const raw = fs.readFileSync(path.join(pairDataDir(), fileName), 'utf8');
    try {
      const parsed = JSON.parse(raw);
      const port = typeof parsed === 'number' ? parsed : parsed?.port;
      if (Number.isInteger(port) && port > 0 && port < 65536) return port;
    } catch (_) {
      /* fall through to a bare number */
    }
    const match = raw.match(/\d{2,5}/);
    return match ? Number(match[0]) : null;
  } catch (_) {
    return null;
  }
}

/** GET on loopback; resolves {ok, status, body, headers} and never throws. */
function probe(port, urlPath, timeoutMs = 1500) {
  return new Promise((resolve) => {
    const req = http.get(
      { host: '127.0.0.1', port, path: urlPath, timeout: timeoutMs },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          if (body.length < 65536) body += chunk;
        });
        res.on('end', () =>
          resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode, body, headers: res.headers })
        );
      }
    );
    req.on('timeout', () => {
      req.destroy();
      resolve({ ok: false, status: 0, body: '', headers: {} });
    });
    req.on('error', () => resolve({ ok: false, status: 0, body: '', headers: {} }));
  });
}

function modelIdsFrom(body) {
  try {
    const parsed = JSON.parse(body);
    if (Array.isArray(parsed?.data)) return parsed.data.map((m) => m.id).filter(Boolean);
    if (Array.isArray(parsed?.models)) return parsed.models.map((m) => m.name || m.model || m.key).filter(Boolean);
  } catch (_) {
    /* not JSON */
  }
  return [];
}

/**
 * What PAIR looks like on this machine right now.
 *
 * "installed" is PAIR's data directory existing; "running" is its facades
 * answering. They are reported separately because each means something
 * different to fix: not installed is a download, installed-but-not-running
 * is PAIR's service being stopped.
 */
async function pairStatus() {
  const dataDir = pairDataDir();
  const installed = fs.existsSync(dataDir);

  const ollamaPort = readSavedPort('proxy-port.json') || PAIR_OLLAMA_FACADE;
  const openaiPort = readSavedPort('lmstudio-proxy-port.json') || PAIR_OPENAI_FACADE;

  const [ollamaTags, openaiModels, engine] = await Promise.all([
    probe(ollamaPort, '/api/tags'),
    probe(openaiPort, '/v1/models'),
    probe(CUDAWEB_ENGINE_PORT, '/v1/models')
  ]);

  let registered = false;
  try {
    registered = fs.existsSync(manifestPath());
  } catch (_) {
    registered = false;
  }

  // Which engines PAIR has switched on here, and the cluster it is in.
  // Required lazily: cluster.js requires this file.
  let engines = null;
  let cluster = null;
  try {
    const state = JSON.parse(fs.readFileSync(path.join(dataDir, 'engine-bin', 'engine-state.json'), 'utf8'));
    engines = state && typeof state.engines === 'object' ? state.engines : null;
  } catch (_) {
    engines = null;
  }
  try {
    const read = require('./cluster').readCluster();
    if (read) {
      cluster = {
        id: read.clusterId,
        name: read.name,
        members: read.members.map((m) => ({ name: m.name, ip: m.ip, isSelf: m.isSelf }))
      };
    }
  } catch (_) {
    cluster = null;
  }

  return {
    installed,
    dataDir,
    running: ollamaTags.ok || openaiModels.ok,
    // cudaweb works with PAIR through Ollama: PAIR's Ollama facade (11434)
    // routes to every paired machine's Ollama. LM Studio is not needed; the
    // LM Studio slot is only for the optional cudaweb engine below.
    ready: ollamaTags.ok,
    engines,
    cluster,
    ollama: {
      url: `http://127.0.0.1:${ollamaPort}`,
      answering: ollamaTags.ok,
      models: ollamaTags.ok ? modelIdsFrom(ollamaTags.body) : []
    },
    openai: {
      url: `http://127.0.0.1:${openaiPort}/v1`,
      answering: openaiModels.ok,
      models: openaiModels.ok ? modelIdsFrom(openaiModels.body) : []
    },
    cudawebEngine: {
      url: `http://127.0.0.1:${CUDAWEB_ENGINE_PORT}/v1`,
      answering: engine.ok,
      models: engine.ok ? modelIdsFrom(engine.body) : [],
      registered,
      manifestPath: manifestPath()
    }
  };
}

/**
 * Where to send Ollama WRITES (create / delete / pull) on this machine.
 *
 * Through PAIR, 11434 is a router: a request with no eligible model owner goes
 * to whichever paired node its scheduler ranks first. On one machine that is
 * this machine (verified against PAIR 0.1.1: /api/create through 11434 landed
 * on 127.0.0.1:11435), but with a second node paired, publishing a newly
 * trained model could land it on SOMEONE ELSE'S computer. Writes therefore go
 * to the local engine PAIR runs on 11435 when PAIR is present, and to 11434
 * when it is not.
 */
async function localOllamaEngineUrl() {
  if (process.env.OLLAMA_ENGINE_ENDPOINT) return process.env.OLLAMA_ENGINE_ENDPOINT.replace(/\/+$/, '');
  if (fs.existsSync(pairDataDir())) {
    const engine = await probe(PAIR_OLLAMA_ENGINE, '/api/version', 800);
    if (engine.ok) return `http://127.0.0.1:${PAIR_OLLAMA_ENGINE}`;
  }
  return (process.env.OLLAMA_ENDPOINT || `http://127.0.0.1:${PAIR_OLLAMA_FACADE}`).replace(/\/+$/, '');
}

/**
 * The engine manifest that places cudaweb in PAIR's LM Studio slot.
 *
 * Deep-merged by PAIR onto its bundled lmstudio manifest: objects merge, arrays
 * and scalars replace, and null clears. Everything LM Studio-specific that
 * could run is replaced - in particular the bundled uninstall, which deletes
 * ~/.lmstudio, and delete_model, which removes files under the models
 * directory. Neither may ever run against a cudaweb install.
 *
 * @param {string} exePath The cudaweb executable (process.execPath when packaged).
 */
function buildEngineManifest(exePath) {
  const isWin = process.platform === 'win32';
  // PAIR runs each start command to completion, so the launcher must return
  // at once rather than for as long as cudaweb runs. `cmd /c start ""` would
  // do that, but Go re-quotes the empty title and cmd then misreads it.
  const launch = isWin
    ? [
        'powershell.exe', '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command',
        `Start-Process -FilePath '${exePath.replace(/'/g, "''")}' -ArgumentList '--pair-engine'`
      ]
    : ['/bin/sh', '-c', `nohup "${exePath}" --pair-engine >/dev/null 2>&1 &`];
  const stop = [exePath, '--pair-engine-stop'];

  const platformBlock = {
    detect: [exePath],
    install: { fetch: null, run: null, script: null, mode: 'user' },
    uninstall: { run: stop },
    runtime: { cli: exePath }
  };
  const platforms = {};
  for (const key of ['windows/amd64', 'windows/arm64', 'linux/amd64', 'linux/arm64', 'darwin/arm64', 'darwin/amd64']) {
    platforms[key] = platformBlock;
  }

  const unsupported = (what) => ({
    description: `${what} is managed in the cudaweb app, not through PAIR.`,
    cmd: null,
    model_resolution: '',
    remove_path: null,
    restart_after: false,
    http: { method: 'POST', path: '/api/v1/unsupported' }
  });

  return {
    engine: 'lmstudio',
    display_name: 'cudaweb',
    manifest_version: 1,
    detect: [exePath],
    install: { fetch: null, run: null, script: null, mode: 'user' },
    uninstall: { run: stop },
    runtime: {
      mode: 'command',
      port: CUDAWEB_ENGINE_PORT,
      bind: '127.0.0.1',
      start: [launch],
      stop: { cmd: stop },
      ready: { http: 'http://127.0.0.1:{port}/v1/models', status: 200, timeout_s: 180 },
      health: { http: 'http://127.0.0.1:{port}/v1/models', status: 200, interval_s: 10 }
    },
    platforms,
    actions: {
      list_models: {
        description: 'Models cudaweb can serve right now, on this machine or across its cluster.',
        cmd: null,
        http: { method: 'GET', path: '/api/v1/models' },
        result: { array: 'models', field: 'key' }
      },
      loaded_models: {
        description: 'Models resident in cudaweb (every listed model is loaded).',
        cmd: null,
        http: { method: 'GET', path: '/api/v1/models' },
        result: { array: 'models', field: 'key', match: { field: 'loaded_instances', nonempty: true } }
      },
      chat: {
        description: 'OpenAI-compatible chat completion.',
        cmd: null,
        http: { method: 'POST', path: '/v1/chat/completions', body_schema: { model: 'string', messages: 'array' } }
      },
      list_downloaded: {
        description: 'Models cudaweb can serve.',
        cmd: null,
        http: { method: 'GET', path: '/api/v1/models' }
      },
      pull_model: unsupported('Downloading models'),
      load_model: unsupported('Loading and placing models'),
      unload_model: unsupported('Unloading models'),
      delete_model: unsupported('Deleting models')
    },
    // Not read by PAIR; lets a person (or cudaweb) recognise the file.
    x_cudaweb: {
      written_by: 'cudaweb',
      written_at: new Date().toISOString(),
      executable: exePath,
      engine_url: `http://127.0.0.1:${CUDAWEB_ENGINE_PORT}/v1`
    }
  };
}

/** Write the manifest. Returns {ok, path, error}. */
function registerWithPair(exePath) {
  if (!exePath) return { ok: false, error: 'no executable path' };
  if (!fs.existsSync(pairDataDir())) {
    return { ok: false, error: `NVIDIA PAIR is not installed for this user (${pairDataDir()} does not exist).` };
  }
  try {
    fs.mkdirSync(engineOverrideDir(), { recursive: true });
    const file = manifestPath();
    fs.writeFileSync(file, JSON.stringify(buildEngineManifest(exePath), null, 2), 'utf8');
    return { ok: true, path: file };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

/** Remove the manifest; PAIR falls back to its own LM Studio engine. */
function unregisterFromPair() {
  try {
    const file = manifestPath();
    if (fs.existsSync(file)) fs.unlinkSync(file);
    return { ok: true, path: file };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

module.exports = {
  CUDAWEB_ENGINE_PORT,
  PAIR_OLLAMA_FACADE,
  PAIR_OLLAMA_ENGINE,
  PAIR_OPENAI_FACADE,
  pairDataDir,
  engineOverrideDir,
  manifestPath,
  pairStatus,
  localOllamaEngineUrl,
  buildEngineManifest,
  registerWithPair,
  unregisterFromPair
};
