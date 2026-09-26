/**
 * Robotics - the robots paired with THIS cudaweb machine.
 *
 * A robot is an NVIDIA Jetson / Orin edge device (or any Linux box) running
 * python/services/robotics/cudaweb_robot_agent.py. It pairs once with a
 * one-time code, then calls this machine: heartbeats carry telemetry and
 * collect queued commands, results come back, and inference is proxied to
 * whatever cudaweb serves (one machine or a cluster). The robot never listens
 * on the network, so it works behind NAT and over Tailscale.
 *
 * Stored as JSON in <userData>/robotics/robots.json rather than in the
 * Prisma database: it needs no migration on existing installs, and it is
 * small, per-machine state - the same reasoning as cudawebdc-node.json.
 * Robot tokens are stored only as SHA-256 hashes.
 *
 * CommonJS so it can be exercised directly with node, and imported by routes.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const { getUserDataDirectory } = require('../utils/platform-paths');

const PAIR_CODE_TTL_MS = 15 * 60 * 1000;
const OFFLINE_AFTER_MS = 20 * 1000;
const HEARTBEAT_INTERVAL_S = 3;
const MAX_TELEMETRY = 60;
const MAX_COMMANDS = 50;
const AGENT_VERSION = '1.0.0';

// Readable codes: no 0/O/1/I/L confusion when read off a screen.
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

let cache = null;
let cachePath = null;

function storeDir() {
  return process.env.CUDAWEB_ROBOTICS_DIR || path.join(getUserDataDirectory(), 'robotics');
}

function storePath() {
  return path.join(storeDir(), 'robots.json');
}

function emptyState() {
  return { version: 1, robots: {}, pairCodes: {} };
}

function load() {
  const file = storePath();
  if (cache && cachePath === file) return cache;
  try {
    cache = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!cache.robots) cache.robots = {};
    if (!cache.pairCodes) cache.pairCodes = {};
  } catch (_) {
    cache = emptyState();
  }
  cachePath = file;
  return cache;
}

/** Write atomically: a crash mid-write must not lose every paired robot. */
function save() {
  const file = storePath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(cache, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

function sha256(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

function randomCode() {
  const bytes = crypto.randomBytes(8);
  let out = '';
  for (let i = 0; i < 8; i += 1) out += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  return `${out.slice(0, 4)}-${out.slice(4)}`;
}

function normaliseCode(code) {
  const raw = String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  return raw.length === 8 ? `${raw.slice(0, 4)}-${raw.slice(4)}` : raw;
}

function prune(state, now = Date.now()) {
  for (const [code, entry] of Object.entries(state.pairCodes)) {
    if (entry.expiresAt < now) delete state.pairCodes[code];
  }
}

/** A one-time pairing code, valid for 15 minutes. */
function createPairCode({ name } = {}) {
  const state = load();
  prune(state);
  let code = randomCode();
  while (state.pairCodes[code]) code = randomCode();
  const now = Date.now();
  state.pairCodes[code] = {
    name: String(name || '').trim().slice(0, 64) || null,
    createdAt: now,
    expiresAt: now + PAIR_CODE_TTL_MS
  };
  save();
  return { code, expiresAt: state.pairCodes[code].expiresAt };
}

// Refuse a flood of wrong codes. A code carries ~40 bits and lives 15
// minutes, so this is belt and braces rather than the only defence.
const failures = [];
function tooManyFailures(now = Date.now()) {
  while (failures.length && failures[0] < now - 10 * 60 * 1000) failures.shift();
  return failures.length >= 20;
}

/**
 * Redeem a code. Returns {robot, token} - the token is shown to the robot
 * exactly once - or {error, status}.
 */
function enrollRobot({ code, name, info, address } = {}) {
  if (tooManyFailures()) {
    return { error: 'Too many failed pairing attempts. Wait ten minutes and create a new code.', status: 429 };
  }
  const state = load();
  prune(state);
  const key = normaliseCode(code);
  const entry = state.pairCodes[key];
  if (!entry) {
    failures.push(Date.now());
    return { error: 'That pairing code is not valid or has expired. Create a new one in the Robotics tab.', status: 403 };
  }
  delete state.pairCodes[key];

  const id = `rb_${crypto.randomBytes(6).toString('hex')}`;
  const token = crypto.randomBytes(32).toString('base64url');
  const now = Date.now();
  state.robots[id] = {
    id,
    name: entry.name || String(name || '').trim().slice(0, 64) || info?.hostname || id,
    tokenHash: sha256(token),
    createdAt: now,
    lastSeen: now,
    address: address || null,
    info: sanitiseInfo(info),
    telemetry: [],
    commands: []
  };
  save();
  return { robot: publicRobot(state.robots[id]), token };
}

/** The robot a bearer token belongs to, or null. Constant-time comparison. */
function robotForToken(token) {
  if (!token) return null;
  const hash = Buffer.from(sha256(token), 'hex');
  const state = load();
  for (const robot of Object.values(state.robots)) {
    const stored = Buffer.from(robot.tokenHash, 'hex');
    if (stored.length === hash.length && crypto.timingSafeEqual(stored, hash)) return robot;
  }
  return null;
}

function sanitiseInfo(info) {
  if (!info || typeof info !== 'object') return {};
  const pick = {};
  for (const key of [
    'hostname', 'model', 'l4t', 'jetpack', 'os', 'kernel', 'arch', 'cuda',
    'cpuCores', 'memTotalMb', 'isJetson', 'agentVersion', 'python', 'ros2'
  ]) {
    if (info[key] !== undefined) pick[key] = typeof info[key] === 'string' ? info[key].slice(0, 200) : info[key];
  }
  return pick;
}

function sanitiseTelemetry(t) {
  if (!t || typeof t !== 'object') return null;
  const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const temps = {};
  if (t.temps && typeof t.temps === 'object') {
    for (const [k, v] of Object.entries(t.temps).slice(0, 16)) {
      if (num(v) !== null) temps[String(k).slice(0, 24)] = v;
    }
  }
  return {
    at: Date.now(),
    cpuPercent: num(t.cpuPercent),
    gpuPercent: num(t.gpuPercent),
    memUsedMb: num(t.memUsedMb),
    memTotalMb: num(t.memTotalMb),
    powerMw: num(t.powerMw),
    powerMode: typeof t.powerMode === 'string' ? t.powerMode.slice(0, 40) : null,
    temps,
    uptimeS: num(t.uptimeS),
    source: typeof t.source === 'string' ? t.source.slice(0, 20) : null
  };
}

/**
 * A robot checked in. Records telemetry and hands over queued commands,
 * marking them delivered.
 */
function heartbeat(robot, { info, telemetry, address } = {}) {
  const state = load();
  const current = state.robots[robot.id];
  if (!current) return null;
  current.lastSeen = Date.now();
  if (address) current.address = address;
  if (info) current.info = { ...current.info, ...sanitiseInfo(info) };
  const sample = sanitiseTelemetry(telemetry);
  if (sample) {
    current.telemetry.push(sample);
    if (current.telemetry.length > MAX_TELEMETRY) current.telemetry.splice(0, current.telemetry.length - MAX_TELEMETRY);
  }
  const due = current.commands.filter((c) => c.status === 'queued');
  for (const c of due) {
    c.status = 'delivered';
    c.deliveredAt = Date.now();
  }
  save();
  return {
    commands: due.map(({ id, type, payload, createdAt }) => ({ id, type, payload, createdAt })),
    nextBeatS: HEARTBEAT_INTERVAL_S,
    robotId: current.id,
    name: current.name
  };
}

const COMMAND_TYPES = new Set(['ping', 'prompt', 'message', 'custom']);

function queueCommand(robotId, { type, payload } = {}) {
  const state = load();
  const robot = state.robots[robotId];
  if (!robot) return { error: 'No such robot.', status: 404 };
  if (!COMMAND_TYPES.has(type)) return { error: `type must be one of ${[...COMMAND_TYPES].join(', ')}`, status: 400 };
  const text = JSON.stringify(payload ?? null);
  if (text.length > 64 * 1024) return { error: 'payload too large (64 KB max)', status: 413 };
  const command = {
    id: `cmd_${crypto.randomBytes(6).toString('hex')}`,
    type,
    payload: payload ?? null,
    status: 'queued',
    createdAt: Date.now(),
    deliveredAt: null,
    finishedAt: null,
    result: null
  };
  robot.commands.push(command);
  if (robot.commands.length > MAX_COMMANDS) robot.commands.splice(0, robot.commands.length - MAX_COMMANDS);
  save();
  return { command };
}

function recordResult(robot, { commandId, ok, result } = {}) {
  const state = load();
  const current = state.robots[robot.id];
  const command = current?.commands.find((c) => c.id === commandId);
  if (!command) return { error: 'No such command for this robot.', status: 404 };
  const text = JSON.stringify(result ?? null);
  command.result = text.length > 64 * 1024 ? { truncated: true, preview: text.slice(0, 4096) } : result ?? null;
  command.status = ok === false ? 'failed' : 'done';
  command.finishedAt = Date.now();
  current.lastSeen = Date.now();
  save();
  return { command };
}

function renameRobot(robotId, name) {
  const state = load();
  const robot = state.robots[robotId];
  if (!robot) return null;
  robot.name = String(name || '').trim().slice(0, 64) || robot.name;
  save();
  return publicRobot(robot);
}

function removeRobot(robotId) {
  const state = load();
  if (!state.robots[robotId]) return false;
  delete state.robots[robotId];
  save();
  return true;
}

/** A robot as the UI sees it: never the token hash. */
function publicRobot(robot, now = Date.now()) {
  const latest = robot.telemetry[robot.telemetry.length - 1] || null;
  return {
    id: robot.id,
    name: robot.name,
    createdAt: robot.createdAt,
    lastSeen: robot.lastSeen,
    online: now - robot.lastSeen < OFFLINE_AFTER_MS,
    address: robot.address,
    info: robot.info,
    latest,
    history: robot.telemetry.map((t) => ({ at: t.at, cpu: t.cpuPercent, gpu: t.gpuPercent, powerMw: t.powerMw })),
    commands: robot.commands.slice(-15).reverse()
  };
}

function listRobots() {
  const state = load();
  prune(state);
  const now = Date.now();
  return Object.values(state.robots)
    .sort((a, b) => a.createdAt - b.createdAt)
    .map((r) => publicRobot(r, now));
}

function activePairCodes() {
  const state = load();
  prune(state);
  return Object.entries(state.pairCodes).map(([code, e]) => ({ code, name: e.name, expiresAt: e.expiresAt }));
}

/** For tests: forget the in-memory copy. */
function _reset() {
  cache = null;
  cachePath = null;
  failures.length = 0;
}

module.exports = {
  AGENT_VERSION,
  HEARTBEAT_INTERVAL_S,
  OFFLINE_AFTER_MS,
  storePath,
  createPairCode,
  enrollRobot,
  robotForToken,
  heartbeat,
  queueCommand,
  recordResult,
  renameRobot,
  removeRobot,
  listRobots,
  activePairCodes,
  _reset
};
