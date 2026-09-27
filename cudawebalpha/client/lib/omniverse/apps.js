/**
 * Omniverse - which Omniverse apps this machine can run, and how to stream them.
 *
 * Omniverse no longer has a Launcher or Nucleus Workstation (both retired
 * 1 October 2025). Apps are installed standalone - Isaac Sim unpacked into a
 * folder, or a Kit app built from NVIDIA's kit-app-template - so they are
 * found by looking in the places people put them, plus any the user adds.
 *
 * Remote use is WebRTC streaming: the app runs headless on this machine's GPU
 * and a viewer on another device connects to
 *   TCP 49100  signaling
 *   UDP 47998  media
 * `publicIp` tells the app which of this machine's addresses to hand the
 * viewer - a Tailscale address makes it reachable from any network in the
 * tailnet, which is the "tunnel". Only one viewer per stream.
 *
 * CommonJS: used by Next routes and testable with plain node.
 */

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { getUserDataDirectory } = require('../utils/platform-paths');

const SIGNAL_PORT = 49100;
const STREAM_PORT = 47998;

const isWin = process.platform === 'win32';

function customAppsFile() {
  const dir = process.env.CUDAWEB_OMNIVERSE_DIR || path.join(getUserDataDirectory(), 'omniverse');
  return path.join(dir, 'apps.json');
}

/** Folders an Isaac Sim install commonly lives in, per platform. */
function isaacSimCandidates() {
  const home = os.homedir();
  const roots = [];
  const extra = process.env.CUDAWEB_OMNIVERSE_SEARCH;
  if (extra) roots.push(...extra.split(path.delimiter).filter(Boolean));
  if (isWin) {
    roots.push('C:\\isaacsim', path.join(home, 'isaacsim'), 'C:\\isaac-sim', 'D:\\isaacsim');
    // Installs made by the retired Launcher.
    const launcherPkgs = path.join(process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'ov', 'pkg');
    roots.push(...listDirs(launcherPkgs).filter((d) => /isaac-sim/i.test(path.basename(d))));
  } else {
    roots.push(path.join(home, 'isaacsim'), path.join(home, 'isaac-sim'), '/isaac-sim', '/opt/isaacsim');
    roots.push(...listDirs(path.join(home, '.local', 'share', 'ov', 'pkg')).filter((d) => /isaac-sim/i.test(path.basename(d))));
  }
  return [...new Set(roots)];
}

function listDirs(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => path.join(dir, e.name));
  } catch (_) {
    return [];
  }
}

function readVersion(root) {
  for (const name of ['VERSION', 'version.txt']) {
    try {
      const text = fs.readFileSync(path.join(root, name), 'utf8').trim();
      if (text) return text.split(/\s+/)[0];
    } catch (_) {
      /* next */
    }
  }
  const match = path.basename(root).match(/(\d+\.\d+(?:\.\d+)?)/);
  return match ? match[1] : null;
}

function stableId(kind, root) {
  return `${kind}-${crypto.createHash('sha1').update(root.toLowerCase()).digest('hex').slice(0, 10)}`;
}

/**
 * The streaming launcher inside an Isaac Sim install, newest name first.
 * 4.5+ ships isaac-sim.streaming.*; 4.2 used isaac-sim.headless.webrtc.*.
 */
function isaacStreamingScript(root) {
  const ext = isWin ? '.bat' : '.sh';
  for (const name of ['isaac-sim.streaming', 'isaac-sim.headless.webrtc']) {
    const file = path.join(root, name + ext);
    if (fs.existsSync(file)) return file;
  }
  return null;
}

/**
 * Isaac Sim's own Python launcher (python.bat / python.sh). Batch jobs run
 * through it so a script can `from isaacsim import SimulationApp` and use
 * Replicator without any setup on the node.
 */
function isaacPythonLauncher(root) {
  const file = path.join(root, isWin ? 'python.bat' : 'python.sh');
  return fs.existsSync(file) ? file : null;
}

function detectIsaacSim() {
  const found = [];
  for (const root of isaacSimCandidates()) {
    const script = isaacStreamingScript(root);
    if (!script) continue;
    found.push({
      id: stableId('isaac-sim', root),
      kind: 'isaac-sim',
      name: 'Isaac Sim',
      version: readVersion(root),
      root,
      launcher: script,
      pythonLauncher: isaacPythonLauncher(root),
      appendStreamArgs: true,
      source: 'detected'
    });
  }
  return found;
}

function loadCustomApps() {
  try {
    const list = JSON.parse(fs.readFileSync(customAppsFile(), 'utf8'));
    return Array.isArray(list) ? list : [];
  } catch (_) {
    return [];
  }
}

function saveCustomApps(list) {
  const file = customAppsFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(list, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

/**
 * A Kit app the user points at: typically the streaming launcher a
 * kit-app-template build produces, e.g.
 *   C:\my-kit-app\_build\windows-x86_64\release\my_company.my_usd_composer_streaming.kit.bat
 * The file must exist; arguments are split on spaces (quote-free on purpose -
 * this is a launcher path and a few flags, not a shell).
 */
function addCustomApp({ name, launcher, args, appendStreamArgs = true } = {}) {
  const file = String(launcher || '').trim().replace(/^"(.*)"$/, '$1');
  if (!file || !path.isAbsolute(file)) return { error: 'Give the full path to the app launcher.', status: 400 };
  let stat;
  try {
    stat = fs.statSync(file);
  } catch (_) {
    return { error: `Not found on this machine: ${file}`, status: 400 };
  }
  if (!stat.isFile()) return { error: 'The launcher must be a file (.bat, .sh, .exe or kit).', status: 400 };
  const list = loadCustomApps();
  const app = {
    id: stableId('kit-app', file),
    kind: 'kit-app',
    name: String(name || '').trim().slice(0, 64) || path.basename(file),
    version: null,
    root: path.dirname(file),
    launcher: file,
    args: String(args || '').trim().split(/\s+/).filter(Boolean).slice(0, 40),
    appendStreamArgs: appendStreamArgs !== false,
    source: 'added'
  };
  const next = list.filter((a) => a.id !== app.id).concat(app);
  saveCustomApps(next);
  return { app };
}

function removeCustomApp(id) {
  const list = loadCustomApps();
  const next = list.filter((a) => a.id !== id);
  if (next.length === list.length) return false;
  saveCustomApps(next);
  return true;
}

function listApps() {
  const apps = [...detectIsaacSim(), ...loadCustomApps().filter((a) => fs.existsSync(a.launcher))];
  const seen = new Set();
  return apps.filter((a) => (seen.has(a.id) ? false : seen.add(a.id)));
}

/** The livestream settings every Kit app understands (omni.kit.livestream.app). */
function streamArgs({ publicIp, signalPort = SIGNAL_PORT, streamPort = STREAM_PORT } = {}) {
  const key = '--/exts/omni.kit.livestream.app/primaryStream';
  const args = [`${key}/signalPort=${signalPort}`, `${key}/streamPort=${streamPort}`];
  if (publicIp) args.push(`${key}/publicIp=${publicIp}`);
  return args;
}

module.exports = {
  SIGNAL_PORT,
  STREAM_PORT,
  customAppsFile,
  listApps,
  addCustomApp,
  removeCustomApp,
  streamArgs,
  isaacSimCandidates
};
