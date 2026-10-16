/**
 * cudaweb's side of the PAIR relay (shared protocol: ./relay-core.js and
 * docs/PAIR_RELAY.md). This file only adds what is cudaweb-specific: where
 * PAIR's files are, and choosing a relay peer for a "model@machine" request.
 *
 * CommonJS: imported by Next routes.
 */

const relay = require('./relay-core');
const { pairDataDir } = require('./pair');
const { sameHost } = require('./cluster');

/** PAIR's data directory (CUDAWEB_PAIR_DATA_DIR overrides it, as in cluster.js). */
function pairDir() {
  return process.env.CUDAWEB_PAIR_DATA_DIR || pairDataDir();
}

/** "qwen3:14b@studio-mac" -> { model: "qwen3:14b", machine: "studio-mac" }; no pin -> machine null. */
function splitPin(id) {
  const value = String(id || '');
  const at = value.lastIndexOf('@');
  if (at <= 0) return { model: value, machine: null };
  return { model: value.slice(0, at), machine: value.slice(at + 1) };
}

/**
 * The relay peer to send `requested` ("model" or "model@machine") to, among the
 * relay-only models: { peer, model } or null.
 */
async function resolveRequest(requested) {
  const { model, machine } = splitPin(requested);
  const offers = await relay.remoteModels(pairDir());
  const match = offers.find(o => o.name === model && (!machine || sameHost(o.peerName, machine)));
  if (!match) return null;
  const peer = await relay.peerForModel(pairDir(), model, match.peerUuid);
  return peer ? { peer, model } : null;
}

module.exports = { pairDir, splitPin, resolveRequest };
