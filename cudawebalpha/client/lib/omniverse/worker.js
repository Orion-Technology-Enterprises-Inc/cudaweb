/**
 * Omniverse batch worker - this machine's share of the cluster's jobs.
 *
 * Runs in the app's main process (like the node heartbeat) so it keeps going
 * with the window minimised. It asks the coordinator this machine JOINED for a
 * shard only when ALL of these hold:
 *   - the owner switched "accept Omniverse jobs" on (userData/omniverse/
 *     worker.json) - off by default; a job is someone else's Python running here
 *   - this machine has node credentials (it joined and was approved)
 *   - Isaac Sim with its python launcher is installed here
 *   - nothing is streaming from this machine (the GPU is in use)
 *   - no shard is already running
 *
 * A shard runs as:
 *   <isaac>/python.(bat|sh) script.py --shard i --num-shards N --output DIR [args]
 * with CUDAWEB_JOB_ID, CUDAWEB_SHARD_INDEX, CUDAWEB_SHARD_COUNT and
 * CUDAWEB_OUTPUT_DIR set. Output stays on this machine under
 * userData/omniverse/jobs/<job>/shard-<i>; its size and file count are
 * reported. The coordinator can cancel a running shard in reply to a report.
 *
 * CommonJS, no Electron imports: createWorker() takes the userData directory,
 * so it runs under plain node for tests.
 */

const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const isWin = process.platform === 'win32';
const POLL_MS = 20000;
const REPORT_MS = 30000;
const MAX_LOG_LINES = 120;

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (_) {
    return null;
  }
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

/** Size and count of everything under dir. */
function measure(dir) {
  let bytes = 0;
  let files = 0;
  const walk = (d) => {
    let entries;
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch (_) {
      return;
    }
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else {
        try {
          bytes += fs.statSync(p).size;
          files += 1;
        } catch (_) {
          /* vanished */
        }
      }
    }
  };
  walk(dir);
  return { bytes, files };
}

function killTree(pid) {
  if (!pid) return;
  try {
    if (isWin) spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true });
    else process.kill(-pid, 'SIGTERM');
  } catch (_) {
    /* gone */
  }
}

function consentFile(userDataDir) {
  return path.join(userDataDir, 'omniverse', 'worker.json');
}

function getConsent(userDataDir) {
  return Boolean(readJson(consentFile(userDataDir))?.enabled);
}

function setConsent(userDataDir, enabled) {
  writeJson(consentFile(userDataDir), { enabled: Boolean(enabled), changedAt: Date.now() });
  return getConsent(userDataDir);
}

function createWorker({ userDataDir, log = console.log, pollMs = POLL_MS, reportMs = REPORT_MS } = {}) {
  const state = {
    current: null, // { jobId, name, shard, numShards, startedAt, outputDir, pid, log[] }
    history: [], // last results
    lastCheck: null,
    lastSkip: null,
    lastError: null
  };
  let pollTimer = null;
  let reportTimer = null;
  let child = null;
  let stopped = false;

  const credentials = () => {
    const c = readJson(path.join(userDataDir, 'cudawebdc-node.json'));
    return c?.nodeToken && c?.coordinatorUrl ? c : null;
  };

  async function coordinator(creds, method, urlPath, body) {
    const res = await fetch(`${creds.coordinatorUrl.replace(/\/+$/, '')}${urlPath}`, {
      method,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${creds.nodeToken}` },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15000)
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
  }

  function isaacSim() {
    // Required lazily so the worker picks up an install made while running.
    const { listApps } = require('./apps');
    return listApps().find((a) => a.kind === 'isaac-sim' && a.pythonLauncher) || null;
  }

  function streaming() {
    return Boolean(globalThis.__cudawebOmniverse?.session?.running);
  }

  function skip(reason) {
    if (state.lastSkip !== reason) log(`[omniverse-worker] not taking jobs: ${reason}`);
    state.lastSkip = reason;
    return false;
  }

  async function report(stateName, extra = {}) {
    const cur = state.current;
    const creds = credentials();
    if (!cur || !creds) return {};
    const out = measure(cur.outputDir);
    try {
      return await coordinator(creds, 'POST', `/v1/jobs/${cur.jobId}/shards/${cur.shard}`, {
        state: stateName,
        outputPath: cur.outputDir,
        outputBytes: out.bytes,
        outputFiles: out.files,
        ...extra
      });
    } catch (err) {
      state.lastError = `report failed: ${err.message}`;
      return {};
    }
  }

  function finish(exitCode, signalName) {
    clearInterval(reportTimer);
    reportTimer = null;
    const cur = state.current;
    if (!cur) return;
    const ok = exitCode === 0 && !cur.cancelled;
    const message = cur.cancelled
      ? 'cancelled by the organization admin'
      : ok
        ? 'finished'
        : `exited with ${exitCode ?? signalName}: ${cur.log.slice(-3).join(' | ').slice(0, 400)}`;
    const out = measure(cur.outputDir);
    report(ok ? 'done' : 'failed', { exitCode: exitCode ?? -1, message }).finally(() => {
      state.history.unshift({
        jobId: cur.jobId,
        name: cur.name,
        shard: cur.shard,
        numShards: cur.numShards,
        state: ok ? 'done' : cur.cancelled ? 'cancelled' : 'failed',
        exitCode,
        message,
        outputDir: cur.outputDir,
        outputBytes: out.bytes,
        outputFiles: out.files,
        startedAt: cur.startedAt,
        finishedAt: Date.now()
      });
      state.history = state.history.slice(0, 20);
      log(`[omniverse-worker] ${cur.name} shard ${cur.shard + 1}/${cur.numShards}: ${message}`);
      state.current = null;
      child = null;
      schedule(2000); // look for the next shard soon
    });
  }

  function run(work, isaac) {
    const jobDir = path.join(userDataDir, 'omniverse', 'jobs', work.jobId);
    const outputDir = path.join(jobDir, `shard-${work.shard}`);
    fs.mkdirSync(outputDir, { recursive: true });
    const scriptPath = path.join(jobDir, 'script.py');
    fs.writeFileSync(scriptPath, work.script, 'utf8');

    const args = [scriptPath, '--shard', String(work.shard), '--num-shards', String(work.numShards),
      '--output', outputDir, ...(work.args || [])];
    const isBat = /\.(bat|cmd)$/i.test(isaac.pythonLauncher);
    const command = isWin && isBat ? 'cmd.exe' : isaac.pythonLauncher;
    const commandArgs = isWin && isBat ? ['/d', '/c', isaac.pythonLauncher, ...args] : args;

    state.current = {
      jobId: work.jobId,
      name: work.name,
      shard: work.shard,
      numShards: work.numShards,
      startedAt: Date.now(),
      outputDir,
      pid: null,
      cancelled: false,
      log: []
    };
    const push = (d) => {
      for (const line of String(d).split(/\r?\n/)) if (line.trim()) state.current?.log.push(line.slice(0, 400));
      if (state.current && state.current.log.length > MAX_LOG_LINES) state.current.log.splice(0, state.current.log.length - MAX_LOG_LINES);
    };
    log(`[omniverse-worker] running ${work.name} shard ${work.shard + 1}/${work.numShards}`);
    try {
      child = spawn(command, commandArgs, {
        cwd: isaac.root,
        env: {
          ...process.env,
          CUDAWEB_JOB_ID: work.jobId,
          CUDAWEB_SHARD_INDEX: String(work.shard),
          CUDAWEB_SHARD_COUNT: String(work.numShards),
          CUDAWEB_OUTPUT_DIR: outputDir
        },
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        detached: !isWin
      });
    } catch (err) {
      push(`[cudaweb] could not start: ${err.message}`);
      finish(-1);
      return;
    }
    state.current.pid = child.pid;
    child.stdout.on('data', push);
    child.stderr.on('data', push);
    child.on('error', (err) => {
      push(`[cudaweb] ${err.message}`);
    });
    child.on('exit', (code, signal) => finish(code, signal));

    report('running', { message: 'started' });
    reportTimer = setInterval(async () => {
      const reply = await report('running');
      if (reply.cancel && state.current && !state.current.cancelled) {
        state.current.cancelled = true;
        log(`[omniverse-worker] cancelling ${work.name} shard ${work.shard + 1}: ${reply.reason || 'admin cancelled'}`);
        killTree(state.current.pid);
      }
    }, reportMs);
  }

  async function tick() {
    if (stopped || state.current) return;
    state.lastCheck = Date.now();
    if (!getConsent(userDataDir)) return skip('switched off on this machine');
    const creds = credentials();
    if (!creds) return skip('this machine has not joined a cudawebDC cluster');
    const isaac = isaacSim();
    if (!isaac) return skip('no Isaac Sim with python launcher installed');
    if (streaming()) return skip('an Omniverse stream is using the GPU');
    state.lastSkip = null;
    try {
      const { work } = await coordinator(creds, 'POST', '/v1/jobs/claim', {});
      state.lastError = null;
      if (work) run(work, isaac);
    } catch (err) {
      state.lastError = `claim failed: ${err.message}`;
    }
  }

  function schedule(delay = pollMs) {
    if (stopped) return;
    clearTimeout(pollTimer);
    pollTimer = setTimeout(async () => {
      await tick().catch((err) => {
        state.lastError = err.message;
      });
      if (!state.current) schedule();
    }, delay);
  }

  return {
    start() {
      stopped = false;
      schedule(3000);
    },
    stop() {
      stopped = true;
      clearTimeout(pollTimer);
      clearInterval(reportTimer);
      if (state.current) {
        state.current.cancelled = true;
        killTree(state.current.pid);
      }
    },
    tickNow: tick,
    status() {
      const cur = state.current;
      return {
        enabled: getConsent(userDataDir),
        joined: Boolean(credentials()),
        isaacSim: (() => {
          const a = isaacSim();
          return a ? { name: a.name, version: a.version } : null;
        })(),
        streaming: streaming(),
        current: cur ? { ...cur, log: cur.log.slice(-30), outputSoFar: measure(cur.outputDir) } : null,
        history: state.history,
        lastCheck: state.lastCheck,
        waitingBecause: state.lastSkip,
        lastError: state.lastError
      };
    }
  };
}

module.exports = { createWorker, getConsent, setConsent, consentFile };
