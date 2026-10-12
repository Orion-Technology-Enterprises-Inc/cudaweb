/**
 * NVIDIA PAIR's cluster, as the basis for cudaweb's node network.
 *
 * WHY
 * ---
 * cudaweb machines found each other through a coordinator directory on the
 * alphaweb control plane. That directory was never deployed (PUT and GET
 * /org/coordinator answer 404), so every machine started its own coordinator
 * and stayed a cluster of one unless someone typed an enrollment code - and a
 * person signed in as owner on two machines got two "admin" machines, each
 * hosting itself.
 *
 * PAIR has already settled the question cudaweb was asking. Its owner paired
 * the machines with a PIN; each one holds an Ed25519 identity, and every member
 * pins the others' certificates. So within one PAIR cluster:
 *
 *   - ONE machine hosts cudaweb's coordinator: the machine PAIR named the
 *     cluster after (its creator), if it runs cudaweb; otherwise the cudaweb
 *     machine with the lowest PAIR node id. Every machine reads the same PAIR
 *     state and reaches the same answer.
 *   - every other cudaweb machine joins it WITHOUT a code, by proving PAIR
 *     membership: it signs a fresh challenge with its PAIR key, and the host
 *     checks the signature against the certificate PAIR pinned for it and
 *     against PAIR's member list. The host signs too, so a machine cannot be
 *     lured onto a stranger's coordinator.
 *   - a machine PAIR removes is revoked in cudaweb (reconcile()).
 *
 * The PAIR private key is read only to sign cudaweb's own challenges, which
 * carry a cudaweb-specific prefix so a signature can never be mistaken for one
 * of PAIR's. It is never logged, returned, copied or sent anywhere.
 *
 * Everything here reads PAIR's files and never writes them. PAIR is beta and
 * its file formats are its own; every read is lenient and a missing or changed
 * file reads as "no PAIR cluster", which leaves cudaweb exactly as it was.
 *
 * CommonJS: required by the Electron main process, imported by Next routes,
 * and tested with `node --test lib/pair/cluster.test.js`.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const { pairDataDir } = require('./pair');

/** Prefix on everything cudaweb signs with a PAIR key. Versioned. */
const SIGNING_DOMAIN = 'cudaweb-pair-join/v1';

function dataDir() {
  return process.env.CUDAWEB_PAIR_DATA_DIR || pairDataDir();
}

function readJson(...parts) {
  try {
    return JSON.parse(fs.readFileSync(path.join(dataDir(), ...parts), 'utf8'));
  } catch (_) {
    return null;
  }
}

/** "ErnestsMBP1263.lan" and "ernestsmbp1263" are the same machine. */
function sameHost(a, b) {
  const norm = (s) => String(s || '').toLowerCase().split('.')[0];
  return Boolean(a) && norm(a) === norm(b);
}

/**
 * This machine's PAIR cluster, or null when it is not in one.
 *
 * {
 *   clusterId, name,                      settings.json
 *   self: { uuid, name },
 *   members: [{ uuid, name, ip, state, joinedAt, isSelf, founder }],
 *   removed: [uuid, ...]                  tombstones: never admitted again
 * }
 *
 * Only members whose clusterId matches and whose state is "member" count.
 */
function readCluster() {
  const settings = readJson('settings.json');
  const identity = readJson('cluster', 'identity.json') || readJson('node-id.json');
  const members = readJson('cluster', 'members.json');
  const clusterId = settings?.cluster_id || null;
  const selfUuid = identity?.node_uuid || null;
  if (!clusterId || !selfUuid || !Array.isArray(members)) return null;

  const tombstones = readJson('cluster', 'tombstones.json');
  const removed = new Set(
    (Array.isArray(tombstones) ? tombstones : [])
      .map((t) => (typeof t === 'string' ? t : t?.nodeUuid || t?.uuid))
      .filter(Boolean)
  );

  const name = settings.cluster_friendly_name || '';
  const list = members
    .filter((m) => m && m.nodeUuid && m.clusterId === clusterId && m.state === 'member')
    .filter((m) => !removed.has(m.nodeUuid))
    .map((m) => ({
      uuid: m.nodeUuid,
      name: m.name || m.id || m.nodeUuid,
      // PAIR records itself as 127.0.0.1; peers carry their LAN address.
      ip: m.nodeUuid === selfUuid ? null : m.ipAddress || null,
      state: m.state,
      joinedAt: m.joinedAt || null,
      isSelf: m.nodeUuid === selfUuid,
      founder: sameHost(m.name || m.id, name)
    }));

  if (!list.some((m) => m.isSelf)) return null; // this machine left the cluster
  const self = list.find((m) => m.isSelf);
  return { clusterId, name, self: { uuid: self.uuid, name: self.name }, members: list, removed: [...removed] };
}

/**
 * Which member hosts cudaweb's coordinator.
 *
 * `runsCudaweb(member)` says whether that member runs cudaweb (the caller
 * probes; this machine always counts as running it). The founder wins when it
 * runs cudaweb; otherwise the lowest node uuid among those that do. Returns
 * the member, or null when no member runs cudaweb.
 */
function electHost(cluster, runsCudaweb) {
  if (!cluster) return null;
  const candidates = cluster.members.filter((m) => m.isSelf || runsCudaweb(m));
  if (!candidates.length) return null;
  const founder = candidates.find((m) => m.founder);
  if (founder) return founder;
  return [...candidates].sort((a, b) => (a.uuid < b.uuid ? -1 : a.uuid > b.uuid ? 1 : 0))[0];
}

// --- identities -----------------------------------------------------------------

function fingerprintOf(certPem) {
  const der = new crypto.X509Certificate(certPem).raw;
  return crypto.createHash('sha256').update(der).digest('hex');
}

/** "sha256:AB:CD..." / "ab cd" / base64? Compare as bare lowercase hex. */
function normalizeFingerprint(value) {
  const raw = String(value || '').replace(/^sha256:/i, '').replace(/[^0-9a-f]/gi, '').toLowerCase();
  return raw.length === 64 ? raw : null;
}

/**
 * The certificate PAIR pinned for a member, checked before use: it must be
 * for this cluster and match the fingerprint PAIR recorded beside it.
 */
function pinnedCertificate(cluster, uuid) {
  if (!/^[0-9a-f-]{36}$/i.test(String(uuid))) return null; // also guards the path
  const record = readJson('cluster', 'trusted', `${uuid}.json`);
  if (!record?.certPem || record.clusterId !== cluster.clusterId || record.nodeUuid !== uuid) return null;
  try {
    const pinned = normalizeFingerprint(record.certFingerprint);
    if (pinned && pinned !== fingerprintOf(record.certPem)) return null;
    return record.certPem;
  } catch (_) {
    return null;
  }
}

/** The message a step signs. Every field is bound; nothing is implied. */
function signedMessage({ purpose, clusterId, from, to, nonce, extra = '' }) {
  return [SIGNING_DOMAIN, purpose, clusterId, from, to, nonce, extra].join('\n');
}

/** Sign as this machine's PAIR identity. The key never leaves this function. */
function signAsSelf(fields) {
  const keyPem = fs.readFileSync(path.join(dataDir(), 'cluster', 'node.key'), 'utf8');
  return crypto.sign(null, Buffer.from(signedMessage(fields)), keyPem).toString('base64');
}

/**
 * Did `fields.from` - a current member of this machine's PAIR cluster - sign
 * this? Returns { ok, reason }.
 */
function verifyMember(cluster, fields, signatureB64) {
  if (!cluster) return { ok: false, reason: 'this machine is not in an NVIDIA PAIR cluster' };
  if (fields.clusterId !== cluster.clusterId) {
    return { ok: false, reason: 'that machine is in a different NVIDIA PAIR cluster' };
  }
  const member = cluster.members.find((m) => m.uuid === fields.from && !m.isSelf);
  if (!member) return { ok: false, reason: 'that machine is not a member of this NVIDIA PAIR cluster' };
  const certPem = pinnedCertificate(cluster, fields.from);
  if (!certPem) return { ok: false, reason: 'PAIR has no pinned certificate for that machine' };
  try {
    const ok = crypto.verify(
      null,
      Buffer.from(signedMessage(fields)),
      crypto.createPublicKey(certPem),
      Buffer.from(String(signatureB64 || ''), 'base64')
    );
    return ok ? { ok: true, member } : { ok: false, reason: 'the PAIR signature did not verify' };
  } catch (err) {
    return { ok: false, reason: `the PAIR signature could not be checked: ${err.message}` };
  }
}

function nonce() {
  return crypto.randomBytes(24).toString('base64url');
}

// --- links: which cudaweb node each PAIR member became -----------------------------

function linksFile() {
  const base = process.env.CUDAWEB_USER_DATA || path.join(require('os').homedir(), '.cudaweb');
  return path.join(base, 'pair-links.json');
}

function readLinks() {
  try {
    const parsed = JSON.parse(fs.readFileSync(linksFile(), 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (_) {
    return {};
  }
}

function writeLinks(links) {
  fs.mkdirSync(path.dirname(linksFile()), { recursive: true });
  fs.writeFileSync(linksFile(), JSON.stringify(links, null, 2), { encoding: 'utf8', mode: 0o600 });
}

/** Record that PAIR member `uuid` joined as cudaweb node `nodeId`. */
function link(clusterId, uuid, nodeId, name) {
  const links = readLinks();
  links[uuid] = { clusterId, nodeId, name, linkedAt: new Date().toISOString() };
  writeLinks(links);
}

/**
 * Links whose PAIR member is gone - removed, tombstoned, or the cluster itself
 * changed. The caller revokes those nodes, then calls forget().
 */
function staleLinks(cluster) {
  const links = readLinks();
  const current = new Set((cluster?.members || []).map((m) => m.uuid));
  return Object.entries(links)
    .filter(([uuid, l]) => !cluster || l.clusterId !== cluster.clusterId || !current.has(uuid))
    .map(([uuid, l]) => ({ uuid, ...l }));
}

function forget(uuid) {
  const links = readLinks();
  delete links[uuid];
  writeLinks(links);
}

module.exports = {
  SIGNING_DOMAIN,
  readCluster,
  electHost,
  sameHost,
  pinnedCertificate,
  signedMessage,
  signAsSelf,
  verifyMember,
  nonce,
  readLinks,
  link,
  staleLinks,
  forget
};
