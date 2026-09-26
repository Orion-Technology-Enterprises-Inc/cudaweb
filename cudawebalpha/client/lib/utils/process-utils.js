/**
 * Unified process spawning and management utilities for cross-platform compatibility
 * Handles Windows, macOS, and Linux process lifecycle correctly
 */

const { spawn, execSync } = require('child_process');
const os = require('os');
const path = require('path');
const fs = require('fs');

/**
 * Set resource limits for a process (Unix only)
 * @param {Object} limits - Resource limits {memoryMB: number, cpuPercent: number}
 * @returns {string[]} Command and args to wrap process with limits
 */
function getResourceLimitWrapper(limits = {}) {
  const platform = os.platform();
  if (platform === 'win32') {
    // Windows doesn't support easy per-process limits without job objects
    // Return empty - limits not applied on Windows
    return null;
  }

  const { memoryMB = 8192, cpuPercent = null } = limits;
  
  // Use prlimit if available (Linux), otherwise use ulimit wrapper script
  try {
    execSync('which prlimit', { stdio: 'ignore', timeout: 1000 });
    // prlimit available - use it
    const args = ['--pid=$$'];
    if (memoryMB) {
      // Convert MB to bytes (rlimit is in bytes)
      const memoryBytes = memoryMB * 1024 * 1024;
      args.push(`--as=${memoryBytes}`); // Virtual memory limit
    }
    if (cpuPercent !== null) {
      // CPU limit requires cgroups or nice priority (complex)
      // Skip for now - memory limit is more critical
    }
    return ['prlimit', ...args, '--'];
  } catch (e) {
    // prlimit not available - use ulimit wrapper script
    // On macOS, ulimit -v (virtual memory) often cannot be modified and prints "Invalid argument"
    const tmpDir = os.tmpdir();
    const wrapperScript = path.join(tmpDir, `resource-limit-wrapper-${Date.now()}.sh`);
    
    let scriptContent = '#!/bin/bash\n';
    if (memoryMB && platform !== 'darwin') {
      // ulimit -v is virtual memory in KB (Linux; skip on macOS where it fails)
      const memoryKB = memoryMB * 1024;
      scriptContent += `ulimit -v ${memoryKB}\n`;
    }
    // CPU limits via ulimit are complex (time-based), skip for now
    scriptContent += 'exec "$@"\n';
    
    try {
      fs.writeFileSync(wrapperScript, scriptContent, { mode: 0o755 });
      return [wrapperScript];
    } catch (err) {
      console.warn(`[Process Utils] Failed to create resource limit wrapper: ${err.message}`);
      return null;
    }
  }
}

/**
 * Spawn a process with cross-platform compatibility and optional resource limits
 * @param {string} command - Command to execute
 * @param {string[]} args - Command arguments
 * @param {Object} options - Spawn options {resourceLimits: {memoryMB: number, cpuPercent: number}}
 * @returns {Object} ChildProcess instance
 */
function spawnProcess(command, args = [], options = {}) {
  const platform = os.platform();
  const { resourceLimits, ...spawnOpts } = options;

  // Normalize command path for Windows
  let normalizedCommand = command;
  if (platform === 'win32' && !path.isAbsolute(command) && !command.includes('\\') && !command.includes('/')) {
    // On Windows, if command doesn't have extension, try .exe
    // But let spawn handle PATH resolution first
    normalizedCommand = command;
  }

  // Apply resource limits (Unix only)
  let finalCommand = normalizedCommand;
  let finalArgs = args;
  
  if (resourceLimits && platform !== 'win32') {
    const wrapper = getResourceLimitWrapper(resourceLimits);
    if (wrapper) {
      // Wrap command with resource limits
      finalCommand = wrapper[0];
      finalArgs = [...wrapper.slice(1), normalizedCommand, ...args];
    }
  }

  // Default options with cross-platform settings
  const spawnOptions = {
    cwd: spawnOpts.cwd || process.cwd(),
    env: {
      ...process.env,
      ...spawnOpts.env
    },
    detached: false, // Keep attached for proper cleanup
    stdio: spawnOpts.stdio || ['ignore', 'pipe', 'pipe'],
    shell: false, // Don't use shell by default for better control
    ...spawnOpts
  };

  // On Windows, we may need shell for PATH resolution
  if (platform === 'win32' && !path.isAbsolute(normalizedCommand)) {
    spawnOptions.shell = true;
  }

  return spawn(finalCommand, finalArgs, spawnOptions);
}

/**
 * On Unix, kill process and all its descendants (process tree)
 * so that wrapper scripts (e.g. bash) don't leave Python child running.
 * @param {number} pid - Process ID
 * @param {string} signal - Signal name (e.g. 'SIGTERM', 'SIGKILL')
 */
function killProcessTreeUnix(pid, signal) {
  try {
    // Kill all children of this process first (pgrep -P pid returns child PIDs; exits 1 if none)
    const out = execSync(`pgrep -P ${pid}`, { encoding: 'utf8', timeout: 1000 }).trim();
    const childPids = out ? out.split(/\s+/).filter(Boolean) : [];
    for (const cpid of childPids) {
      const n = parseInt(cpid, 10);
      if (!Number.isNaN(n)) killProcessTreeUnix(n, signal);
    }
  } catch (e) {
    // pgrep exits 1 when no children - ignore
  }
  try {
    process.kill(pid, signal);
  } catch (e) {
    // Process may already be dead
  }
}

/**
 * Kill a process gracefully, then forcefully if needed
 * On Unix, kills the process tree so wrapper processes don't leave children running.
 * @param {Object} process - ChildProcess instance
 * @param {Object} options - Options {gracefulTimeout: number, forceTimeout: number}
 * @returns {Promise<void>}
 */
function killProcess(process, options = {}) {
  return new Promise((resolve) => {
    const platform = os.platform();
    const gracefulTimeout = options.gracefulTimeout || 5000;
    const forceTimeout = options.forceTimeout || 10000;

    if (!process || process.killed) {
      resolve();
      return;
    }

    // Check if process is still running
    try {
      // Send signal 0 to check if process exists (doesn't kill it)
      process.kill(0);
    } catch (e) {
      // Process doesn't exist
      resolve();
      return;
    }

    let forceKillTimeout;
    let gracefulKillTimeout;

    const cleanup = () => {
      if (gracefulKillTimeout) clearTimeout(gracefulKillTimeout);
      if (forceKillTimeout) clearTimeout(forceKillTimeout);
    };

    // Set up force kill timeout
    forceKillTimeout = setTimeout(() => {
      cleanup();
      try {
        if (platform === 'win32') {
          // Windows: Use taskkill to force kill process tree
          const { execSync } = require('child_process');
          try {
            execSync(`taskkill /PID ${process.pid} /F /T`, {
              timeout: 2000,
              stdio: 'ignore'
            });
          } catch (e) {
            // Process may have already exited
          }
        } else {
          // Unix-like: Kill process tree with SIGKILL so no child survives
          try {
            killProcessTreeUnix(process.pid, 'SIGKILL');
          } catch (e) {
            try { process.kill('SIGKILL'); } catch (e2) { /* ignore */ }
          }
        }
      } catch (e) {
        // Ignore errors during force kill
      }
      resolve();
    }, forceTimeout);

    // Send graceful termination signal
    try {
      if (platform === 'win32') {
        // Windows: Use taskkill without /F for graceful termination
        const { execSync } = require('child_process');
        try {
          execSync(`taskkill /PID ${process.pid} /T`, {
            timeout: 2000,
            stdio: 'ignore'
          });
        } catch (e) {
          // If taskkill fails, try process.kill()
          process.kill();
        }
      } else {
        // Unix-like: Kill process tree with SIGTERM (then force kill will use SIGKILL if needed)
        try {
          killProcessTreeUnix(process.pid, 'SIGTERM');
        } catch (e) {
          try { process.kill('SIGTERM'); } catch (e2) { /* ignore */ }
        }
      }

      // Set up graceful timeout
      gracefulKillTimeout = setTimeout(() => {
        // If process hasn't exited after graceful timeout, it will be force killed
        // by the forceKillTimeout
      }, gracefulTimeout);
    } catch (e) {
      // If kill fails, force kill immediately
      cleanup();
      if (platform === 'win32') {
        const { execSync } = require('child_process');
        try {
          execSync(`taskkill /PID ${process.pid} /F /T`, {
            timeout: 2000,
            stdio: 'ignore'
          });
        } catch (e2) {
          // Ignore
        }
      } else {
        try {
          process.kill('SIGKILL');
        } catch (e2) {
          // Ignore
        }
      }
      resolve();
    }

    // If process exits before timeout, cleanup
    process.once('exit', () => {
      cleanup();
      resolve();
    });
  });
}

/**
 * Kill a process by PID only (e.g. when ChildProcess handle is missing).
 * Kills process tree on Unix. Use when cancel finds no process in map but we have stored PID.
 * @param {number} pid - Process ID
 * @param {Object} options - Options {forceTimeout: number}
 * @returns {Promise<void>}
 */
function killProcessByPid(pid, options = {}) {
  const platform = os.platform();
  const forceTimeout = options.forceTimeout || 10000;
  try {
    process.kill(pid, 0);
  } catch (e) {
    return Promise.resolve(); // Process doesn't exist
  }
  return new Promise((resolve) => {
    const t = setTimeout(() => {
      try {
        if (platform === 'win32') {
          execSync(`taskkill /PID ${pid} /F /T`, { timeout: 2000, stdio: 'ignore' });
        } else {
          killProcessTreeUnix(pid, 'SIGKILL');
        }
      } catch (e) { /* ignore */ }
      resolve();
    }, forceTimeout);
    try {
      if (platform === 'win32') {
        execSync(`taskkill /PID ${pid} /T`, { timeout: 2000, stdio: 'ignore' });
      } else {
        killProcessTreeUnix(pid, 'SIGTERM');
      }
    } catch (e) {
      clearTimeout(t);
      resolve();
    }
  });
}

/**
 * Check if a process is still running
 * @param {Object} process - ChildProcess instance
 * @returns {boolean}
 */
function isProcessRunning(process) {
  if (!process || process.killed) {
    return false;
  }

  try {
    // Send signal 0 to check if process exists (doesn't kill it)
    process.kill(0);
    return true;
  } catch (e) {
    return false;
  }
}

module.exports = {
  spawnProcess,
  killProcess,
  killProcessByPid,
  isProcessRunning
};





