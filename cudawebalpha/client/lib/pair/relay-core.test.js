// node --test lib/pair/relay-core.test.js   (needs openssl on PATH)
// SHARED TEST: identical in alphaweb and cudaweb, like relay-core.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const relay = require('./relay-core');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pair-relay-'));

function mintIdentity(name) {
  const dir = fs.mkdtempSync(path.join(root, `${name}-`));
  const key = path.join(dir, 'key.pem');
  const cert = path.join(dir, 'cert.pem');
  execFileSync('openssl', ['genpkey', '-algorithm', 'ed25519', '-out', key], { stdio: 'ignore' });
  execFileSync('openssl', ['req', '-new', '-x509', '-key', key, '-subj', `/CN=${name}`, '-days', '1', '-out', cert], {
    stdio: 'ignore'
  });
  const certPem = fs.readFileSync(cert, 'utf8');
  const fingerprint = crypto.createHash('sha256').update(new crypto.X509Certificate(certPem).raw).digest('hex');
  return { uuid: crypto.randomUUID(), name, keyPem: fs.readFileSync(key, 'utf8'), certPem, fingerprint };
}

/** A PAIR data dir for `self` in `clusterId`, with `peers` as members and pinned. */
function pairDir(self, clusterId, peers, { pin = true } = {}) {
  const dir = fs.mkdtempSync(path.join(root, `pair-${self.name}-`));
  const write = (rel, value) => {
    const file = path.join(dir, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
  };
  write('settings.json', { cluster_id: clusterId, cluster_friendly_name: 'test' });
  write('cluster/identity.json', { node_uuid: self.uuid });
  write('cluster/node.key', self.keyPem);
  write('cluster/members.json', [
    { nodeUuid: self.uuid, name: self.name, ipAddress: '127.0.0.1', clusterId, state: 'member' },
    ...peers.map(p => ({ nodeUuid: p.uuid, name: p.name, ipAddress: '127.0.0.1', clusterId, state: 'member' }))
  ]);
  if (pin) {
    for (const p of peers) {
      write(`cluster/trusted/${p.uuid}.json`, {
        nodeUuid: p.uuid,
        clusterId,
        certPem: p.certPem,
        certFingerprint: `sha256:${p.fingerprint}`
      });
    }
  }
  return dir;
}

const A = mintIdentity('mac');
const B = mintIdentity('sagax');
const dirA = pairDir(A, 'cluster-1', [B]);
const dirB = pairDir(B, 'cluster-1', [A]);

function signedFromA(body = '', overrides = {}) {
  const bytes = Buffer.from(body);
  const headers = relay.signRequest(dirA, { method: 'POST', path: relay.PATHS.chat, to: B.uuid, body: bytes });
  return { method: 'POST', path: relay.PATHS.chat, headers: { ...headers, ...overrides }, body: bytes };
}

test('a request signed by a pinned member verifies on the peer', () => {
  const result = relay.verifyRequest(dirB, signedFromA('{"model":"llama3.2:3b"}'), relay.createReplayGuard());
  assert.equal(result.ok, true);
  assert.equal(result.member.uuid, A.uuid);
});

test('tampered body, path, method or target are refused', () => {
  const guard = relay.createReplayGuard();
  const req = signedFromA('{"model":"a"}');
  assert.equal(relay.verifyRequest(dirB, { ...req, body: Buffer.from('{"model":"b"}') }, guard).ok, false);
  assert.equal(relay.verifyRequest(dirB, { ...req, path: relay.PATHS.models }, guard).ok, false);
  assert.equal(relay.verifyRequest(dirB, { ...req, method: 'GET' }, guard).ok, false);
  const other = relay.verifyRequest(dirA, req, guard); // signed for B, presented to A
  assert.equal(other.ok, false);
  assert.match(other.reason, /different machine/);
});

test('a request cannot be replayed', () => {
  const guard = relay.createReplayGuard();
  const req = signedFromA('{}');
  assert.equal(relay.verifyRequest(dirB, req, guard).ok, true);
  const again = relay.verifyRequest(dirB, req, guard);
  assert.equal(again.ok, false);
  assert.match(again.reason, /already used/);
});

test('an old request is refused', () => {
  const realNow = Date.now;
  Date.now = () => realNow() - 5 * 60_000;
  let req;
  try {
    req = signedFromA('{}');
  } finally {
    Date.now = realNow;
  }
  const result = relay.verifyRequest(dirB, req, relay.createReplayGuard());
  assert.equal(result.ok, false);
  assert.match(result.reason, /too old/);
});

test('unsigned, unpinned, foreign-cluster and non-member callers are refused', () => {
  const guard = relay.createReplayGuard();
  const unsigned = relay.verifyRequest(
    dirB,
    { method: 'POST', path: relay.PATHS.chat, headers: {}, body: Buffer.alloc(0) },
    guard
  );
  assert.equal(unsigned.status, 401);

  const dirBUnpinned = pairDir(B, 'cluster-1', [A], { pin: false });
  const unpinned = relay.verifyRequest(dirBUnpinned, signedFromA('{}'), guard);
  assert.equal(unpinned.ok, false);
  assert.match(unpinned.reason, /no pinned certificate/);

  const dirBOther = pairDir(B, 'cluster-2', [A]);
  assert.match(relay.verifyRequest(dirBOther, signedFromA('{}'), guard).reason, /different NVIDIA PAIR cluster/);

  const C = mintIdentity('stranger');
  const dirBNoA = pairDir(B, 'cluster-1', [C]);
  assert.match(relay.verifyRequest(dirBNoA, signedFromA('{}'), guard).reason, /not a member/);
});

test('a forged signature is refused', () => {
  const req = signedFromA('{}');
  const forged = relay.verifyRequest(
    dirB,
    { ...req, headers: { ...req.headers, [relay.HEADERS.signature]: crypto.randomBytes(64).toString('base64') } },
    relay.createReplayGuard()
  );
  assert.equal(forged.ok, false);
  assert.match(forged.reason, /did not verify/);
});

// --- end to end: A discovers B's relay and chats through B's (stand-in) PAIR router ---

function listen(handler) {
  return new Promise(resolve => {
    const server = http.createServer(handler).listen(0, '127.0.0.1', () => resolve(server));
  });
}

/** Serve B's relay routes the way a Next route would: Node request -> Web Request -> Response. */
function relayApp(pairDirectory) {
  const guard = relay.createReplayGuard();
  return async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const request = new Request(`http://127.0.0.1${req.url}`, {
      method: req.method,
      headers: req.headers,
      body: req.method === 'POST' ? Buffer.concat(chunks) : undefined
    });
    let response;
    if (req.url === relay.PATHS.identity) response = Response.json(relay.identityBody(pairDirectory, 'cudaweb'));
    else if (req.url === relay.PATHS.models) response = await relay.handleModels(pairDirectory, request, guard);
    else if (req.url === relay.PATHS.chat) response = await relay.handleChat(pairDirectory, request, guard);
    else response = new Response('not found', { status: 404 });
    res.writeHead(response.status, Object.fromEntries(response.headers));
    if (response.body) for await (const chunk of response.body) res.write(chunk);
    res.end();
  };
}

test('discovery and chat go through the peer relay to its PAIR router', async () => {
  const seen = [];
  const router = await listen((req, res) => {
    let body = '';
    req.on('data', c => (body += c));
    req.on('end', () => {
      seen.push({ url: req.url, body });
      if (req.url === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ object: 'list', data: [{ id: 'qwen3:14b' }] }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'hi from sagax' } }] })}\n\n`);
      res.end('data: [DONE]\n\n');
    });
  });
  const app = await listen(relayApp(dirB));
  process.env.PAIR_RELAY_ROUTER_URL = `http://127.0.0.1:${router.address().port}`;
  process.env.PAIR_RELAY_PORT = String(app.address().port);
  try {
    const peers = await relay.discoverPeers(dirA, { fresh: true });
    assert.equal(peers.length, 1);
    assert.equal(peers[0].uuid, B.uuid);
    assert.equal(peers[0].app, 'cudaweb');
    assert.equal(peers[0].reachable, true);
    assert.deepEqual(peers[0].models, ['qwen3:14b']);

    // Both "machines" share one stand-in router here, so A's own PAIR already
    // reaches qwen3:14b and nothing is relay-only.
    assert.deepEqual(await relay.remoteModels(dirA, { fresh: true }), []);

    const peer = await relay.peerForModel(dirA, 'qwen3:14b');
    const res = await relay.relayChat(dirA, peer, JSON.stringify({ model: 'qwen3:14b', stream: true, messages: [] }));
    assert.equal(res.status, 200);
    assert.match(await res.text(), /hi from sagax/);
    assert.equal(seen.at(-1).url, '/v1/chat/completions');
    assert.match(seen.at(-1).body, /qwen3:14b/);
  } finally {
    delete process.env.PAIR_RELAY_ROUTER_URL;
    delete process.env.PAIR_RELAY_PORT;
    router.close();
    app.close();
  }
});

test.after(() => fs.rmSync(root, { recursive: true, force: true }));
