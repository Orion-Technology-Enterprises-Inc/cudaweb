// lib/utils/logger.js
const isElectron = typeof process !== 'undefined' && process.versions && process.versions.electron;

function log(level, ...args) {
  try {
    const message = args.map(arg => (typeof arg === 'object' ? JSON.stringify(arg) : arg)).join(' ');
    if (isElectron) {
      // 在 Electron 环境下，将日志写入文件
      // Use dynamic require to avoid webpack bundling electron during Next.js build
      let ipcRenderer;
      try {
        // Only require electron at runtime, not during build
        if (typeof require !== 'undefined') {
          ipcRenderer = require('electron')?.ipcRenderer;
        }
      } catch (e) {
        // Electron not available (e.g., during Next.js build)
        console[level](...args);
        return;
      }
      if (ipcRenderer) {
        ipcRenderer.send('log', { level, message });
      } else {
        console[level](...args);
      }
    } else {
      // 在非 Electron 环境下，只输出到控制台
      console[level](...args);
    }
  } catch (error) {
    // Fallback to console if electron logging fails
    console[level](...args);
  }
}

export default {
  info: (...args) => log('info', ...args),
  error: (...args) => log('error', ...args),
  warn: (...args) => log('warn', ...args),
  debug: (...args) => log('debug', ...args)
};
