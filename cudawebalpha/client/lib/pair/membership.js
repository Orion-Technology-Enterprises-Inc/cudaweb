/**
 * cudaweb's node network, kept in line with NVIDIA PAIR's cluster.
 *
 * lib/pair/cluster.js reads PAIR and holds the rules (who hosts, how a
 * signature is checked). This module does the network side: which PAIR
 * members run cudaweb, both halves of the signed join, and revoking machines
 * PAIR has removed. Server-only (Next routes in the Electron main process).
 *
 * The join, in three signed steps over the app's port (1717):
 *
 *   member -> host  hello  {from, nonce}
 *   host  -> member        {challenge, signature: host signs (nonce, challenge)}
 *   member -> host  prove  {challenge, signature: member signs challenge}
 *   host  -> member        {code, addresses, bindChallenge,
 *                           signature: host signs (challenge, code)}
 *       member enrolls with the code exactly as a typed code would
 *   member -> host  bind   {nodeId, signature: member signs (bindChallenge, nodeId)}
 *       host records PAIR member -> cudaweb node, for reconcile()
 *
 * Each side checks the other against the certificate ITS OWN PAIR pinned, so
 * neither has to trust anything the network says. Challenges are single-use
 * and expire after a minute; the code is single-use and expires in two.
 */

import clusterLib from './cluster';
import { candidateEndpoints } from '@/lib/network/overlay';
import { peerPort } from '@/lib/messaging/peers';

// CommonJS (the main process requires it too); same import pattern as lib/pair/pair.
const { link, electHost, forget, nonce, readCluster, signAsSelf, staleLinks, verifyMember } =
  clusterLib.default || clusterLib;

// This machine's own coordinator. Overridable so a test can run beside an
// installed cudaweb without touching its coordinator.
const LOCAL_COORDINATOR = (process.env.CUDAWEBDC_LOCAL_COORDINATOR_URL || 'http://127.0.0.1:31330').replace(/\/+$/, '');
const COORDINATOR_PORT = Number(new URL(LOCAL_COORDINATOR).port) || 31330;
const PROBE_TTL_MS = 20000;
const CHALLENGE_TTL_MS = 60000;
const CODE_TTL_S = 120;

function adminToken() {
  return process.env.CUDAWEBDC_ADMIN_TOKEN || '';
}

async function getJson(url, { timeoutMs = 1500, ...init } = {}) {
  const res = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(timeoutMs), ...init });
  const body = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, body };
}

// --- what each PAIR member runs -------------------------------------------------

const probes = (globalThis.__cudawebPairProbes ||= new Map());

/**
 * What answers on a PAIR member's app port.
 *
 *   { app: 'cudaweb', pairJoin: true }   a cudaweb that joins through PAIR
 *   { app: 'cudaweb', pairJoin: false }  an older cudaweb: it runs its own
 *                                        coordinator and must be updated (or
 *                                        given a code) to join this one
 *   { app: null }                        not cudaweb - PAIR only, or alphaweb
 *
 * Cached briefly: the Organization tab asks every few seconds.
 */
async function probeMember(member) {
  if (!member.ip) return { app: null };
  const cached = probes.get(member.uuid);
  if (cached && Date.now() - cached.at < PROBE_TTL_MS && cached.ip === member.ip) return cached.result;

  const base = `http://${member.ip}:${peerPort()}`;
  let result = { app: null };
  try {
    const { ok, body } = await getJson(`${base}/api/pair/identity`);
    if (ok && body.app === 'cudaweb') {
      result = { app: 'cudaweb', pairJoin: body.pairJoin === 1, pairUuid: body.pairUuid || null, base };
    }
  } catch (_) {
    /* not answering on this path */
  }
  if (!result.app) {
    try {
      // Builds before PAIR-based membership have /api/pair, and only cudaweb has it.
      const { ok, body } = await getJson(`${base}/api/pair`);
      if (ok && body && 'cudawebEngine' in body) result = { app: 'cudaweb', pairJoin: false, base };
    } catch (_) {
      /* nothing there */
    }
  }
  probes.set(member.uuid, { at: Date.now(), ip: member.ip, result });
  return result;
}

/**
 * PAIR's cluster as cudaweb sees it right now.
 *
 * { cluster, host, selfIsHost, members: [{...member, cudaweb}] }, or
 * { cluster: null } when this machine is in no PAIR cluster.
 */
export async function clusterPlan() {
  const cluster = readCluster();
  if (!cluster) return { cluster: null, host: null, selfIsHost: false, members: [] };

  const found = await Promise.all(cluster.members.map((m) => (m.isSelf ? { app: 'cudaweb', pairJoin: true } : probeMember(m))));
  const members = cluster.members.map((m, i) => ({ ...m, cudaweb: found[i] }));
  const host = electHost(cluster, (m) => members.find((x) => x.uuid === m.uuid)?.cudaweb?.app === 'cudaweb');
  return { cluster, host, selfIsHost: Boolean(host?.isSelf), members };
}

// --- host side ------------------------------------------------------------------------

const challenges = (globalThis.__cudawebPairChallenges ||= new Map());

function issueChallenge(purpose, from) {
  const value = nonce();
  challenges.set(`${purpose}:${from}`, { value, expires: Date.now() + CHALLENGE_TTL_MS });
  return value;
}

function takeChallenge(purpose, from, presented) {
  const key = `${purpose}:${from}`;
  const entry = challenges.get(key);
  challenges.delete(key); // single use, whatever the outcome
  return Boolean(entry && entry.value === presented && entry.expires > Date.now());
}

async function networkMode() {
  try {
    const { ok, body } = await getJson(`${LOCAL_COORDINATOR}/v1/network`);
    return (ok && body.mode) || null;
  } catch (_) {
    return null;
  }
}

async function mintMemberCode(note) {
  const { ok, status, body } = await getJson(`${LOCAL_COORDINATOR}/v1/enroll/code`, {
    method: 'POST',
    timeoutMs: 8000,
    headers: { Authorization: `Bearer ${adminToken()}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ kind: 'member', ttlSeconds: CODE_TTL_S, maxUses: 1, note })
  });
  if (!ok || !body.code) throw new Error(body.error || `the coordinator would not mint a code (${status})`);
  return body.code;
}

/**
 * One step of the join, on the HOST. Returns { status, body }.
 * `caller` is the address the request came from (null under `next dev`).
 */
export async function hostJoinStep(request, caller) {
  const plan = await clusterPlan();
  const { cluster } = plan;
  if (!cluster) return { status: 409, body: { error: 'This machine is not in an NVIDIA PAIR cluster.' } };
  if (!plan.selfIsHost) {
    return {
      status: 409,
      body: { error: `This machine does not host cudaweb for this PAIR cluster; ${plan.host?.name || 'no machine'} does.` }
    };
  }
  if (!adminToken()) return { status: 503, body: { error: 'The coordinator on this machine has not started yet.' } };

  const { step, clusterId, from } = request;
  if (clusterId !== cluster.clusterId) {
    return { status: 403, body: { error: 'That machine is in a different NVIDIA PAIR cluster.' } };
  }
  const member = cluster.members.find((m) => m.uuid === from && !m.isSelf);
  if (!member) return { status: 403, body: { error: 'That machine is not a member of this NVIDIA PAIR cluster.' } };
  // PAIR knows where its members are. A request for a member from somewhere
  // else is refused even before its signature is looked at.
  if (caller && member.ip && caller !== member.ip) {
    return { status: 403, body: { error: `PAIR has ${member.name} at ${member.ip}, not ${caller}.` } };
  }

  const self = cluster.self.uuid;

  if (step === 'hello') {
    const challenge = issueChallenge('join', from);
    return {
      status: 200,
      body: {
        host: self,
        hostName: cluster.self.name,
        challenge,
        signature: signAsSelf({ purpose: 'host', clusterId: cluster.clusterId, from: self, to: from, nonce: request.nonce, extra: challenge })
      }
    };
  }

  if (step === 'prove') {
    if (!takeChallenge('join', from, request.challenge)) {
      return { status: 403, body: { error: 'That challenge is unknown, used or expired; start again.' } };
    }
    const proof = verifyMember(cluster, { purpose: 'join', clusterId: cluster.clusterId, from, to: self, nonce: request.challenge }, request.signature);
    if (!proof.ok) return { status: 403, body: { error: proof.reason } };

    const code = await mintMemberCode(`NVIDIA PAIR: ${member.name}`);
    const mode = await networkMode();
    const addresses = candidateEndpoints(COORDINATOR_PORT, mode).map(({ endpoint, kind }) => ({ address: endpoint, kind }));
    const bindChallenge = issueChallenge('bind', from);
    return {
      status: 200,
      body: {
        code,
        addresses,
        bindChallenge,
        signature: signAsSelf({ purpose: 'grant', clusterId: cluster.clusterId, from: self, to: from, nonce: request.challenge, extra: code })
      }
    };
  }

  if (step === 'bind') {
    if (!takeChallenge('bind', from, request.challenge)) {
      return { status: 403, body: { error: 'That challenge is unknown, used or expired.' } };
    }
    const nodeId = String(request.nodeId || '');
    const proof = verifyMember(cluster, { purpose: 'bind', clusterId: cluster.clusterId, from, to: self, nonce: request.challenge, extra: nodeId }, request.signature);
    if (!proof.ok) return { status: 403, body: { error: proof.reason } };
    link(cluster.clusterId, from, nodeId, member.name);
    return { status: 200, body: { ok: true } };
  }

  return { status: 400, body: { error: 'step must be hello, prove or bind' } };
}

/**
 * On the host: revoke the cudaweb node of every PAIR member PAIR no longer has.
 * Returns what was revoked. Called on a timer from the main process.
 */
export async function reconcile() {
  const plan = await clusterPlan();
  if (!plan.selfIsHost && plan.cluster) return { revoked: [], host: plan.host?.name || null };
  const revoked = [];
  for (const stale of staleLinks(plan.cluster)) {
    try {
      const res = await getJson(`${LOCAL_COORDINATOR}/v1/nodes/${encodeURIComponent(stale.nodeId)}/revoke`, {
        method: 'POST',
        timeoutMs: 5000,
        headers: { Authorization: `Bearer ${adminToken()}` }
      });
      // 404: the node was already removed in cudaweb. Either way the link is done.
      if (res.ok || res.status === 404) {
        forget(stale.uuid);
        revoked.push({ name: stale.name, nodeId: stale.nodeId });
      }
    } catch (_) {
      /* coordinator not up yet; the next pass retries */
    }
  }
  return { revoked, host: plan.host?.name || null };
}

// --- member side ------------------------------------------------------------------------

async function postStep(host, body) {
  const { ok, status, body: reply } = await getJson(`${host.cudaweb.base}/api/pair/join`, {
    method: 'POST',
    timeoutMs: 15000,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  if (!ok) throw new Error(reply.error || `${host.name} refused (HTTP ${status})`);
  return reply;
}

/**
 * Join the elected host's coordinator by proving PAIR membership.
 * Returns the credentials the join route issued ({nodeId, nodeToken, ...}).
 */
export async function joinViaPair(plan) {
  const { cluster, host } = plan;
  const self = cluster.self.uuid;
  if (!host?.cudaweb?.pairJoin) {
    throw new Error(`${host?.name || 'The host'} runs an older cudaweb that cannot admit machines through PAIR. Update it, or join with a code.`);
  }
  const base = { clusterId: cluster.clusterId, from: self };

  const mine = nonce();
  const hello = await postStep(host, { ...base, step: 'hello', nonce: mine });
  if (hello.host !== host.uuid) throw new Error(`${host.name} answered as a different PAIR machine`);
  const hostProof = verifyMember(cluster, { purpose: 'host', clusterId: cluster.clusterId, from: host.uuid, to: self, nonce: mine, extra: hello.challenge }, hello.signature);
  if (!hostProof.ok) throw new Error(`${host.name} could not prove it is the PAIR member it claims: ${hostProof.reason}`);

  const granted = await postStep(host, {
    ...base,
    step: 'prove',
    challenge: hello.challenge,
    signature: signAsSelf({ purpose: 'join', clusterId: cluster.clusterId, from: self, to: host.uuid, nonce: hello.challenge })
  });
  const grantProof = verifyMember(cluster, { purpose: 'grant', clusterId: cluster.clusterId, from: host.uuid, to: self, nonce: hello.challenge, extra: granted.code }, granted.signature);
  if (!grantProof.ok) throw new Error(`the code from ${host.name} was not signed by it: ${grantProof.reason}`);

  // Enroll exactly as a typed code would - one enrollment path, not two.
  const { ok, body: joined } = await getJson(`http://127.0.0.1:${peerPort()}/api/cudawebdc/join`, {
    method: 'POST',
    timeoutMs: 60000,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ addresses: granted.addresses, code: granted.code })
  });
  if (!ok || !joined.nodeToken) throw new Error(joined.error || 'enrollment with the PAIR-issued code failed');

  try {
    await postStep(host, {
      ...base,
      step: 'bind',
      challenge: granted.bindChallenge,
      nodeId: joined.nodeId,
      signature: signAsSelf({ purpose: 'bind', clusterId: cluster.clusterId, from: self, to: host.uuid, nonce: granted.bindChallenge, extra: joined.nodeId })
    });
  } catch (_) {
    // Joined either way. Without the binding the host cannot revoke this node
    // automatically when PAIR removes it; an admin still can by hand.
  }

  return {
    coordinatorUrl: joined.coordinatorUrl,
    nodeId: joined.nodeId,
    nodeToken: joined.nodeToken,
    dataAddress: joined.dataAddress,
    autoApproved: joined.autoApproved
  };
}
