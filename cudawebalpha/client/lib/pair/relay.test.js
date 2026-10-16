// node --test lib/pair/relay.test.js   (needs openssl on PATH)
// cudaweb's side of the PAIR relay: which machine a "model" / "model@machine"
// request goes to. The protocol itself is tested in relay-core.test.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const core = require('./relay-core');
const { splitPin, resolveRequest } = require('./relay');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cudaweb-relay-'));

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

function pairDir(self, peers) {
  const dir = fs.mkdtempSync(path.join(root, `pair-${self.name}-`));
  const write = (rel, value) => {
    const file = path.join(dir, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
  };
  write('settings.json', { cluster_id: 'cluster-1', cluster_friendly_name: 'test' });
  write('cluster/identity.json', { node_uuid: self.uuid });
  write('cluster/node.key', self.keyPem);
  write('cluster/members.json', [
    { nodeUuid: self.uuid, name: self.name, ipAddress: '127.0.0.1', clusterId: 'cluster-1', state: 'member' },
    ...peers.map(p => ({ nodeUuid: p.uuid, name: p.name, ipAddress: '127.0.0.1', clusterId: 'cluster-1', state: 'member' }))
  ]);
  for (const p of peers) {
    write(`cluster/trusted/${p.uuid}.json`, {
      nodeUuid: p.uuid,
      clusterId: 'cluster-1',
      certPem: p.certPem,
      certFingerprint: `sha256:${p.fingerprint}`
    });
  }
  return dir;
}

function listen(handler) {
  return new Promise(resolve => {
    const server = http.createServer(handler).listen(0, '127.0.0.1', () => resolve(server));
  });
}

function modelsRouter(ids) {
  return listen((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ object: 'list', data: ids.map(id => ({ id })) }));
  });
}

test('splitPin separates "model@machine"', () => {
  assert.deepEqual(splitPin('qwen3:14b@studio-mac'), { model: 'qwen3:14b', machine: 'studio-mac' });
  assert.deepEqual(splitPin('qwen3:14b'), { model: 'qwen3:14b', machine: null });
  assert.deepEqual(splitPin('@odd'), { model: '@odd', machine: null });
});

test('requests go to the machine on the other network, never for models this PAIR reaches', async () => {
  const self = mintIdentity('sagax');
  const mac = mintIdentity('ErnestsMBP1263');
  const selfDir = pairDir(self, [mac]);
  const macDir = pairDir(mac, [self]);

  const localRouter = await modelsRouter(['llama3.1:8b']); // what sagax's own PAIR reaches
  const macRouter = await modelsRouter(['qwen3:14b', 'llama3.1:8b']); // the Mac's PAIR
  const guard = core.createReplayGuard();
  // The Mac's relay, answering with the Mac's router (env is per-process, so it
  // is switched only while the Mac's handler runs).
  const macApp = await listen(async (req, res) => {
    let response;
    if (req.url === core.PATHS.identity) {
      response = Response.json(core.identityBody(macDir, 'alphaweb'));
    } else if (req.url === core.PATHS.models) {
      const saved = process.env.PAIR_RELAY_ROUTER_URL;
      process.env.PAIR_RELAY_ROUTER_URL = `http://127.0.0.1:${macRouter.address().port}`;
      try {
        response = await core.handleModels(macDir, new Request(`http://x${req.url}`, { headers: req.headers }), guard);
      } finally {
        process.env.PAIR_RELAY_ROUTER_URL = saved;
      }
    } else {
      response = new Response('not found', { status: 404 });
    }
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
  });

  process.env.CUDAWEB_PAIR_DATA_DIR = selfDir;
  process.env.PAIR_RELAY_ROUTER_URL = `http://127.0.0.1:${localRouter.address().port}`;
  process.env.PAIR_RELAY_PORT = String(macApp.address().port);
  try {
    const pinned = await resolveRequest('qwen3:14b@ernestsmbp1263.lan');
    assert.equal(pinned?.peer.uuid, mac.uuid);
    assert.equal(pinned?.model, 'qwen3:14b');
    assert.equal((await resolveRequest('qwen3:14b'))?.peer.uuid, mac.uuid);
    assert.equal(await resolveRequest('llama3.1:8b'), null, 'reachable through this PAIR: not relayed');
    assert.equal(await resolveRequest('qwen3:14b@another-machine'), null);
    assert.equal(await resolveRequest('missing:1b'), null);
  } finally {
    delete process.env.CUDAWEB_PAIR_DATA_DIR;
    delete process.env.PAIR_RELAY_ROUTER_URL;
    delete process.env.PAIR_RELAY_PORT;
    localRouter.close();
    macRouter.close();
    macApp.close();
  }
});

test.after(() => fs.rmSync(root, { recursive: true, force: true }));
