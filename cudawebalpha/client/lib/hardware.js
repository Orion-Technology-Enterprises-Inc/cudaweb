import os from 'os';
import fs from 'fs';
import path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);

/**
 * What this machine actually is: CPU, RAM and GPU, measured rather than assumed.
 *
 * These numbers decide how many layers of a model this node is given, so a
 * guess here becomes a placement that does not fit - a machine assigned more
 * than it can hold fails at load time, and one assigned less leaves capacity
 * idle across the whole swarm.
 *
 * An NVIDIA GPU is REQUIRED to participate. cudaweb shards across GPUs and the
 * swarm runs as a chain, so every token in the model waits on the slowest hop:
 * a CPU-only machine would not add capacity, it would set the pace for
 * everyone. CPU and RAM are still mapped, because they govern how much CPU
 * offload a GPU machine can do - RAM supplements a card, it never replaces one.
 */

const GB = 1024 ** 3;

function nvidiaSmiPath() {
  if (process.platform === 'win32') {
    const win = process.env.WINDIR || 'C:\\Windows';
    // Sysnative first: the un-redirected view of System32 for a 32-bit host.
    // nvidia-smi.exe lives only in the real System32, so a 32-bit process
    // looking at System32 finds nothing and concludes there is no GPU.
    for (const dir of ['Sysnative', 'System32']) {
      const p = path.join(win, dir, 'nvidia-smi.exe');
      if (fs.existsSync(p)) return p;
    }
  }
  return 'nvidia-smi';
}

/**
 * CPU as reported by the OS.
 *
 * os.cpus() counts LOGICAL processors - hyperthreads included. Physical cores
 * are what matter for inference throughput, because two threads sharing one
 * core's vector units do not do two cores' worth of matrix multiply. Windows
 * can be asked directly; elsewhere we halve when SMT is likely and say that we
 * estimated rather than presenting a guess as a measurement.
 */
export async function probeCpu() {
  const cpus = os.cpus() || [];
  const model = cpus.length ? cpus[0].model.trim() : 'unknown';
  const logicalCores = cpus.length || 1;
  const speedMhz = cpus.length ? cpus[0].speed : 0;

  let physicalCores = null;
  let coresMeasured = false;

  if (process.platform === 'win32') {
    try {
      const { stdout } = await execFileAsync(
        'powershell.exe',
        [
          '-NoProfile',
          '-Command',
          '(Get-CimInstance Win32_Processor | Measure-Object -Property NumberOfCores -Sum).Sum'
        ],
        { timeout: 6000, windowsHide: true }
      );
      const parsed = parseInt(String(stdout).trim(), 10);
      if (Number.isFinite(parsed) && parsed > 0) {
        physicalCores = parsed;
        coresMeasured = true;
      }
    } catch {
      // Fall through to the estimate below.
    }
  }

  if (physicalCores === null) {
    physicalCores = logicalCores > 1 ? Math.max(1, Math.floor(logicalCores / 2)) : 1;
  }

  return {
    model,
    physicalCores,
    logicalCores,
    coresMeasured,
    speedMhz,
    arch: process.arch,
    platform: process.platform
  };
}

/** RAM as the OS reports it. Free moves constantly, which is why both are sent. */
export function probeMemory() {
  const total = os.totalmem();
  const free = os.freemem();
  return {
    total,
    free,
    totalGb: +(total / GB).toFixed(1),
    freeGb: +(free / GB).toFixed(1)
  };
}

/**
 * NVIDIA GPUs, from nvidia-smi.
 *
 * Returns { gpus: [], reason } rather than throwing or returning null: "this
 * machine has no NVIDIA GPU" is a normal state that the caller has to explain
 * to a person, and the reason is the explanation.
 */
export async function probeGpus() {
  let stdout;
  try {
    ({ stdout } = await execFileAsync(
      nvidiaSmiPath(),
      [
        '--query-gpu=index,name,memory.total,memory.used,compute_cap,driver_version',
        '--format=csv,noheader,nounits'
      ],
      { timeout: 8000, windowsHide: true }
    ));
  } catch (err) {
    const missing = err.code === 'ENOENT' || /not recognized|not found/i.test(err.message || '');
    return {
      gpus: [],
      reason: missing
        ? 'No NVIDIA driver found on this machine (nvidia-smi is not present).'
        : `Could not read GPU information: ${err.message}`
    };
  }

  const gpus = [];
  for (const line of String(stdout).trim().split('\n')) {
    if (!line.trim()) continue;
    const parts = line.split(',').map(s => s.trim());
    if (parts.length < 4) continue;
    const totalMb = parseFloat(parts[2]) || 0;
    const usedMb = parseFloat(parts[3]) || 0;
    gpus.push({
      index: parseInt(parts[0], 10) || 0,
      name: parts[1],
      vramTotal: totalMb * 1024 * 1024,
      vramFree: Math.max(0, totalMb - usedMb) * 1024 * 1024,
      computeCapability: parts[4] || null,
      driverVersion: parts[5] || null
    });
  }

  if (gpus.length === 0) {
    return { gpus: [], reason: 'nvidia-smi reported no GPUs on this machine.' };
  }
  return { gpus, reason: null };
}

/**
 * GPUs in the shape the coordinator stores them in.
 *
 * The two ends disagreed on field names and nothing noticed, because the
 * receiving side defaults anything missing to zero rather than refusing it.
 * probeGpus reports `vramTotal` / `computeCapability`; the registry reads
 * `vram_total` / `compute_capability`. A node whose GPUs went over in the
 * JavaScript shape was recorded with a name and zero bytes of VRAM - so it
 * appeared in the Organization tab as having no GPU, and placement skipped it
 * outright, because a node with no VRAM is never given layers.
 *
 * Compute capability travels as the "8.9" string nvidia-smi prints; the
 * registry accepts either that or a [major, minor] pair.
 */
export function toWireGpus(gpus = []) {
  return gpus.map((g, i) => ({
    index: Number(g.index ?? i) || 0,
    name: String(g.name || 'unknown'),
    vram_total: Math.max(0, Math.round(Number(g.vramTotal ?? g.vram_total ?? 0))),
    vram_free: Math.max(0, Math.round(Number(g.vramFree ?? g.vram_free ?? 0))),
    compute_capability: g.computeCapability ?? g.compute_capability ?? '0.0'
  }));
}

/**
 * The whole picture, plus a straight answer on whether this machine can join.
 *
 * `eligible` is the single thing callers should branch on, and `reason` is
 * what to show a person when it is false. Returning null for an ineligible
 * machine - which is what the old probe did - loses the reason, and "nothing
 * appeared in cudawebDC" is not something anyone can act on.
 */
export async function probeHardware() {
  const [cpu, gpu] = await Promise.all([probeCpu(), probeGpus()]);
  const memory = probeMemory();

  const vramTotal = gpu.gpus.reduce((sum, g) => sum + g.vramTotal, 0);
  const eligible = gpu.gpus.length > 0 && vramTotal > 0;

  return {
    cpu,
    memory,
    gpus: gpu.gpus,
    gpuCount: gpu.gpus.length,
    vramTotal,
    vramFree: gpu.gpus.reduce((sum, g) => sum + g.vramFree, 0),
    eligible,
    reason: eligible
      ? null
      : gpu.reason ||
        'An NVIDIA GPU is required to share compute. cudaweb runs a model as a chain ' +
          'across GPUs, so a CPU-only machine would set the pace for every token.',
    // What CPU offload can add on top of the card. Only meaningful for an
    // eligible machine: without a GPU this is not capacity, it is a machine
    // that cannot participate.
    offloadBudget: eligible ? Math.max(0, memory.total - 4 * GB) : 0
  };
}
