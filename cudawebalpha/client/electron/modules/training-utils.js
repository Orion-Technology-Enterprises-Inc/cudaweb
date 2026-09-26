/**
 * Training utility functions for Python environment detection and error handling
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const {
  findPythonExecutable: findPythonExecutableUnified,
  validatePythonVersion,
  checkPythonDependencies: checkPythonDependenciesUnified
} = require('../../lib/utils/python-detection');

/**
 * Check if required Python dependencies are installed
 * @param {string} pythonCmd - Python command to use
 * @param {Object} options - Optional context for logging
 * @returns {Object} {available: boolean, missing: string[], error: string}
 */
function checkPythonDependencies(pythonCmd, options = {}) {
  return checkPythonDependenciesUnified(pythonCmd, options);
}

/**
 * Find Python executable with fallback detection
 * Uses unified cross-platform detection utility
 * @param {string} venvPythonPath - Preferred venv Python path (Unix-style)
 * @param {string} venvPythonPathWin - Preferred venv Python path (Windows-style)
 * @param {Object} options - Optional context for better error messages
 * @returns {Object} {cmd: string, source: string, version: string, error: string, bundledVenvAttempted: boolean}
 */
function findPythonExecutable(venvPythonPath, venvPythonPathWin, options = {}) {
  return findPythonExecutableUnified(venvPythonPath, venvPythonPathWin, options);
}

/**
 * Format error message with platform-specific suggestions
 * @param {string} error - Error message
 * @param {string} context - Context where error occurred
 * @param {Object} details - Additional error details
 * @returns {string} Formatted error message
 */
function formatTrainingError(error, context = '', details = {}) {
  let message = error;
  
  // Add context if provided
  if (context) {
    message = `${context}: ${message}`;
  }
  
  // Add platform-specific suggestions
  const platform = process.platform;
  if (error.includes('Python not found') || error.includes('ENOENT')) {
    if (platform === 'win32') {
      message += '\n\nTo fix this:\n' +
        '1. Install Python 3.8+ from https://www.python.org/downloads/\n' +
        '2. Make sure to check "Add Python to PATH" during installation\n' +
        '3. Restart the application after installation';
    } else if (platform === 'darwin') {
      message += '\n\nTo fix this:\n' +
        '1. Install Python 3.8+ using Homebrew: brew install python@3.11\n' +
        '2. Or download from https://www.python.org/downloads/\n' +
        '3. Verify installation: python3 --version';
    } else {
      message += '\n\nTo fix this:\n' +
        '1. Install Python 3.8+: sudo apt-get install python3.8 (Ubuntu/Debian)\n' +
        '2. Or: sudo yum install python3 (RHEL/CentOS)\n' +
        '3. Verify installation: python3 --version';
    }
  } else if (error.includes('Missing required Python dependencies')) {
    message += '\n\nTo fix this:\n' +
      '1. Open a terminal/command prompt\n' +
      '2. Navigate to the application directory\n' +
      '3. Run: pip install torch transformers peft datasets pyarrow\n' +
      'Or install from requirements.txt: pip install -r requirements.txt';
  } else if (error.includes('Permission denied') || error.includes('EACCES')) {
    if (platform === 'win32') {
      message += '\n\nTo fix this:\n' +
        '1. Run the application as Administrator\n' +
        '2. Or check file permissions for the Python executable';
    } else {
      message += '\n\nTo fix this:\n' +
        '1. Check file permissions: chmod +x <python-path>\n' +
        '2. Or run with appropriate permissions';
    }
  }
  
  // Add details if provided
  if (details.pythonCmd) {
    message += `\n\nPython command attempted: ${details.pythonCmd}`;
  }
  if (details.taskId) {
    message += `\n\nTask ID: ${details.taskId}`;
  }
  
  return message;
}

/**
 * Send standardized error to renderer
 * @param {Object} mainWindow - Main Electron window
 * @param {string} taskId - Task ID
 * @param {string} error - Error message
 * @param {string} context - Error context
 * @param {Object} details - Additional details
 */
function sendTrainingError(mainWindow, taskId, error, context = '', details = {}) {
  const formattedError = formatTrainingError(error, context, { ...details, taskId });
  
  console.error(`[Training ${taskId}] ❌ ${context ? context + ': ' : ''}${error}`);
  
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('training-error', {
      taskId,
      error: formattedError,
      context,
      details
    });
  }
}

/**
 * Validate training configuration
 * @param {Object} config - Training configuration
 * @returns {Object} {valid: boolean, error: string}
 */
function validateTrainingConfig(config) {
  if (!config || typeof config !== 'object') {
    return { valid: false, error: 'Invalid training configuration: config must be an object' };
  }
  
  if (!config.modelInfo && !config.modelId) {
    return { valid: false, error: 'Invalid training configuration: modelInfo or modelId is required' };
  }
  
  return { valid: true, error: null };
}

/**
 * Create temporary config file for large configs
 * @param {string} taskId - Task ID
 * @param {string} configJson - JSON string of config
 * @returns {Object} {filePath: string, error: string}
 */
function createTempConfigFile(taskId, configJson) {
  try {
    const tempDir = os.tmpdir();
    const configFile = path.join(tempDir, `training-config-${taskId}-${Date.now()}.json`);
    fs.writeFileSync(configFile, configJson, 'utf8');
    return { filePath: configFile, error: null };
  } catch (error) {
    return { filePath: null, error: error.message };
  }
}

module.exports = {
  validatePythonVersion,
  checkPythonDependencies,
  findPythonExecutable,
  formatTrainingError,
  sendTrainingError,
  validateTrainingConfig,
  createTempConfigFile
};

// Re-export unified utilities for convenience
module.exports.findPythonExecutableUnified = findPythonExecutableUnified;
module.exports.checkPythonDependenciesUnified = checkPythonDependenciesUnified;






