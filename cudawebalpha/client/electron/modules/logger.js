const fs = require('fs');
const path = require('path');
const util = require('util');
const { BufferedLogger, IpcLogBuffer } = require('./buffered-logger');

// Capture original console methods to avoid infinite loops
const originalConsole = {
  log: console.log,
  info: console.info,
  warn: console.warn,
  error: console.error,
  debug: console.debug
};

// Global buffered logger instance
let bufferedLogger = null;

/**
 * 设置应用日志系统 (with buffering for performance)
 * @param {Object} app Electron app 对象
 * @returns {string} 日志文件路径
 */
function setupLogging(app) {
  const logDir = path.join(app.getPath('userData'), 'logs');
  if (!fs.existsSync(logDir)) {
    fs.mkdirSync(logDir, { recursive: true });
  }

  const logFilePath = path.join(logDir, `app-${new Date().toISOString().slice(0, 10)}.log`);

  // Create buffered logger (batches writes every 1s or 100 entries)
  bufferedLogger = new BufferedLogger(logDir, {
    maxBufferSize: 100,
    flushInterval: 1000,
    consoleOutput: false // Disable internal console logging to prevent loops
  });

  // Create custom log function
  global.appLog = (message, level = 'info') => {
    bufferedLogger.log(message, level);
    // Manually output to console since we disabled it in BufferedLogger
    if (originalConsole[level] || originalConsole.log) {
      (originalConsole[level] || originalConsole.log)(message);
    }
  };

  // Oversee all console methods to capture app-wide logs
  const redirectConsole = (method, level) => {
    console[method] = (...args) => {
      // 1. Write to terminal (using original)
      if (originalConsole[method]) {
        originalConsole[method](...args);
      }
      // 2. Write to log file
      // util.format handles multiple arguments like console.log does
      const message = util.format(...args);
      bufferedLogger.log(message, level);
    };
  };

  redirectConsole('log', 'info');
  redirectConsole('info', 'info');
  redirectConsole('warn', 'warn');
  redirectConsole('error', 'error');
  redirectConsole('debug', 'debug');

  // 捕获全局未处理异常并记录
  process.on('uncaughtException', error => {
    global.appLog(`未捕获的异常: ${error.stack || error}`, 'error');
    // Force flush on critical errors
    bufferedLogger.flushSync();
  });
  
  // Flush on app exit
  app.on('before-quit', () => {
    console.log('[Logger] Flushing logs before app quit...');
    if (bufferedLogger) {
      bufferedLogger.flushSync();
    }
  });

  console.log('[Logger] Buffered logging initialized');
  return logFilePath;
}

/**
 * 设置 IPC 日志处理程序
 * Redirects renderer logs to the main process console (which acts as the central logger)
 * @param {Object} ipcMain IPC 主进程对象
 * @param {Object} app Electron app 对象
 * @param {boolean} isDev 是否为开发环境
 */
function setupIpcLogging(ipcMain, app, isDev) {
  ipcMain.on('log', (event, { level, message }) => {
    // Ensure level is valid method on console
    const validLevel = ['log', 'info', 'warn', 'error', 'debug'].includes(level) ? level : 'info';
    
    // Add prefix to distinguish renderer logs
    const rendererMsg = `[Renderer] ${message}`;
    
    // This goes to:
    // 1. Original console (Terminal)
    // 2. BufferedLogger (Log File)
    console[validLevel](rendererMsg);
  });
  
  console.log('[Logger] IPC logging configured to divert to main logger');
}

/**
 * 清理日志文件
 * @param {Object} app Electron app 对象
 * @returns {Promise<void>}
 */
async function clearLogs(app) {
  const logsDir = path.join(app.getPath('userData'), 'logs');
  if (fs.existsSync(logsDir)) {
    // 读取目录下所有文件
    const files = await fs.promises.readdir(logsDir);
    // 删除所有文件
    for (const file of files) {
      const filePath = path.join(logsDir, file);
      await fs.promises.unlink(filePath);
      global.appLog(`已删除日志文件: ${filePath}`);
    }
  }
}

/**
 * Get logger statistics (for debugging/monitoring)
 */
function getLoggerStats() {
  return {
    bufferedLogger: bufferedLogger ? bufferedLogger.getStats() : null
  };
}

/**
 * Force flush all loggers
 */
async function flushAllLogs() {
  console.log('[Logger] Force flushing all logs...');
  if (bufferedLogger) {
    await bufferedLogger.flush();
  }
  if (bufferedLogger) {
    await bufferedLogger.flush();
  }
}

module.exports = {
  setupLogging,
  setupIpcLogging,
  clearLogs,
  getLoggerStats,
  flushAllLogs,
  getBufferedLogger: () => bufferedLogger,
};
