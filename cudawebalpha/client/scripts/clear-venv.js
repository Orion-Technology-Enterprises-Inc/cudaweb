#!/usr/bin/env node
/**
 * Clear Python virtual environment and bootstrap flag
 * This will force bootstrap to run again on next app launch
 */

const fs = require('fs');
const path = require('path');
const os = require('os');

// Get runtime directory (same logic as bootstrap-core.js)
function getRuntimeDir() {
  const appName = "cudaweb";
  const platform = process.platform;

  if (platform === "darwin") {
    return path.join(
      os.homedir(),
      "Library",
      "Application Support",
      appName,
      "runtime",
    );
  } else if (platform === "win32") {
    const appData =
      process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming");
    return path.join(appData, appName, "runtime");
  } else {
    const xdgConfigHome =
      process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config");
    return path.join(xdgConfigHome, appName, "runtime");
  }
}

function getVenvDir() {
  return path.join(getRuntimeDir(), "venv");
}

function getBootstrapFlagPath() {
  return path.join(getRuntimeDir(), ".bootstrap-complete");
}

function getBootstrapLockPath() {
  return path.join(getRuntimeDir(), ".bootstrap-core.lock");
}

function getRuntimeManagerLockPath() {
  return path.join(getRuntimeDir(), ".bootstrap.lock");
}

async function main() {
  try {
    console.log('[Clear Venv] Starting cleanup...');
    
    // Clear venv directory
    const venvDir = getVenvDir();
    let venvCleared = false;
    
    if (fs.existsSync(venvDir)) {
      try {
        console.log(`[Clear Venv] Removing virtual environment at ${venvDir}...`);
        fs.rmSync(venvDir, { recursive: true, force: true });
        console.log('[Clear Venv] Virtual environment removed successfully');
        venvCleared = true;
      } catch (error) {
        console.error(`[Clear Venv] Failed to remove virtual environment: ${error.message}`);
        throw error;
      }
    } else {
      console.log('[Clear Venv] Virtual environment does not exist, nothing to clear');
    }
    
    // Clear bootstrap flag file
    const flagPath = getBootstrapFlagPath();
    if (fs.existsSync(flagPath)) {
      try {
        fs.unlinkSync(flagPath);
        console.log(`[Clear Venv] Removed bootstrap flag: ${flagPath}`);
      } catch (error) {
        console.warn(`[Clear Venv] Failed to remove bootstrap flag: ${error.message}`);
      }
    } else {
      console.log('[Clear Venv] Bootstrap flag not found (already cleared)');
    }
    
    // Clear bootstrap-core lock file (from our new fix)
    const coreLockPath = getBootstrapLockPath();
    if (fs.existsSync(coreLockPath)) {
      try {
        fs.unlinkSync(coreLockPath);
        console.log(`[Clear Venv] Removed bootstrap-core lock: ${coreLockPath}`);
      } catch (error) {
        console.warn(`[Clear Venv] Failed to remove bootstrap-core lock: ${error.message}`);
      }
    }
    
    // Clear runtime-manager lock file
    const runtimeLockPath = getRuntimeManagerLockPath();
    if (fs.existsSync(runtimeLockPath)) {
      try {
        fs.unlinkSync(runtimeLockPath);
        console.log(`[Clear Venv] Removed runtime-manager lock: ${runtimeLockPath}`);
      } catch (error) {
        console.warn(`[Clear Venv] Failed to remove runtime-manager lock: ${error.message}`);
      }
    }
    
    if (venvCleared) {
      console.log('[Clear Venv] ✓ Virtual environment cleared successfully');
      console.log('[Clear Venv] Bootstrap will run on next app launch');
    } else {
      console.log('[Clear Venv] Virtual environment was not present');
    }
    
    process.exit(0);
  } catch (error) {
    console.error('[Clear Venv] ERROR:', error.message);
    if (error.stack) {
      console.error(error.stack);
    }
    process.exit(1);
  }
}

main();
