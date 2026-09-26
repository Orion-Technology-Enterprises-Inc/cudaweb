#!/usr/bin/env node
/**
 * Error Classifier - Standardized error classification for bootstrap operations
 * Provides actionable error messages and error recovery guidance
 */

class BootstrapError extends Error {
  constructor(message, code, context = {}) {
    super(message);
    this.name = 'BootstrapError';
    this.code = code;
    this.context = context;
    this.recoverable = this.isRecoverable(code);
    this.timestamp = Date.now();
  }
  
  /**
   * Determine if error is recoverable (can be retried)
   * @param {string} code - Error code
   * @returns {boolean} True if error is recoverable
   */
  isRecoverable(code) {
    const recoverableCodes = [
      'NETWORK_ERROR',
      'TIMEOUT',
      'PACKAGE_INSTALL_FAILED',
      'DNS_ERROR',
      'CONNECTION_REFUSED'
    ];
    // PARTIAL_INSTALLATION, VENV_CORRUPTED, PIP_NOT_FOUND are NOT recoverable (need venv recreation)
    const permanentCodes = [
      'PARTIAL_INSTALLATION',
      'VENV_CORRUPTED',
      'PIP_NOT_FOUND',
      'VENV_CREATION_FAILED',
      'PYTHON_NOT_FOUND',
      'DISK_SPACE',
      'PERMISSION_DENIED'
    ];
    if (permanentCodes.includes(code)) {
      return false; // Permanent errors are not recoverable
    }
    return recoverableCodes.includes(code);
  }
  
  /**
   * Get user-friendly error message
   * @returns {string} User-friendly error message
   */
  getUserMessage() {
    const messages = {
      'NETWORK_ERROR': 'Network connection failed. Please check your internet connection and try again.',
      'DNS_ERROR': 'DNS resolution failed. Please check your network settings and try again.',
      'CONNECTION_REFUSED': 'Connection refused. This may indicate a firewall or proxy issue.',
      'TIMEOUT': `Operation timed out after ${this.context.timeout || 'unknown'} seconds. This may indicate a slow network connection.`,
      'DISK_SPACE': `Insufficient disk space. Required: ${this.context.required || 'unknown'}GB, Available: ${this.context.available ? this.context.available.toFixed(2) : 'unknown'}GB. Please free up space and try again.`,
      'VENV_CORRUPTED': 'Virtual environment is corrupted. It will be recreated automatically.',
      'PYTHON_NOT_FOUND': 'Python not found. Please install Python 3.8+ from python.org',
      'PACKAGE_INSTALL_FAILED': `Failed to install package: ${this.context.package || 'unknown'}. This may be a temporary network issue.`,
      'PERMISSION_DENIED': 'Permission denied. Please check file permissions or run with appropriate privileges.',
      'VENV_CREATION_FAILED': 'Failed to create virtual environment. This may indicate insufficient disk space or permission issues.',
      'PIP_NOT_FOUND': 'pip not found in virtual environment. The virtual environment may be corrupted.',
      'BOOTSTRAP_LOCKED': this.context.message || 'Bootstrap is already in progress. Please wait for it to complete.',
      'BOOTSTRAP_TIMEOUT': 'Bootstrap timed out. This may indicate network issues or package download problems.',
      'PACKAGE_VERIFICATION_FAILED': `Package verification failed: ${this.context.package || 'unknown'}. The package may not be installed correctly.`,
      'PARTIAL_INSTALLATION': this.context.partialInstallations && this.context.partialInstallations.length > 0
        ? `Partial package installation detected: ${this.context.partialInstallations.map(p => p.package).join(', ')}. Package files exist but imports fail. The virtual environment will be recreated.`
        : `Partial package installation detected: ${this.context.package || 'unknown'}. Package files exist but import fails. The virtual environment will be recreated.`
    };
    
    return messages[this.code] || this.message;
  }
  
  /**
   * Get technical details for logging/debugging
   * @returns {Object} Technical error details
   */
  getTechnicalDetails() {
    return {
      code: this.code,
      message: this.message,
      context: this.context,
      recoverable: this.recoverable,
      timestamp: this.timestamp,
      stack: this.stack
    };
  }
}

/**
 * Classify an error and create appropriate BootstrapError
 * @param {Error} error - Original error
 * @param {Object} context - Additional context
 * @returns {BootstrapError} Classified error
 */
function classifyError(error, context = {}) {
  const errorMessage = error.message || String(error);
  const errorString = errorMessage.toLowerCase();
  
  // Exit code 126 = interpreter not found (broken shebang) = permanent error (check first)
  if (error.code === 126 || 
      error.isPermanent === true ||
      errorString.includes('exit code 126') ||
      errorString.includes('exit code: 126') ||
      errorString.includes('venv.tmp') ||
      (errorString.includes('interpreter') && errorString.includes('not found')) ||
      errorString.includes('command not executable')) {
    return new BootstrapError(
      errorMessage, 
      'VENV_CORRUPTED', 
      { ...context, originalError: error, exitCode: error.code || 126 }
    );
  }
  
  // Network errors - check DNS first (more specific)
  if (errorString.includes('dns') || 
      errorString.includes('getaddrinfo') || 
      errorString.includes('nodename') ||
      errorString.includes('name or service not known') ||
      errorString.includes('temporary failure in name resolution') ||
      (errorString.includes('enotfound') && !errorString.includes('file'))) {
    return new BootstrapError(errorMessage, 'DNS_ERROR', { ...context, originalError: error });
  }
  
  // Connection refused (specific network error)
  if (errorString.includes('refused') || errorString.includes('econnrefused')) {
    return new BootstrapError(errorMessage, 'CONNECTION_REFUSED', { ...context, originalError: error });
  }
  
  // Connection timeout (distinct from DNS timeout)
  if (errorString.includes('etimedout') || 
      (errorString.includes('timeout') && errorString.includes('connection'))) {
    return new BootstrapError(errorMessage, 'TIMEOUT', { ...context, timeout: context.timeout, originalError: error, networkTimeout: true });
  }
  
  // Generic network errors (check last to avoid false positives)
  if (errorString.includes('network') || 
      errorString.includes('connection') ||
      errorString.includes('enotfound')) {
    return new BootstrapError(errorMessage, 'NETWORK_ERROR', { ...context, originalError: error });
  }
  
  // Timeout errors
  if (errorString.includes('timeout') || errorString.includes('timed out')) {
    return new BootstrapError(errorMessage, 'TIMEOUT', { ...context, timeout: context.timeout, originalError: error });
  }
  
  // Disk space errors
  if (errorString.includes('disk') || 
      errorString.includes('space') ||
      errorString.includes('enospc') ||
      errorString.includes('no space')) {
    return new BootstrapError(errorMessage, 'DISK_SPACE', { ...context, originalError: error });
  }
  
  // Permission errors
  if (errorString.includes('permission') || 
      errorString.includes('eacces') ||
      errorString.includes('eperm') ||
      errorString.includes('denied')) {
    return new BootstrapError(errorMessage, 'PERMISSION_DENIED', { ...context, originalError: error });
  }
  
  // Python/Python-related errors
  if (errorString.includes('python') && errorString.includes('not found')) {
    return new BootstrapError(errorMessage, 'PYTHON_NOT_FOUND', { ...context, originalError: error });
  }
  
  // Venv errors
  if (errorString.includes('venv') || errorString.includes('virtual environment')) {
    if (errorString.includes('corrupt') || errorString.includes('broken') || errorString.includes('invalid')) {
      return new BootstrapError(errorMessage, 'VENV_CORRUPTED', { ...context, originalError: error });
    }
    if (errorString.includes('create') || errorString.includes('failed')) {
      return new BootstrapError(errorMessage, 'VENV_CREATION_FAILED', { ...context, originalError: error });
    }
  }
  
  // pip errors
  if (errorString.includes('pip') && errorString.includes('not found')) {
    return new BootstrapError(errorMessage, 'PIP_NOT_FOUND', { ...context, originalError: error });
  }
  
  // Package installation errors (check before generic package errors)
  // Partial installation: package installed but import fails
  if (errorString.includes('partial') && errorString.includes('installation')) {
    return new BootstrapError(errorMessage, 'PARTIAL_INSTALLATION', { ...context, originalError: error });
  }
  
  // Package installation errors
  if (errorString.includes('package') || 
      errorString.includes('install') ||
      errorString.includes('module not found')) {
    return new BootstrapError(errorMessage, 'PACKAGE_INSTALL_FAILED', { ...context, originalError: error });
  }
  
  // Package verification errors
  if (errorString.includes('verification') || errorString.includes('verify')) {
    return new BootstrapError(errorMessage, 'PACKAGE_VERIFICATION_FAILED', { ...context, originalError: error });
  }
  
  // Bootstrap lock errors
  if (errorString.includes('bootstrap') && errorString.includes('progress')) {
    return new BootstrapError(errorMessage, 'BOOTSTRAP_LOCKED', { ...context, originalError: error });
  }
  
  // Bootstrap timeout
  if (errorString.includes('bootstrap') && errorString.includes('timeout')) {
    return new BootstrapError(errorMessage, 'BOOTSTRAP_TIMEOUT', { ...context, originalError: error });
  }
  
  // Generic error (unknown type)
  return new BootstrapError(errorMessage, 'UNKNOWN_ERROR', { ...context, originalError: error });
}

/**
 * Check if error is permanent (should not be retried)
 * @param {Error|BootstrapError} error - Error to check
 * @returns {boolean} True if error is permanent
 */
function isPermanentError(error) {
  if (error instanceof BootstrapError) {
    return !error.recoverable;
  }
  
  // Exit code 126 = interpreter not found (broken shebang) = permanent error
  if (error.code === 126 || error.isPermanent === true) {
    return true;
  }
  
  const errorString = (error.message || String(error)).toLowerCase();
  const permanentPatterns = [
    /disk space/i,
    /permission denied/i,
    /no suitable python/i,
    /venv.*corrupted/i,
    /python.*not found/i,
    /insufficient/i,
    /exit code 126/i,
    /exit code: 126/i,
    /venv\.tmp/i,
    /interpreter.*not found/i,
    /broken shebang/i,
    /command not executable/i
  ];
  
  return permanentPatterns.some(pattern => pattern.test(errorString));
}

module.exports = {
  BootstrapError,
  classifyError,
  isPermanentError
};
