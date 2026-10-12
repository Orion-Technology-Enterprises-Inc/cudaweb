/**
 * PAIR cluster rules: reading PAIR's files, electing cudaweb's host, and the
 * signatures the join depends on.
 *
 *   node --test lib/pair/cluster.test.js
 *
 * Builds three throwaway PAIR data directories with real Ed25519 identities
 * (openssl, generated per run - no key is ever committed) and checks each
 * machine's view of the others exactly as cudaweb reads PAIR on disk.
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test, before, after } = require('node:test');

const cluster = require('./cluster');

const CLUSTER_ID = 'c78260f0-75fd-40e9-a813-6a67ce9be9ba';
const OTHER_CLUSTER = '00000000-0000-4000-8000-000000000000';
const NODES = {
  sagax: { uuid: 'a1a00dac-d7c8-425c-a859-33610176f628', ip: '192.168.12.222' },
  j3d1: { uuid: 'e5ea2574-b0ba-4371-8258-40d49e2d44b1', ip: '192.168.12.240' },
  mac: { uuid: 'bd2ca93e-9461-402d-a60f-1376b1f7e1ae', ip: '192.168.12.150', name: 'ErnestsMBP1263.lan' }
};

let root;
let haveOpenssl = true;

function dirOf(name) {
  return path.join(root, name);
}

function as(name, fn) {
  const saved = process.env.CUDAWEB_PAIR_DATA_DIR;
  process.env.CUDAWEB_PAIR_DATA_DIR = dirOf(name);
  try {
    return fn();
  } finally {
    process.env.CUDAWEB_PAIR_DATA_DIR = saved;
  }
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2));
}

before(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'cudaweb-pair-test-'));
  process.env.CUDAWEB_USER_DATA = path.join(root, 'userdata');
  try {
    execFileSync('openssl', ['version'], { stdio: 'ignore' });
  } catch (_) {
    haveOpenssl = false;
    return;
  }

  // An identity per machine, as PAIR keeps it.
  const certs = {};
  for (const [name, n] of Object.entries(NODES)) {
    const dir = path.join(dirOf(name), 'cluster');
    fs.mkdirSync(dir, { recursive: true });
    execFileSync('openssl', ['genpkey', '-algorithm', 'ed25519', '-out', path.join(dir, 'node.key')], { stdio: 'ignore' });
    execFileSync('openssl', ['req', '-new', '-x509', '-key', path.join(dir, 'node.key'), '-subj', `/CN=${n.uuid}`, '-days', '2', '-out', path.join(dir, 'node.crt')], { stdio: 'ignore' });
    certs[name] = fs.readFileSync(path.join(dir, 'node.crt'), 'utf8');
  }

  const members = Object.entries(NODES).map(([name, n]) => ({
    id: n.name || name, nodeUuid: n.uuid, name: n.name || name, ipAddress: n.ip,
    port: 14321, clusterId: CLUSTER_ID, admissionEpoch: 1, state: 'member', joinedAt: 1, lastSeen: null
  }));

  // Each machine's view: the cluster named after sagax (its founder), every
  // member, and the others' pinned certificates.
  for (const [name, n] of Object.entries(NODES)) {
    const base = dirOf(name);
    writeJson(path.join(base, 'settings.json'), { cluster_id: CLUSTER_ID, cluster_friendly_name: 'sagax' });
    writeJson(path.join(base, 'cluster', 'identity.json'), { node_uuid: n.uuid });
    writeJson(path.join(base, 'cluster', 'members.json'), members.map((m) => (m.nodeUuid === n.uuid ? { ...m, ipAddress: '127.0.0.1' } : m)));
    writeJson(path.join(base, 'cluster', 'tombstones.json'), []);
    for (const [other, o] of Object.entries(NODES)) {
      if (other === name) continue;
      const der = new crypto.X509Certificate(certs[other]).raw;
      writeJson(path.join(base, 'cluster', 'trusted', `${o.uuid}.json`), {
        nodeUuid: o.uuid, nodeId: other, name: other, clusterId: CLUSTER_ID, admissionEpoch: 1,
        certPem: certs[other], certFingerprint: `sha256:${crypto.createHash('sha256').update(der).digest('hex')}`
      });
    }
  }
});

after(() => {
  if (root) fs.rmSync(root, { recursive: true, force: true });
});

function skipWithoutOpenssl(t) {
  if (!haveOpenssl) t.skip('openssl is not available to generate test identities');
  return !haveOpenssl;
}

test('reads the cluster as PAIR records it', (t) => {
  if (skipWithoutOpenssl(t)) return;
  const c = as('j3d1', () => cluster.readCluster());
  assert.equal(c.clusterId, CLUSTER_ID);
  assert.equal(c.self.uuid, NODES.j3d1.uuid);
  assert.equal(c.members.length, 3);
  const self = c.members.find((m) => m.isSelf);
  assert.equal(self.ip, null, 'PAIR lists itself as 127.0.0.1; that is not an address for peers');
  assert.equal(c.members.find((m) => m.uuid === NODES.sagax.uuid).founder, true);
});

test('no cluster when this machine is not a member, or PAIR is absent', (t) => {
  if (skipWithoutOpenssl(t)) return;
  const file = path.join(dirOf('mac'), 'cluster', 'members.json');
  const saved = fs.readFileSync(file, 'utf8');
  fs.writeFileSync(file, JSON.stringify(JSON.parse(saved).filter((m) => m.nodeUuid !== NODES.mac.uuid)));
  try {
    assert.equal(as('mac', () => cluster.readCluster()), null);
  } finally {
    fs.writeFileSync(file, saved);
  }
  assert.equal(as('nowhere', () => cluster.readCluster()), null);
});

test('tombstoned and other-cluster members do not count', (t) => {
  if (skipWithoutOpenssl(t)) return;
  const base = path.join(dirOf('sagax'), 'cluster');
  const savedMembers = fs.readFileSync(path.join(base, 'members.json'), 'utf8');
  try {
    writeJson(path.join(base, 'tombstones.json'), [NODES.mac.uuid]);
    const members = JSON.parse(savedMembers).map((m) => (m.nodeUuid === NODES.j3d1.uuid ? { ...m, clusterId: OTHER_CLUSTER } : m));
    writeJson(path.join(base, 'members.json'), members);
    const c = as('sagax', () => cluster.readCluster());
    assert.deepEqual(c.members.map((m) => m.uuid), [NODES.sagax.uuid]);
  } finally {
    writeJson(path.join(base, 'tombstones.json'), []);
    fs.writeFileSync(path.join(base, 'members.json'), savedMembers);
  }
});

test('the founder hosts when it runs cudaweb; otherwise the lowest uuid that does', (t) => {
  if (skipWithoutOpenssl(t)) return;
  const fromJ3d1 = as('j3d1', () => cluster.readCluster());
  const runs = (names) => (m) => names.some((n) => NODES[n].uuid === m.uuid);

  assert.equal(cluster.electHost(fromJ3d1, runs(['sagax'])).uuid, NODES.sagax.uuid);
  // sagax not running cudaweb: j3d1 (self always counts) vs the Mac -> lowest uuid.
  const host = cluster.electHost(fromJ3d1, runs([]));
  assert.equal(host.uuid, NODES.j3d1.uuid);
  // Every machine reaches the same answer from its own files.
  const fromSagax = as('sagax', () => cluster.readCluster());
  assert.equal(cluster.electHost(fromSagax, runs(['j3d1'])).uuid, NODES.sagax.uuid);
});

test('a member signature verifies against the certificate PAIR pinned', (t) => {
  if (skipWithoutOpenssl(t)) return;
  const fields = { purpose: 'join', clusterId: CLUSTER_ID, from: NODES.j3d1.uuid, to: NODES.sagax.uuid, nonce: cluster.nonce() };
  const signature = as('j3d1', () => cluster.signAsSelf(fields));
  const atHost = as('sagax', () => cluster.readCluster());
  const ok = as('sagax', () => cluster.verifyMember(atHost, fields, signature));
  assert.equal(ok.ok, true, ok.reason);
});

test('signatures bind every field', (t) => {
  if (skipWithoutOpenssl(t)) return;
  const fields = { purpose: 'join', clusterId: CLUSTER_ID, from: NODES.j3d1.uuid, to: NODES.sagax.uuid, nonce: 'n1' };
  const signature = as('j3d1', () => cluster.signAsSelf(fields));
  const atHost = as('sagax', () => cluster.readCluster());
  for (const changed of [{ nonce: 'n2' }, { purpose: 'bind' }, { to: NODES.mac.uuid }, { extra: 'code' }]) {
    const r = as('sagax', () => cluster.verifyMember(atHost, { ...fields, ...changed }, signature));
    assert.equal(r.ok, false, `accepted with ${JSON.stringify(changed)}`);
  }
});

test('one member cannot sign as another', (t) => {
  if (skipWithoutOpenssl(t)) return;
  // The Mac signs, claiming to be j3d1.
  const fields = { purpose: 'join', clusterId: CLUSTER_ID, from: NODES.j3d1.uuid, to: NODES.sagax.uuid, nonce: 'n' };
  const forged = as('mac', () => cluster.signAsSelf(fields));
  const atHost = as('sagax', () => cluster.readCluster());
  assert.equal(as('sagax', () => cluster.verifyMember(atHost, fields, forged)).ok, false);
});

test('a non-member, another cluster, or a changed pin is refused', (t) => {
  if (skipWithoutOpenssl(t)) return;
  const atHost = as('sagax', () => cluster.readCluster());
  const sign = (f) => as('j3d1', () => cluster.signAsSelf(f));
  const base = { purpose: 'join', clusterId: CLUSTER_ID, from: NODES.j3d1.uuid, to: NODES.sagax.uuid, nonce: 'n' };

  const stranger = { ...base, from: '11111111-1111-4111-8111-111111111111' };
  assert.match(as('sagax', () => cluster.verifyMember(atHost, stranger, sign(stranger))).reason, /not a member/);

  const elsewhere = { ...base, clusterId: OTHER_CLUSTER };
  assert.match(as('sagax', () => cluster.verifyMember(atHost, elsewhere, sign(elsewhere))).reason, /different/);

  // A pinned record whose fingerprint does not match its certificate is not used.
  const file = path.join(dirOf('sagax'), 'cluster', 'trusted', `${NODES.j3d1.uuid}.json`);
  const saved = fs.readFileSync(file, 'utf8');
  try {
    writeJson(file, { ...JSON.parse(saved), certFingerprint: `sha256:${'0'.repeat(64)}` });
    assert.match(as('sagax', () => cluster.verifyMember(atHost, base, sign(base))).reason, /pinned certificate/);
  } finally {
    fs.writeFileSync(file, saved);
  }
  assert.equal(as('sagax', () => cluster.pinnedCertificate(atHost, '../../settings')), null);
});

test('a machine PAIR removes becomes a stale link', (t) => {
  if (skipWithoutOpenssl(t)) return;
  const c = as('sagax', () => cluster.readCluster());
  cluster.link(CLUSTER_ID, NODES.j3d1.uuid, 'node-j3d1', 'j3d1');
  cluster.link(CLUSTER_ID, NODES.mac.uuid, 'node-mac', 'mac');
  assert.deepEqual(cluster.staleLinks(c), []);

  const without = { ...c, members: c.members.filter((m) => m.uuid !== NODES.mac.uuid) };
  assert.deepEqual(cluster.staleLinks(without).map((l) => l.nodeId), ['node-mac']);
  // Leaving PAIR altogether makes every link stale.
  assert.equal(cluster.staleLinks(null).length, 2);

  cluster.forget(NODES.mac.uuid);
  assert.deepEqual(Object.keys(cluster.readLinks()), [NODES.j3d1.uuid]);
});
