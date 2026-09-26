/**
 * Platform-aware command execution utilities
 * Handles Windows, macOS, and Linux process spawning correctly
 */

const { spawn } = require('child_process');
const os = require('os');

/**
 * Execute a command with platform-aware handling
 * @param {string} command - Command to execute
 * @param {string[]} args - Command arguments
 * @param {Object} options - Spawn options
 * @returns {Promise<{stdout: string, stderr: string, code: number}>}
 */
function execPlatform(command, args = [], options = {}) {
  return new Promise((resolve, reject) => {
    const platform = os.platform();
    
    const proc = spawn(command, args, {
      ...options,
      stdio: options.stdio || ['ignore', 'pipe', 'pipe'],
      shell: platform === 'win32' && !options.shell ? true : options.shell || false
    });
    
    let stdout = '';
    let stderr = '';
    
    proc.stdout.on('data', (data) => {
      stdout += data.toString();
    });
    
    proc.stderr.on('data', (data) => {
      stderr += data.toString();
    });
    
    proc.on('close', (code) => {
      resolve({ stdout, stderr, code });
    });
    
    proc.on('error', reject);
  });
}

/**
 * Check if a command is available in PATH
 * @param {string} command - Command to check
 * @param {Object} options - Options {timeout: number}
 * @returns {Promise<boolean>}
 */
async function checkCommandAvailable(command, options = {}) {
  const platform = os.platform();
  const timeout = options.timeout || 1000;
  
  try {
    const proc = spawn(command, ['--version'], {
      stdio: 'ignore',
      shell: platform === 'win32',
      timeout
    });
    
    await new Promise((resolve, reject) => {
      proc.on('close', (code) => {
        resolve(code === 0);
      });
      proc.on('error', () => resolve(false));
    });
    
    return true;
  } catch (e) {
    return false;
  }
}

module.exports = {
  execPlatform,
  checkCommandAvailable
};





