/**
 * Call Stack Monitoring Utility
 * 
 * Provides utilities to monitor call stack depth, detect potential stack overflows,
 * and track recursive function calls.
 */

const { Error } = require('util');

// Configuration
const DEFAULT_CONFIG = {
  maxStackDepth: 100,           // Warning threshold for stack depth
  criticalStackDepth: 200,      // Critical threshold
  enableAutoMonitoring: true,    // Automatically monitor on require
  logInterval: 5000,            // Log stats every N ms (0 = disabled)
  trackRecursion: true,         // Track recursive function calls
};

let config = { ...DEFAULT_CONFIG };
let stackDepthHistory = [];
let recursionTracker = new Map(); // function name -> call count
let maxObservedDepth = 0;
let monitoringEnabled = false;
let logIntervalId = null;

/**
 * Get current call stack depth
 * @returns {number} Current stack depth
 */
function getCurrentStackDepth() {
  try {
    const stack = new Error().stack;
    if (!stack) return 0;
    
    // Count stack frames (lines in stack trace)
    const frames = stack.split('\n').length;
    // Subtract 2: one for this function, one for Error constructor
    return Math.max(0, frames - 2);
  } catch (e) {
    return 0;
  }
}

/**
 * Get formatted stack trace
 * @param {number} limit - Maximum number of frames to include
 * @returns {string} Formatted stack trace
 */
function getStackTrace(limit = 20) {
  try {
    const stack = new Error().stack;
    if (!stack) return 'No stack trace available';
    
    const lines = stack.split('\n');
    // Skip first 2 lines (Error constructor and this function)
    const relevantLines = lines.slice(2, limit + 2);
    return relevantLines.join('\n');
  } catch (e) {
    return 'Error getting stack trace: ' + e.message;
  }
}

/**
 * Track function call for recursion detection
 * @param {string} functionName - Name of the function
 * @param {number} stackDepth - Current stack depth
 */
function trackFunctionCall(functionName, stackDepth) {
  if (!config.trackRecursion) return;
  
  if (!recursionTracker.has(functionName)) {
    recursionTracker.set(functionName, {
      count: 0,
      maxDepth: 0,
      firstCall: Date.now(),
      lastCall: Date.now(),
    });
  }
  
  const tracker = recursionTracker.get(functionName);
  tracker.count++;
  tracker.maxDepth = Math.max(tracker.maxDepth, stackDepth);
  tracker.lastCall = Date.now();
}

/**
 * Check for potential stack overflow
 * @param {number} depth - Current stack depth
 * @returns {Object} Status object with warnings
 */
function checkStackHealth(depth) {
  const status = {
    healthy: true,
    warnings: [],
    critical: false,
  };
  
  if (depth >= config.criticalStackDepth) {
    status.healthy = false;
    status.critical = true;
    status.warnings.push(`CRITICAL: Stack depth ${depth} exceeds critical threshold (${config.criticalStackDepth})`);
  } else if (depth >= config.maxStackDepth) {
    status.healthy = false;
    status.warnings.push(`WARNING: Stack depth ${depth} exceeds warning threshold (${config.maxStackDepth})`);
  }
  
  return status;
}

/**
 * Monitor stack depth at a specific point
 * @param {string} context - Context/location identifier
 * @param {Object} options - Monitoring options
 * @returns {Object} Stack information
 */
function monitorStack(context = 'unknown', options = {}) {
  const depth = getCurrentStackDepth();
  const timestamp = Date.now();
  
  // Update max observed depth
  maxObservedDepth = Math.max(maxObservedDepth, depth);
  
  // Record in history (keep last 1000 entries)
  stackDepthHistory.push({
    depth,
    context,
    timestamp,
  });
  if (stackDepthHistory.length > 1000) {
    stackDepthHistory.shift();
  }
  
  // Check health
  const health = checkStackHealth(depth);
  
  // Log if warnings or critical
  if (health.warnings.length > 0) {
    const stackTrace = getStackTrace(10);
    const message = `[Stack Monitor] ${context}: ${health.warnings.join(', ')}\nStack trace:\n${stackTrace}`;
    
    if (health.critical) {
      console.error(message);
      if (global.appLog) {
        global.appLog(message, 'error');
      }
    } else {
      console.warn(message);
      if (global.appLog) {
        global.appLog(message, 'warn');
      }
    }
  }
  
  // Track function if function name provided
  if (options.functionName) {
    trackFunctionCall(options.functionName, depth);
  }
  
  return {
    depth,
    context,
    timestamp,
    health,
    stackTrace: options.includeStackTrace ? getStackTrace(options.stackTraceLimit || 10) : undefined,
  };
}

/**
 * Decorator/wrapper to monitor function calls
 * @param {Function} fn - Function to wrap
 * @param {string} functionName - Name of the function (optional)
 * @returns {Function} Wrapped function
 */
function monitorFunction(fn, functionName = fn.name || 'anonymous') {
  return function(...args) {
    const stackInfo = monitorStack(`function:${functionName}`, {
      functionName,
      includeStackTrace: false,
    });
    
    // Log if depth is concerning
    if (!stackInfo.health.healthy) {
      console.warn(`[Stack Monitor] High stack depth (${stackInfo.depth}) in ${functionName}`);
    }
    
    try {
      return fn.apply(this, args);
    } catch (error) {
      // If error is stack overflow, add monitoring info
      if (error.message && error.message.includes('Maximum call stack size exceeded')) {
        const currentDepth = getCurrentStackDepth();
        console.error(`[Stack Monitor] Stack overflow detected in ${functionName}`);
        console.error(`[Stack Monitor] Stack depth at overflow: ${currentDepth}`);
        console.error(`[Stack Monitor] Stack trace:\n${getStackTrace(30)}`);
        
        if (global.appLog) {
          global.appLog(
            `Stack overflow in ${functionName} at depth ${currentDepth}\n${getStackTrace(30)}`,
            'error'
          );
        }
      }
      throw error;
    }
  };
}

/**
 * Get stack monitoring statistics
 * @returns {Object} Statistics object
 */
function getStats() {
  const recentHistory = stackDepthHistory.slice(-100); // Last 100 entries
  const avgDepth = recentHistory.length > 0
    ? recentHistory.reduce((sum, entry) => sum + entry.depth, 0) / recentHistory.length
    : 0;
  
  const maxDepth = recentHistory.length > 0
    ? Math.max(...recentHistory.map(e => e.depth))
    : 0;
  
  const minDepth = recentHistory.length > 0
    ? Math.min(...recentHistory.map(e => e.depth))
    : 0;
  
  // Find most recursive functions
  const topRecursive = Array.from(recursionTracker.entries())
    .map(([name, data]) => ({
      name,
      callCount: data.count,
      maxDepth: data.maxDepth,
      duration: data.lastCall - data.firstCall,
    }))
    .sort((a, b) => b.callCount - a.callCount)
    .slice(0, 10);
  
  return {
    enabled: monitoringEnabled,
    config,
    currentDepth: getCurrentStackDepth(),
    maxObservedDepth,
    recentStats: {
      averageDepth: Math.round(avgDepth * 100) / 100,
      maxDepth,
      minDepth,
      sampleCount: recentHistory.length,
    },
    topRecursiveFunctions: topRecursive,
    totalTrackedFunctions: recursionTracker.size,
  };
}

/**
 * Start automatic monitoring
 */
function startMonitoring() {
  if (monitoringEnabled) {
    console.warn('[Stack Monitor] Monitoring already enabled');
    return;
  }
  
  monitoringEnabled = true;
  
  // Monitor uncaught exceptions for stack overflow
  process.on('uncaughtException', (error) => {
    if (error.message && error.message.includes('Maximum call stack size exceeded')) {
      const depth = getCurrentStackDepth();
      console.error('[Stack Monitor] Stack overflow detected in uncaught exception');
      console.error(`[Stack Monitor] Stack depth: ${depth}`);
      console.error(`[Stack Monitor] Error stack:\n${error.stack}`);
      
      if (global.appLog) {
        global.appLog(
          `Stack overflow (uncaught exception) at depth ${depth}\n${error.stack}`,
          'error'
        );
      }
    }
  });
  
  // Periodic logging if enabled
  if (config.logInterval > 0) {
    logIntervalId = setInterval(() => {
      const stats = getStats();
      if (stats.recentStats.sampleCount > 0) {
        console.log('[Stack Monitor] Stats:', {
          currentDepth: stats.currentDepth,
          maxObserved: stats.maxObservedDepth,
          avgRecent: stats.recentStats.averageDepth,
          maxRecent: stats.recentStats.maxDepth,
        });
      }
    }, config.logInterval);
  }
  
  console.log('[Stack Monitor] Automatic monitoring enabled');
}

/**
 * Stop automatic monitoring
 */
function stopMonitoring() {
  if (!monitoringEnabled) {
    return;
  }
  
  monitoringEnabled = false;
  
  if (logIntervalId) {
    clearInterval(logIntervalId);
    logIntervalId = null;
  }
  
  console.log('[Stack Monitor] Automatic monitoring disabled');
}

/**
 * Configure stack monitoring
 * @param {Object} newConfig - Configuration object
 */
function configure(newConfig) {
  config = { ...config, ...newConfig };
  
  // Restart monitoring if interval changed
  if (monitoringEnabled && logIntervalId && config.logInterval > 0) {
    stopMonitoring();
    startMonitoring();
  }
}

/**
 * Reset statistics
 */
function resetStats() {
  stackDepthHistory = [];
  recursionTracker.clear();
  maxObservedDepth = 0;
  console.log('[Stack Monitor] Statistics reset');
}

// Auto-start if enabled
if (config.enableAutoMonitoring) {
  // Use setImmediate to ensure module is fully loaded
  setImmediate(() => {
    startMonitoring();
  });
}

module.exports = {
  // Core functions
  getCurrentStackDepth,
  getStackTrace,
  monitorStack,
  monitorFunction,
  
  // Statistics
  getStats,
  
  // Control
  startMonitoring,
  stopMonitoring,
  configure,
  resetStats,
  
  // Utilities
  checkStackHealth,
  trackFunctionCall,
};
