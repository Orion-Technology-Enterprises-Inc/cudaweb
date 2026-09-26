/**
 * Centralized user data path utilities for the cudaweb application.
 * 
 * IMPORTANT: This module provides consistent path resolution across the application.
 * The single source of truth for user data paths is Electron's app.getPath('userData'),
 * which is exposed via the CUDAWEB_USER_DATA environment variable.
 * 
 * All components should use these functions to ensure consistent path resolution
 * across development and production environments.
 */

const os = require('os');
const path = require('path');
const fs = require('fs');

// Known app name variants (in priority order for scanning)
// - 'cudaweb': Production Electron app (capitalized)
// - 'cudaweb': Default/legacy lowercase
// - 'cudaweb-client': Development variant
// - 'Electron': Development Electron wrapper
const APP_NAME_VARIANTS = ['cudaweb', 'cudaweb', 'cudaweb-client', 'Electron'];

// Environment variable set by Electron with the authoritative user data path
const USER_DATA_ENV_VAR = 'CUDAWEB_USER_DATA';

/**
 * Get user data directory from environment variable (set by Electron).
 * This is the single source of truth when running under Electron.
 * 
 * @returns {string|null} Path from CUDAWEB_USER_DATA env var, or null if not set
 */
function getUserDataFromEnv() {
  const envPath = process.env[USER_DATA_ENV_VAR];
  if (envPath && envPath.trim()) {
    return envPath;
  }
  return null;
}

/**
 * Get platform-appropriate user data directory for a specific app name.
 * This is a low-level function - prefer getPrimaryUserDataDir() for writing
 * and getCandidateUserDataDirs() for reading.
 * 
 * @param {string} appName - Application name for directory structure
 * @returns {string} Path to user data directory
 */
function getUserDataDirForApp(appName) {
  const homeDir = os.homedir();
  
  if (process.platform === 'win32') {
    // Windows: Use AppData\Roaming
    const appData = process.env.APPDATA || path.join(homeDir, 'AppData', 'Roaming');
    return path.join(appData, appName);
  } else if (process.platform === 'darwin') {
    // macOS: Use ~/Library/Application Support
    return path.join(homeDir, 'Library', 'Application Support', appName);
  } else {
    // Linux: Use ~/.local/share (XDG_DATA_HOME)
    const xdgDataHome = process.env.XDG_DATA_HOME || path.join(homeDir, '.local', 'share');
    return path.join(xdgDataHome, appName);
  }
}

/**
 * Get THE primary user data directory for writing.
 * Uses CUDAWEB_USER_DATA env var if set (Electron), otherwise defaults to 'cudaweb'.
 * 
 * This should be used for all WRITE operations to ensure consistency.
 * 
 * @returns {string} Path to primary user data directory
 */
function getPrimaryUserDataDir() {
  const envPath = getUserDataFromEnv();
  if (envPath) {
    return envPath;
  }
  return getUserDataDirForApp('cudaweb');
}

/**
 * Get all candidate user data directories for reading/scanning.
 * Checks env var first, then all known app name variants.
 * Deduplicates and returns only existing directories.
 * 
 * This should be used for all READ/SCAN operations to ensure we find
 * data regardless of where it was created.
 * 
 * @returns {string[]} List of existing user data directories to scan
 */
function getCandidateUserDataDirs() {
  const candidates = [];
  const seen = new Set();
  
  const addIfExists = (dirPath) => {
    try {
      const resolved = path.resolve(dirPath);
      if (seen.has(resolved)) {
        return;
      }
      seen.add(resolved);
      if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
        candidates.push(resolved);
      }
    } catch (e) {
      // Ignore errors checking path
    }
  };
  
  // Priority 1: Environment variable (Electron's authoritative path)
  const envPath = getUserDataFromEnv();
  if (envPath) {
    addIfExists(envPath);
  }
  
  // Priority 2: All known app name variants
  for (const appName of APP_NAME_VARIANTS) {
    addIfExists(getUserDataDirForApp(appName));
  }
  
  return candidates;
}

/**
 * Get all candidate directories where trained models might exist.
 * 
 * @returns {string[]} List of existing trained models directories to scan
 */
function getCandidateTrainedModelsDirs() {
  const candidates = [];
  const seen = new Set();
  
  for (const userDataDir of getCandidateUserDataDirs()) {
    const modelsDir = path.join(userDataDir, 'models', 'trained');
    try {
      const resolved = path.resolve(modelsDir);
      if (!seen.has(resolved) && fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
        seen.add(resolved);
        candidates.push(resolved);
      }
    } catch (e) {
      // Ignore errors
    }
  }
  
  return candidates;
}

/**
 * Get all candidate directories where downloaded HuggingFace models might exist.
 * 
 * @returns {string[]} List of existing downloaded models directories to scan
 */
function getCandidateDownloadedModelsDirs() {
  const candidates = [];
  const seen = new Set();
  
  for (const userDataDir of getCandidateUserDataDirs()) {
    const modelsDir = path.join(userDataDir, 'models', 'downloaded');
    try {
      const resolved = path.resolve(modelsDir);
      if (!seen.has(resolved) && fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
        seen.add(resolved);
        candidates.push(resolved);
      }
    } catch (e) {
      // Ignore errors
    }
  }
  
  return candidates;
}

/**
 * Get THE primary directory for storing trained models.
 * 
 * @returns {string} Path to trained models directory (may not exist yet)
 */
function getPrimaryTrainedModelsDir() {
  return path.join(getPrimaryUserDataDir(), 'models', 'trained');
}

/**
 * Get THE primary directory for storing downloaded HuggingFace models.
 * 
 * @returns {string} Path to downloaded models directory (may not exist yet)
 */
function getPrimaryDownloadedModelsDir() {
  return path.join(getPrimaryUserDataDir(), 'models', 'downloaded');
}

/**
 * Get platform-appropriate models directory for a task.
 * Uses CUDAWEB_USER_DATA env var if set, otherwise falls back to default.
 * 
 * @param {string} taskId - Task ID
 * @returns {string} Path to models directory for the task
 */
function getModelsDir(taskId) {
  return path.join(getPrimaryTrainedModelsDir(), taskId);
}

/**
 * Find an existing trained model directory for a task across all candidate locations.
 * 
 * @param {string} taskId - Task ID to find
 * @returns {string|null} Path to existing task directory, or null if not found
 */
function findTaskModelsDir(taskId) {
  for (const trainedModelsDir of getCandidateTrainedModelsDirs()) {
    const taskDir = path.join(trainedModelsDir, taskId);
    try {
      if (fs.existsSync(taskDir) && fs.statSync(taskDir).isDirectory()) {
        return taskDir;
      }
    } catch (e) {
      // Ignore errors
    }
  }
  return null;
}

/**
 * Get all candidate database paths to try.
 * Matches resolution order for finding the database regardless of which process created it.
 * 
 * @param {string|null} prioritizedPath - Optional path to try first
 * @returns {string[]} List of existing database paths to try
 */
function getCandidateDbPaths(prioritizedPath = null) {
  const candidates = [];
  const seen = new Set();
  
  const add = (p) => {
    if (!p || seen.has(p)) {
      return;
    }
    seen.add(p);
    try {
      if (fs.existsSync(p)) {
        candidates.push(p);
      }
    } catch (e) {
      // Ignore errors
    }
  };
  
  // Prioritized path
  add(prioritizedPath);
  add(process.env.DB_PATH);
  
  // Project root paths
  const projectRoot = process.cwd();
  add(path.join(projectRoot, 'prisma', 'db.sqlite'));
  add(path.join(projectRoot, 'local-db', 'db.sqlite'));
  
  // CUDAWEB_USER_DATA first (single source of truth from Electron)
  const envUserData = getUserDataFromEnv();
  if (envUserData) {
    add(path.join(envUserData, 'local-db', 'db.sqlite'));
    add(path.join(envUserData, 'prisma', 'db.sqlite'));
  }
  
  // All known app name variants for backward compatibility
  for (const appName of APP_NAME_VARIANTS) {
    const userDataDir = getUserDataDirForApp(appName);
    add(path.join(userDataDir, 'local-db', 'db.sqlite'));
    add(path.join(userDataDir, 'prisma', 'db.sqlite'));
  }
  
  return candidates;
}

/**
 * Get the first existing database path.
 * 
 * @returns {string|null} Path to database file, or null if not found
 */
function getDbPath() {
  const candidates = getCandidateDbPaths(process.env.DB_PATH);
  return candidates.length > 0 ? candidates[0] : null;
}

module.exports = {
  // Constants
  APP_NAME_VARIANTS,
  USER_DATA_ENV_VAR,
  
  // Core functions
  getUserDataFromEnv,
  getUserDataDirForApp,
  getPrimaryUserDataDir,
  getCandidateUserDataDirs,
  
  // Models directories
  getCandidateTrainedModelsDirs,
  getCandidateDownloadedModelsDirs,
  getPrimaryTrainedModelsDir,
  getPrimaryDownloadedModelsDir,
  getModelsDir,
  findTaskModelsDir,
  
  // Database paths
  getCandidateDbPaths,
  getDbPath,
};
