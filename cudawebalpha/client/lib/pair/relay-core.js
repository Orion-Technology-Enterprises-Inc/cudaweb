/**
 * PAIR relay v1 — Ollama models between PAIR machines on different networks.
 *
 * SHARED FILE. An identical copy lives in alphaweb (lib/pair/relay-core.js)
 * and cudaweb (cudawebalpha/client/lib/pair/relay-core.js). Change both
 * together; the protocol is described in docs/PAIR_RELAY.md in each repo.
 *
 * WHY
 * ---
 * Stock NVIDIA PAIR routes Ollama requests only to paired machines it finds
 * over mDNS, which does not cross Tailscale or other routed networks. PAIR can
 * still PAIR across them (typed address + PIN), so both machines hold each
 * other's pinned certificate. This relay uses that trust, and stock PAIR only
 * through its loopback router, so no PAIR build is changed or shipped:
 *
 *   caller app ── signed HTTP over Tailscale/LAN ──► peer app :1717
 *                                                     └─► peer's own PAIR router
 *                                                         127.0.0.1:11434
 *
 * RULES
 * -----
 *   - PAIR's files are read, never written. The PAIR private key is read only
 *     to sign requests; it is never logged, returned or sent.
 *   - Every relayed request is signed with the caller's PAIR key over method,
 *     path, cluster, both PAIR ids, a timestamp, a single-use nonce and the
 *     SHA-256 of the body, and verified against the certificate PAIR pinned for
 *     a current member of the same cluster.
 *   - A relay forwards only to its own machine's PAIR router and never onward,
 *     so requests cannot loop between sites.
 *   - Responses are not signed. Run the relay over Tailscale (WireGuard) or a
 *     LAN you trust.
 *
 * CommonJS and dependency-free: required by Electron main and Next routes.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const RELAY_VERSION = 1;
const SIGNING_DOMAIN = 'pair-relay/v1';
const RELAY_BASE = '/api/pair-relay/v1';
const PATHS = {
  identity: `${RELAY_BASE}/identity`,
  models: `${RELAY_BASE}/models`,
  chat: `${RELAY_BASE}/chat/completions`
};
const HEADERS = {
  from: 'x-pair-relay-from',
  to: 'x-pair-relay-to',
  cluster: 'x-pair-relay-cluster',
  time: 'x-pair-relay-time',
  nonce: 'x-pair-relay-nonce',
  signature: 'x-pair-relay-signature'
};
const MAX_CLOCK_SKEW_MS = 60_000;
const MAX_BODY_BYTES = 16 * 1024 * 1024;
const PROBE_TIMEOUT_MS = 2500;
const MODELS_TIMEOUT_MS = 6000;
const PEER_CACHE_MS = 20_000;
const UUID_RE = /^[0-9a-f-]{36}$/i;

/** Port both apps serve the relay on (their app server). */
function relayPort() {
  const port = Number(process.env.PAIR_RELAY_PORT);
  return Number.isInteger(port) && port > 0 && port < 65536 ? port : 1717;
}

/** This machine's PAIR Ollama router. PAIR accepts plaintext here from loopback only. */
function routerUrl() {
  return (process.env.PAIR_RELAY_ROUTER_URL || 'http://127.0.0.1:11434').replace(/\/+$/, '');
}

function readJson(dir, ...parts) {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, ...parts), 'utf8'));
  } catch (_) {
    return null;
  }
}

/**
 * This machine's PAIR cluster from PAIR's own files, or null when it is in
 * none: { clusterId, name, self: { uuid, name }, members: [{ uuid, name, ip, isSelf }] }.
 * Only confirmed members of this cluster that are not tombstoned count.
 */
function readCluster(pairDir) {
  if (!pairDir) return null;
  const settings = readJson(pairDir, 'settings.json');
  const identity = readJson(pairDir, 'cluster', 'identity.json') || readJson(pairDir, 'node-id.json');
  const members = readJson(pairDir, 'cluster', 'members.json');
  const clusterId = settings?.cluster_id || null;
  const selfUuid = identity?.node_uuid || null;
  if (!clusterId || !selfUuid || !Array.isArray(members)) return null;
  const tombstones = readJson(pairDir, 'cluster', 'tombstones.json');
  const removed = new Set(
    (Array.isArray(tombstones) ? tombstones : [])
      .map(t => (typeof t === 'string' ? t : t?.nodeUuid || t?.uuid))
      .filter(Boolean)
  );
  const list = members
    .filter(m => m && m.nodeUuid && m.clusterId === clusterId && m.state === 'member' && !removed.has(m.nodeUuid))
    .map(m => ({
      uuid: m.nodeUuid,
      name: m.name || m.id || m.nodeUuid,
      ip: m.nodeUuid === selfUuid ? null : m.ipAddress || null,
      isSelf: m.nodeUuid === selfUuid
    }));
  const self = list.find(m => m.isSelf);
  if (!self) return null;
  return {
    clusterId,
    name: settings.cluster_friendly_name || '',
    self: { uuid: self.uuid, name: self.name },
    members: list
  };
}

function normalizeFingerprint(value) {
  const raw = String(value || '')
    .replace(/^sha256:/i, '')
    .replace(/[^0-9a-f]/gi, '')
    .toLowerCase();
  return raw.length === 64 ? raw : null;
}

/** The certificate PAIR pinned for a member, checked against PAIR's own record. */
function pinnedCertificate(pairDir, cluster, uuid) {
  if (!UUID_RE.test(String(uuid))) return null; // also guards the path
  const record = readJson(pairDir, 'cluster', 'trusted', `${uuid}.json`);
  if (!record?.certPem || record.clusterId !== cluster.clusterId || record.nodeUuid !== uuid) return null;
  try {
    const pinned = normalizeFingerprint(record.certFingerprint);
    const actual = crypto.createHash('sha256').update(new crypto.X509Certificate(record.certPem).raw).digest('hex');
    if (pinned && pinned !== actual) return null;
    return record.certPem;
  } catch (_) {
    return null;
  }
}

function sha256Hex(body) {
  return crypto
    .createHash('sha256')
    .update(body || Buffer.alloc(0))
    .digest('hex');
}

/** The exact bytes a request signs. Every field is bound. */
function signedMessage(f) {
  return [SIGNING_DOMAIN, f.method, f.path, f.clusterId, f.from, f.to, f.time, f.nonce, f.bodySha256].join('\n');
}

/** Headers for a request to PAIR member `to`, signed with this machine's PAIR key. */
function signRequest(pairDir, { method, path: urlPath, to, body }) {
  const cluster = readCluster(pairDir);
  if (!cluster) throw new Error('This machine is not in an NVIDIA PAIR cluster.');
  const fields = {
    method: String(method).toUpperCase(),
    path: urlPath,
    clusterId: cluster.clusterId,
    from: cluster.self.uuid,
    to,
    time: String(Date.now()),
    nonce: crypto.randomBytes(18).toString('base64url'),
    bodySha256: sha256Hex(body)
  };
  const keyPem = fs.readFileSync(path.join(pairDir, 'cluster', 'node.key'), 'utf8');
  const signature = crypto.sign(null, Buffer.from(signedMessage(fields)), keyPem).toString('base64');
  return {
    [HEADERS.from]: fields.from,
    [HEADERS.to]: fields.to,
    [HEADERS.cluster]: fields.clusterId,
    [HEADERS.time]: fields.time,
    [HEADERS.nonce]: fields.nonce,
    [HEADERS.signature]: signature
  };
}

/** Remembers nonces for twice the clock window so a request cannot be replayed. */
function createReplayGuard() {
  const seen = new Map();
  return {
    has(nonce) {
      const now = Date.now();
      for (const [n, expires] of seen) if (expires < now) seen.delete(n);
      return seen.has(nonce);
    },
    add(nonce) {
      seen.set(nonce, Date.now() + 2 * MAX_CLOCK_SKEW_MS);
    }
  };
}

function headerOf(headers, name) {
  if (!headers) return null;
  if (typeof headers.get === 'function') return headers.get(name);
  return headers[name] ?? headers[name.toLowerCase()] ?? null;
}

/**
 * Did a current member of this machine's PAIR cluster sign this request for
 * this machine? Returns { ok: true, member } or { ok: false, status, reason }.
 */
function verifyRequest(pairDir, { method, path: urlPath, headers, body }, guard) {
  const fail = (status, reason) => ({ ok: false, status, reason });
  const cluster = readCluster(pairDir);
  if (!cluster) return fail(503, 'This machine is not in an NVIDIA PAIR cluster.');
  const fields = {
    method: String(method).toUpperCase(),
    path: urlPath,
    clusterId: headerOf(headers, HEADERS.cluster),
    from: headerOf(headers, HEADERS.from),
    to: headerOf(headers, HEADERS.to),
    time: headerOf(headers, HEADERS.time),
    nonce: headerOf(headers, HEADERS.nonce),
    bodySha256: sha256Hex(body)
  };
  const signature = headerOf(headers, HEADERS.signature);
  if (!fields.from || !fields.to || !fields.clusterId || !fields.time || !fields.nonce || !signature) {
    return fail(401, 'The request is not signed by an NVIDIA PAIR member.');
  }
  if (fields.to !== cluster.self.uuid) return fail(401, 'The request was signed for a different machine.');
  if (fields.clusterId !== cluster.clusterId) return fail(403, 'That machine is in a different NVIDIA PAIR cluster.');
  const member = cluster.members.find(m => m.uuid === fields.from && !m.isSelf);
  if (!member) return fail(403, 'That machine is not a member of this NVIDIA PAIR cluster.');
  const time = Number(fields.time);
  if (!Number.isFinite(time) || Math.abs(Date.now() - time) > MAX_CLOCK_SKEW_MS) {
    return fail(401, 'The request is too old, or the two machines’ clocks differ by more than a minute.');
  }
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(fields.nonce)) return fail(401, 'The request nonce is malformed.');
  if (guard?.has(fields.nonce)) return fail(401, 'The request was already used.');
  const certPem = pinnedCertificate(pairDir, cluster, fields.from);
  if (!certPem) return fail(403, 'NVIDIA PAIR has no pinned certificate for that machine.');
  let valid = false;
  try {
    valid = crypto.verify(
      null,
      Buffer.from(signedMessage(fields)),
      crypto.createPublicKey(certPem),
      Buffer.from(String(signature), 'base64')
    );
  } catch (_) {
    valid = false;
  }
  if (!valid) return fail(401, 'The NVIDIA PAIR signature did not verify.');
  guard?.add(fields.nonce);
  return { ok: true, member };
}

// --- serving side (Web Request -> Response; used by both apps' Next routes) ----------

function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }
  });
}

function errorResponse(status, message) {
  return jsonResponse(status, { error: { message, type: 'pair_relay' } });
}

/** GET identity: public. Tells a peer this machine runs the relay. */
function identityBody(pairDir, app) {
  const cluster = readCluster(pairDir);
  return { app, relay: RELAY_VERSION, pairUuid: cluster?.self.uuid || null, clusterId: cluster?.clusterId || null };
}

async function readLimitedBody(request) {
  const buffer = Buffer.from(await request.arrayBuffer());
  if (buffer.length > MAX_BODY_BYTES) throw Object.assign(new Error('Request body is too large.'), { status: 413 });
  return buffer;
}

/** GET models: signed. This machine's PAIR router model list (OpenAI shape). */
async function handleModels(pairDir, request, guard) {
  const check = verifyRequest(
    pairDir,
    { method: 'GET', path: PATHS.models, headers: request.headers, body: Buffer.alloc(0) },
    guard
  );
  if (!check.ok) return errorResponse(check.status, check.reason);
  try {
    const upstream = await fetch(`${routerUrl()}/v1/models`, { signal: AbortSignal.timeout(MODELS_TIMEOUT_MS) });
    if (!upstream.ok) return errorResponse(502, `NVIDIA PAIR on this machine answered ${upstream.status}.`);
    return jsonResponse(200, await upstream.json());
  } catch (_) {
    return errorResponse(503, 'NVIDIA PAIR isn’t running on this machine.');
  }
}

/** POST chat/completions: signed. Forwarded to this machine's PAIR router, streamed back. */
async function handleChat(pairDir, request, guard) {
  let body;
  try {
    body = await readLimitedBody(request);
  } catch (err) {
    return errorResponse(err.status || 400, err.message);
  }
  const check = verifyRequest(pairDir, { method: 'POST', path: PATHS.chat, headers: request.headers, body }, guard);
  if (!check.ok) return errorResponse(check.status, check.reason);
  let upstream;
  try {
    upstream = await fetch(`${routerUrl()}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
      signal: request.signal
    });
  } catch (_) {
    return errorResponse(503, 'NVIDIA PAIR isn’t running on this machine.');
  }
  return new Response(upstream.body, {
    status: upstream.status,
    headers: {
      'Content-Type': upstream.headers.get('content-type') || 'application/json',
      'Cache-Control': 'no-cache'
    }
  });
}

// --- calling side ------------------------------------------------------------------

function hostFor(ip) {
  return ip.includes(':') && !ip.startsWith('[') ? `[${ip}]` : ip;
}

function peerUrl(peer, urlPath) {
  return `http://${hostFor(peer.ip)}:${relayPort()}${urlPath}`;
}

/** A signed request to a relay peer. `body` is a Buffer/string or undefined. */
function signedFetch(pairDir, peer, { method, path: urlPath, body, signal, timeoutMs }) {
  const bytes = body === undefined ? Buffer.alloc(0) : Buffer.from(body);
  const headers = signRequest(pairDir, { method, path: urlPath, to: peer.uuid, body: bytes });
  if (bytes.length) headers['Content-Type'] = 'application/json';
  const signals = [signal, timeoutMs ? AbortSignal.timeout(timeoutMs) : null].filter(Boolean);
  return fetch(peerUrl(peer, urlPath), {
    method,
    headers,
    body: bytes.length ? bytes : undefined,
    signal: signals.length > 1 ? AbortSignal.any(signals) : signals[0]
  });
}

function modelIds(json) {
  if (Array.isArray(json?.data)) return json.data.map(m => m?.id).filter(Boolean);
  if (Array.isArray(json?.models)) return json.models.map(m => m?.name || m?.model).filter(Boolean);
  return [];
}

/** Model names this machine's own PAIR router already reaches. */
async function localRouterModels() {
  try {
    const res = await fetch(`${routerUrl()}/v1/models`, { signal: AbortSignal.timeout(MODELS_TIMEOUT_MS) });
    return res.ok ? modelIds(await res.json()) : [];
  } catch (_) {
    return [];
  }
}

const peerCache = new Map(); // pairDir -> { at, clusterId, peers }

/**
 * Members of this machine's PAIR cluster that run the relay, with their PAIR
 * router's models: [{ uuid, name, ip, app, reachable, models, error }].
 * Members that don't answer the identity probe (PAIR only, or unreachable) are
 * left out. Cached for PEER_CACHE_MS.
 */
async function discoverPeers(pairDir, { fresh = false } = {}) {
  const cluster = readCluster(pairDir);
  if (!cluster) return [];
  const cached = peerCache.get(pairDir);
  if (!fresh && cached && cached.clusterId === cluster.clusterId && Date.now() - cached.at < PEER_CACHE_MS) {
    return cached.peers;
  }
  const candidates = cluster.members.filter(m => !m.isSelf && m.ip);
  const results = await Promise.all(
    candidates.map(async member => {
      let identity;
      try {
        const res = await fetch(peerUrl(member, PATHS.identity), { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
        identity = res.ok ? await res.json() : null;
      } catch (_) {
        identity = null;
      }
      if (!identity || identity.relay !== RELAY_VERSION || identity.pairUuid !== member.uuid) return null;
      if (identity.clusterId !== cluster.clusterId) return null;
      const peer = { uuid: member.uuid, name: member.name, ip: member.ip, app: identity.app || 'unknown' };
      try {
        const res = await signedFetch(pairDir, peer, {
          method: 'GET',
          path: PATHS.models,
          timeoutMs: MODELS_TIMEOUT_MS
        });
        const json = await res.json().catch(() => ({}));
        if (!res.ok)
          return { ...peer, reachable: false, models: [], error: json?.error?.message || `HTTP ${res.status}` };
        return { ...peer, reachable: true, models: modelIds(json) };
      } catch (err) {
        return { ...peer, reachable: false, models: [], error: err.message };
      }
    })
  );
  const peers = results.filter(Boolean);
  peerCache.set(pairDir, { at: Date.now(), clusterId: cluster.clusterId, peers });
  return peers;
}

/**
 * Models reachable only through the relay: each peer's models minus those this
 * machine's PAIR router already reaches (same-network machines). One entry per
 * (peer, model): [{ name, peerUuid, peerName, app }].
 */
async function remoteModels(pairDir, options) {
  const [peers, local] = await Promise.all([discoverPeers(pairDir, options), localRouterModels()]);
  const localSet = new Set(local);
  const out = [];
  for (const peer of peers) {
    if (!peer.reachable) continue;
    for (const name of peer.models) {
      if (!localSet.has(name)) out.push({ name, peerUuid: peer.uuid, peerName: peer.name, app: peer.app });
    }
  }
  return out;
}

/** The peer to send `model` to: the pinned one if `peerUuid` is given, else the first offering it. */
async function peerForModel(pairDir, model, peerUuid) {
  const peers = (await discoverPeers(pairDir)).filter(p => p.reachable && p.models.includes(model));
  return (peerUuid ? peers.find(p => p.uuid === peerUuid) : peers[0]) || null;
}

/** Stream a chat completion from a relay peer. Returns the fetch Response. */
function relayChat(pairDir, peer, body, signal) {
  return signedFetch(pairDir, peer, { method: 'POST', path: PATHS.chat, body, signal });
}

module.exports = {
  RELAY_VERSION,
  SIGNING_DOMAIN,
  PATHS,
  HEADERS,
  MAX_CLOCK_SKEW_MS,
  relayPort,
  routerUrl,
  readCluster,
  pinnedCertificate,
  signedMessage,
  signRequest,
  verifyRequest,
  createReplayGuard,
  identityBody,
  handleModels,
  handleChat,
  signedFetch,
  discoverPeers,
  remoteModels,
  peerForModel,
  relayChat,
  modelIds
};
