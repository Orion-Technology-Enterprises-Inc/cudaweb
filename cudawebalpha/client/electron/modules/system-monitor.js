const os = require('os');
const { execSync } = require('child_process');

/**
 * System resource monitoring module
 * Provides CPU, memory, and GPU usage information
 */

let lastCpuUsage = null;
let lastCpuTime = null;

/**
 * Get CPU usage percentage
 * @returns {Promise<number>} CPU usage percentage (0-100)
 */
async function getCpuUsage() {
  return new Promise((resolve) => {
    const cpus = os.cpus();
    const totalIdle = cpus.reduce((acc, cpu) => acc + cpu.times.idle, 0);
    const totalTick = cpus.reduce((acc, cpu) => {
      return acc + Object.values(cpu.times).reduce((sum, time) => sum + time, 0);
    }, 0);
    
    const idle = totalIdle / cpus.length;
    const total = totalTick / cpus.length;
    const usage = 100 - ~~(100 * idle / total);
    
    resolve(Math.min(100, Math.max(0, usage)));
  });
}

/**
 * Get memory usage
 * @returns {Object} {used: number, total: number, percentage: number}
 */
function getMemoryUsage() {
  const total = os.totalmem();
  const free = os.freemem();
  const used = total - free;
  const percentage = (used / total) * 100;
  
  return {
    used: used,
    total: total,
    free: free,
    percentage: Math.round(percentage * 100) / 100
  };
}

/**
 * Get NVIDIA GPU usage.
 *
 * cudaweb is CUDA-only: a node without an NVIDIA GPU can still run the UI and
 * drive a remote cudawebDC cluster, but it cannot host blocks or train. So
 * this reports every visible CUDA device, not just the first, and returns
 * null rather than inventing a non-NVIDIA device.
 *
 * The Apple/MPS branch is gone. So is the wmic/DirectX fallback - it reported
 * an adapter name with no VRAM and no utilisation, which read as "GPU present"
 * to the UI and then failed at training time.
 *
 * @returns {Promise<Object|null>} aggregate + per-device stats, or null
 */
async function getGpuUsage() {
  const QUERY =
    'index,name,utilization.gpu,memory.used,memory.total,temperature.gpu,driver_version,compute_cap';

  let output;
  try {
    output = execSync(
      `nvidia-smi --query-gpu=${QUERY} --format=csv,noheader,nounits`,
      { encoding: 'utf8', timeout: 4000, stdio: ['ignore', 'pipe', 'ignore'] }
    );
  } catch (err) {
    // nvidia-smi missing or no driver. Not an error worth logging every tick.
    return null;
  }

  const devices = [];
  for (const line of output.trim().split('\n')) {
    if (!line.trim()) continue;
    const parts = line.split(',').map((s) => s.trim());
    if (parts.length < 5) continue;

    const num = (v) => {
      const n = parseFloat(v);
      return Number.isFinite(n) ? n : 0;
    };

    // --nounits gives MiB
    const memoryUsed = num(parts[3]) * 1024 * 1024;
    const memoryTotal = num(parts[4]) * 1024 * 1024;

    devices.push({
      index: parseInt(parts[0], 10) || 0,
      name: parts[1],
      utilization: num(parts[2]),
      memoryUsed,
      memoryTotal,
      memoryPercentage: memoryTotal > 0 ? (memoryUsed / memoryTotal) * 100 : 0,
      temperature: parts[5] !== undefined ? num(parts[5]) : null,
      driverVersion: parts[6] !== undefined ? parts[6] : null,
      computeCapability: parts[7] !== undefined ? parts[7] : null
    });
  }

  if (devices.length === 0) return null;

  const memoryUsed = devices.reduce((a, d) => a + d.memoryUsed, 0);
  const memoryTotal = devices.reduce((a, d) => a + d.memoryTotal, 0);

  return {
    // Aggregate across every device on this node. Existing single-GPU
    // callers keep working; the cudawebDC tab reads `devices`.
    utilization: devices.reduce((a, d) => a + d.utilization, 0) / devices.length,
    memoryUsed,
    memoryTotal,
    memoryPercentage: memoryTotal > 0 ? (memoryUsed / memoryTotal) * 100 : 0,
    type: 'CUDA (NVIDIA)',
    name: devices.length === 1 ? devices[0].name : `${devices.length}x NVIDIA`,
    driverVersion: devices[0].driverVersion,
    available: true,
    deviceCount: devices.length,
    devices
  };
}

/**
 * Get system resource summary
 * @returns {Promise<Object>} System resource information
 */
async function getSystemResources() {
  const [cpuUsage, memoryUsage, gpuUsage] = await Promise.all([
    getCpuUsage(),
    Promise.resolve(getMemoryUsage()),
    getGpuUsage()
  ]);
  
  return {
    cpu: {
      usage: cpuUsage,
      cores: os.cpus().length
    },
    memory: {
      used: memoryUsage.used,
      total: memoryUsage.total,
      free: memoryUsage.free,
      percentage: memoryUsage.percentage,
      usedGB: (memoryUsage.used / (1024 ** 3)).toFixed(2),
      totalGB: (memoryUsage.total / (1024 ** 3)).toFixed(2),
      freeGB: (memoryUsage.free / (1024 ** 3)).toFixed(2)
    },
    gpu: gpuUsage
  };
}

module.exports = {
  getCpuUsage,
  getMemoryUsage,
  getGpuUsage,
  getSystemResources
};

