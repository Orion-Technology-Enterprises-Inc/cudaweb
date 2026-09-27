/**
 * Omniverse streaming sessions on THIS machine.
 *
 * One session at a time: a Kit app's WebRTC stream owns TCP 49100 and UDP
 * 47998, and a second app on the same ports would fail to bind. The child
 * process lives in the app's own process (routes run inside Electron's main
 * process), is remembered on globalThis so Next's module reloads do not lose
 * it, and is stopped when cudaweb quits (electron/main.js).
 */

const { spawn, spawnSync } = require('child_process');
const net = require('net');

const { listApps, streamArgs, SIGNAL_PORT, STREAM_PORT } = require('./apps');

const isWin = process.platform === 'win32';
const MAX_LOG_LINES = 200;

function state() {
  if (!globalThis.__cudawebOmniverse) {
    globalThis.__cudawebOmniverse = { session: null, stopAll };
  }
  return globalThis.__cudawebOmniverse;
}

function pushLog(session, text) {
  for (const line of String(text).split(/\r?\n/)) {
    if (!line.trim()) continue;
    session.log.push(line.slice(0, 400));
  }
  if (session.log.length > MAX_LOG_LINES) session.log.splice(0, session.log.length - MAX_LOG_LINES);
}

/** Is something accepting connections on 127.0.0.1:port? */
function portOpen(port, timeoutMs = 600) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port });
    const done = (value) => {
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(timeoutMs, () => done(false));
    socket.on('connect', () => done(true));
    socket.on('error', () => done(false));
  });
}

async function startSession({ appId, publicIp, acceptEula = false, signalPort = SIGNAL_PORT, streamPort = STREAM_PORT } = {}) {
  const s = state();
  if (s.session && s.session.running) {
    return { error: `${s.session.appName} is already streaming. Stop it first - one stream per machine.`, status: 409 };
  }
  const app = listApps().find((a) => a.id === appId);
  if (!app) return { error: 'That app is not installed on this machine.', status: 404 };
  if (await portOpen(signalPort)) {
    return {
      error: `Port ${signalPort} is already in use - another Omniverse app is probably streaming. Close it first.`,
      status: 409
    };
  }

  const args = [...(app.args || []), ...(app.appendStreamArgs ? streamArgs({ publicIp, signalPort, streamPort }) : [])];
  const isScript = /\.(bat|cmd)$/i.test(app.launcher);
  // .bat files need cmd; everything else runs directly. No shell string is
  // built from user input - the launcher and each argument stay separate.
  const command = isWin && isScript ? 'cmd.exe' : app.launcher;
  const commandArgs = isWin && isScript ? ['/d', '/c', app.launcher, ...args] : args;

  let child;
  try {
    child = spawn(command, commandArgs, {
      cwd: app.root,
      // Isaac Sim asks for its EULA on first run, and a headless launch has no
      // terminal to answer. The variable is set ONLY when the person ticked the
      // acceptance box in the Omniverse tab - never on their behalf.
      env: acceptEula ? { ...process.env, OMNI_KIT_ACCEPT_EULA: 'YES' } : { ...process.env },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      detached: !isWin // own process group on Linux, so stop reaches every child
    });
  } catch (err) {
    return { error: `Could not start ${app.name}: ${err.message}`, status: 500 };
  }

  const session = {
    id: `ov_${Date.now().toString(36)}`,
    appId: app.id,
    appName: app.name,
    appVersion: app.version,
    pid: child.pid,
    publicIp: publicIp || null,
    signalPort,
    streamPort,
    startedAt: Date.now(),
    endedAt: null,
    exitCode: null,
    running: true,
    listening: false,
    log: [],
    command: [app.launcher, ...args].join(' ')
  };
  child.stdout.on('data', (d) => pushLog(session, d));
  child.stderr.on('data', (d) => pushLog(session, d));
  child.on('exit', (code, signal) => {
    session.running = false;
    session.listening = false;
    session.endedAt = Date.now();
    session.exitCode = code ?? signal ?? null;
    pushLog(session, `[cudaweb] ${app.name} exited (${session.exitCode})`);
  });
  child.on('error', (err) => {
    session.running = false;
    pushLog(session, `[cudaweb] failed to start: ${err.message}`);
  });
  s.session = session;
  s.child = child;
  return { session: publicSession(session) };
}

function killTree(pid) {
  if (!pid) return;
  try {
    if (isWin) {
      // A Kit app is a tree (cmd -> kit.exe -> helpers); only /T reaches it all.
      spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true });
    } else {
      process.kill(-pid, 'SIGTERM');
    }
  } catch (_) {
    /* already gone */
  }
}

function stopSession() {
  const s = state();
  if (!s.session || !s.session.running) return false;
  killTree(s.session.pid);
  pushLog(s.session, '[cudaweb] stop requested');
  return true;
}

function stopAll() {
  stopSession();
}

/** Refresh whether the signaling port is actually up, then describe it. */
async function currentSession() {
  const s = state();
  if (!s.session) return null;
  if (s.session.running) s.session.listening = await portOpen(s.session.signalPort);
  return publicSession(s.session);
}

function publicSession(session, { includeLog = true } = {}) {
  const { log, ...rest } = session;
  return includeLog ? { ...rest, log: log.slice(-60) } : rest;
}

module.exports = { startSession, stopSession, stopAll, currentSession, portOpen, publicSession, state };
