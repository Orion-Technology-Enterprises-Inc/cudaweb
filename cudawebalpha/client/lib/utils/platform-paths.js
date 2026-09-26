/**
 * Platform-aware path utilities
 * Provides cross-platform path resolution for Windows, macOS, and Linux
 * 
 * IMPORTANT: Uses CUDAWEB_USER_DATA env var as single source of truth when available.
 * This ensures consistency with Electron's app.getPath('userData').
 */

const os = require('os');
const path = require('path');

// Known app name variants (in priority order for scanning)
const APP_NAME_VARIANTS = ['cudaweb', 'cudaweb', 'cudaweb-client', 'Electron'];

/**
 * Get user data directory for a specific app name
 * @param {string} appName - Application name
 * @returns {string} User data directory path
 */
function getUserDataDirForApp(appName) {
  const homeDir = os.homedir();
  
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(homeDir, 'AppData', 'Roaming');
    return path.join(appData, appName);
  } else if (process.platform === 'darwin') {
    return path.join(homeDir, 'Library', 'Application Support', appName);
  } else {
    const xdgData = process.env.XDG_DATA_HOME || path.join(homeDir, '.local', 'share');
    return path.join(xdgData, appName);
  }
}

/**
 * Get the primary user data directory.
 * Uses CUDAWEB_USER_DATA env var if set (Electron), otherwise defaults to 'cudaweb'.
 * @returns {string} User data directory path
 */
function getUserDataDirectory() {
  // Priority 1: CUDAWEB_USER_DATA env var (single source of truth from Electron)
  if (process.env.CUDAWEB_USER_DATA) {
    return process.env.CUDAWEB_USER_DATA;
  }
  
  // Priority 2: Default to 'cudaweb'
  return getUserDataDirForApp('cudaweb');
}

/**
 * Get platform-specific database paths
 * @returns {string[]} Array of possible database paths
 */
function getDatabasePaths() {
  const basePaths = [
    process.env.DATABASE_URL?.startsWith('file:') 
      ? process.env.DATABASE_URL.substring(5) 
      : null,
    path.join(process.cwd(), 'prisma', 'db.sqlite'),
    path.join(process.cwd(), 'local-db', 'db.sqlite'),
  ];
  
  // Priority 1: CUDAWEB_USER_DATA env var (single source of truth from Electron)
  if (process.env.CUDAWEB_USER_DATA) {
    basePaths.push(
      path.join(process.env.CUDAWEB_USER_DATA, 'local-db', 'db.sqlite'),
      path.join(process.env.CUDAWEB_USER_DATA, 'prisma', 'db.sqlite')
    );
  }
  
  // Priority 2: All known app name variants for backward compatibility
  for (const appName of APP_NAME_VARIANTS) {
    const userDataDir = getUserDataDirForApp(appName);
    basePaths.push(
      path.join(userDataDir, 'local-db', 'db.sqlite'),
      path.join(userDataDir, 'prisma', 'db.sqlite')
    );
  }
  
  return basePaths.filter(Boolean);
}

/**
 * Get platform-specific models directory
 * @returns {string} Models directory path
 */
function getModelsDirectory() {
  if (process.env.MODELS_DIR) {
    return process.env.MODELS_DIR;
  }
  
  return path.join(getUserDataDirectory(), 'models');
}

/**
 * Get Python services directory (python/services).
 * In packaged Electron (.dmg), uses process.resourcesPath; in dev uses process.cwd().
 * Note: Does not check fs - callers (e.g. API routes) should verify existence.
 * @returns {string} Absolute path to python/services
 */
function getPythonServicesPath() {
  if (process.resourcesPath) {
    return path.join(process.resourcesPath, 'python', 'services');
  }
  return path.join(process.cwd(), 'python', 'services');
}

/**
 * Get platform-specific cache directory
 * @returns {string} Cache directory path
 */
function getCacheDirectory() {
  const homeDir = os.homedir();
  
  if (process.env.CACHE_DIR) {
    return process.env.CACHE_DIR;
  }
  
  // Cache goes to platform-specific cache location, not user data
  if (process.platform === 'win32') {
    return path.join(homeDir, 'AppData', 'Local', 'cudaweb', 'cache');
  } else if (process.platform === 'darwin') {
    return path.join(homeDir, 'Library', 'Caches', 'cudaweb');
  } else {
    const xdgCache = process.env.XDG_CACHE_HOME || path.join(homeDir, '.cache');
    return path.join(xdgCache, 'cudaweb');
  }
}

module.exports = {
  APP_NAME_VARIANTS,
  getUserDataDirForApp,
  getDatabasePaths,
  getModelsDirectory,
  getCacheDirectory,
  getUserDataDirectory,
  getPythonServicesPath
};

