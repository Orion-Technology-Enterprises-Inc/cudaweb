/**
 * Centralized platform configuration
 * Provides environment variable support with platform-specific defaults
 */

const os = require('os');
const { getDatabasePaths, getModelsDirectory, getCacheDirectory } = require('./platform-paths');

/**
 * Get Ollama endpoint from environment or default
 */
const OLLAMA_ENDPOINT = process.env.OLLAMA_ENDPOINT || 'http://127.0.0.1:11434';

/**
 * Check if Ollama is available
 * @param {number} timeout - Timeout in milliseconds
 * @returns {Promise<boolean>}
 */
async function checkOllamaAvailable(timeout = 2000) {
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeout);
    
    const response = await fetch(`${OLLAMA_ENDPOINT}/api/tags`, {
      method: 'GET',
      signal: controller.signal
    });
    
    clearTimeout(timeoutId);
    return response.ok;
  } catch (e) {
    return false;
  }
}

/**
 * Get platform configuration object
 * @returns {Object} Platform configuration
 */
function getPlatformConfig() {
  return {
    database: {
      paths: getDatabasePaths(),
      url: process.env.DATABASE_URL || null
    },
    models: {
      directory: getModelsDirectory(),
      trained: process.env.TRAINED_MODELS_DIR || null
    },
    cache: {
      directory: getCacheDirectory()
    },
    python: {
      executable: process.env.PYTHON_EXECUTABLE || null,
      venv: process.env.PYTHON_VENV || null
    },
    ollama: {
      endpoint: OLLAMA_ENDPOINT,
      available: null // Will be set by checkOllamaAvailable()
    },
    platform: {
      name: process.platform,
      arch: process.arch,
      isWindows: process.platform === 'win32',
      isMacOS: process.platform === 'darwin',
      isLinux: process.platform === 'linux'
    }
  };
}

module.exports = {
  OLLAMA_ENDPOINT,
  checkOllamaAvailable,
  getPlatformConfig
};





