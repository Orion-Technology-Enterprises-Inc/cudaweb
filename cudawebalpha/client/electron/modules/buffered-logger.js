/**
 * Buffered Logger Module
 * 
 * Optimizes logging performance by:
 * 1. Buffering log entries instead of writing immediately
 * 2. Batch writing to disk at intervals
 * 3. Async file I/O to avoid blocking the main thread
 * 4. Automatic flushing on app exit or critical errors
 * 
 * Performance Impact: Reduces I/O overhead, prevents GPU thread stalls
 */

const fs = require('fs').promises;
const fsSync = require('fs');
const path = require('path');

class BufferedLogger {
  constructor(logDir, options = {}) {
    this.logDir = logDir;
    this.buffer = [];
    this.maxBufferSize = options.maxBufferSize || 100; // Max logs before force flush
    this.flushInterval = options.flushInterval || 1000; // Flush every 1 second
    this.flushTimer = null;
    this.isFlushing = false;
    this.maxLogSize = options.maxLogSize || 10 * 1024 * 1024; // 10MB max per log file
    this.maxLogFiles = options.maxLogFiles || 5; // Keep last 5 log files
    this.consoleOutput = options.consoleOutput !== false; // Default to true
    this.logFilePath = path.join(logDir, `app-${new Date().toISOString().slice(0, 10)}.log`);
    
    // Ensure log directory exists
    if (!fsSync.existsSync(logDir)) {
      fsSync.mkdirSync(logDir, { recursive: true });
    }
    
    // Rotate logs on startup
    this.rotateLogs();
    
    // Start periodic flushing
    this.startFlushing();
    
    if (this.consoleOutput) {
      console.log(`[BufferedLogger] Initialized with buffer size ${this.maxBufferSize}, flush interval ${this.flushInterval}ms`);
    }
  }
  
  /**
   * Rotate logs: remove old log files, keep only last N files
   */
  rotateLogs() {
    try {
      const files = fsSync.readdirSync(this.logDir)
        .filter(file => file.startsWith('app-') && file.endsWith('.log'))
        .map(file => ({
          name: file,
          path: path.join(this.logDir, file),
          mtime: fsSync.statSync(path.join(this.logDir, file)).mtime
        }))
        .sort((a, b) => b.mtime - a.mtime); // Newest first
      
      // Keep only last N files, delete older ones
      if (files.length > this.maxLogFiles) {
        for (let i = this.maxLogFiles; i < files.length; i++) {
          try {
            fsSync.unlinkSync(files[i].path);
            console.log(`[BufferedLogger] Rotated old log file: ${files[i].name}`);
          } catch (err) {
            console.warn(`[BufferedLogger] Failed to delete old log: ${err.message}`);
          }
        }
      }
      
      // Check current log file size and rotate if needed
      if (fsSync.existsSync(this.logFilePath)) {
        const stats = fsSync.statSync(this.logFilePath);
        if (stats.size > this.maxLogSize) {
          // Archive current log and start new one
          const archivePath = this.logFilePath.replace('.log', `-${Date.now()}.log`);
          fsSync.renameSync(this.logFilePath, archivePath);
          console.log(`[BufferedLogger] Rotated large log file to: ${path.basename(archivePath)}`);
        }
      }
    } catch (error) {
      console.warn(`[BufferedLogger] Log rotation failed: ${error.message}`);
    }
  }
  
  /**
   * Add a log entry to the buffer
   */
  log(message, level = 'info') {
    const timestamp = new Date().toISOString();
    const logEntry = `[${timestamp}] [${level.toUpperCase()}] ${message}\n`;
    
    // Add to buffer
    this.buffer.push(logEntry);
    
    // Console output immediately (non-blocking)
    if (this.consoleOutput) {
      console.log(message);
    }
    
    // Force flush if buffer is full
    if (this.buffer.length >= this.maxBufferSize) {
      this.flush();
    }
  }
  
  /**
   * Start periodic flushing
   */
  startFlushing() {
    if (this.flushTimer) {
      return;
    }
    
    this.flushTimer = setInterval(() => {
      this.flush();
    }, this.flushInterval);
    
    console.log('[BufferedLogger] Periodic flushing started');
  }
  
  /**
   * Stop periodic flushing
   */
  stopFlushing() {
    if (this.flushTimer) {
      clearInterval(this.flushTimer);
      this.flushTimer = null;
      console.log('[BufferedLogger] Periodic flushing stopped');
    }
  }
  
  /**
   * Flush buffer to disk asynchronously
   */
  async flush() {
    // Skip if already flushing or buffer is empty
    if (this.isFlushing || this.buffer.length === 0) {
      return;
    }
    
    this.isFlushing = true;

    // Outside the try so the catch below can put these back if the write fails.
    const logsToWrite = [...this.buffer];
    this.buffer = [];

    try {
      
      // Write to file asynchronously
      const logContent = logsToWrite.join('');
      await fs.appendFile(this.logFilePath, logContent);
      
      
    } catch (error) {
      console.error('[BufferedLogger] Failed to flush logs:', error);
      // Restore logs to buffer on error
      this.buffer.unshift(...logsToWrite);
    } finally {
      this.isFlushing = false;
    }
  }
  
  /**
   * Force flush synchronously (for app shutdown)
   */
  flushSync() {
    if (this.buffer.length === 0) {
      return;
    }
    
    try {
      const logContent = this.buffer.join('');
      fsSync.appendFileSync(this.logFilePath, logContent);
      this.buffer = [];
      console.log('[BufferedLogger] Synchronous flush completed');
    } catch (error) {
      console.error('[BufferedLogger] Synchronous flush failed:', error);
    }
  }
  
  /**
   * Get buffer statistics
   */
  getStats() {
    return {
      bufferSize: this.buffer.length,
      maxBufferSize: this.maxBufferSize,
      flushInterval: this.flushInterval,
      isFlushing: this.isFlushing,
      logFilePath: this.logFilePath
    };
  }
  
  /**
   * Destroy logger and cleanup
   */
  async destroy() {
    console.log('[BufferedLogger] Destroying logger...');
    this.stopFlushing();
    await this.flush(); // Final async flush
    this.flushSync(); // Ensure everything is written
    console.log('[BufferedLogger] Logger destroyed');
  }
}

/**
 * IPC Log Buffer
 * Batches IPC log messages from renderer processes
 */
class IpcLogBuffer {
  constructor(maxSize = 50, flushInterval = 500) {
    this.buffer = [];
    this.maxSize = maxSize;
    this.flushInterval = flushInterval;
    this.flushTimer = null;
    this.isFlushing = false;
    this.flushCallback = null;
    
    console.log(`[IpcLogBuffer] Initialized with buffer size ${maxSize}, flush interval ${flushInterval}ms`);
  }
  
  /**
   * Set flush callback
   */
  setFlushCallback(callback) {
    this.flushCallback = callback;
  }
  
  /**
   * Add log to buffer
   */
  add(level, message) {
    this.buffer.push({ level, message, timestamp: Date.now() });
    
    // Start flushing if not already running
    if (!this.flushTimer) {
      this.startFlushing();
    }
    
    // Force flush if buffer is full
    if (this.buffer.length >= this.maxSize) {
      this.flush();
    }
  }
  
  /**
   * Start periodic flushing
   */
  startFlushing() {
    if (this.flushTimer) {
      return;
    }
    
    this.flushTimer = setInterval(() => {
      this.flush();
    }, this.flushInterval);
  }
  
  /**
   * Flush buffer
   */
  flush() {
    if (this.isFlushing || this.buffer.length === 0 || !this.flushCallback) {
      return;
    }
    
    this.isFlushing = true;
    
    try {
      // Copy and clear buffer
      const logsToProcess = [...this.buffer];
      this.buffer = [];
      
      // Process batched logs
      this.flushCallback(logsToProcess);
      
      console.debug(`[IpcLogBuffer] Flushed ${logsToProcess.length} IPC log entries`);
    } catch (error) {
      console.error('[IpcLogBuffer] Flush failed:', error);
    } finally {
      this.isFlushing = false;
    }
    
    // Stop timer if buffer is now empty
    if (this.buffer.length === 0 && this.flushTimer) {
      clearInterval(this.flushTimer);
      this.flushTimer = null;
    }
  }
  
  /**
   * Get buffer statistics
   */
  getStats() {
    return {
      bufferSize: this.buffer.length,
      maxSize: this.maxSize,
      flushInterval: this.flushInterval,
      isFlushing: this.isFlushing
    };
  }
  
  /**
   * Destroy buffer
   */
  destroy() {
    if (this.flushTimer) {
      clearInterval(this.flushTimer);
      this.flushTimer = null;
    }
    this.flush(); // Final flush
    console.log('[IpcLogBuffer] IPC log buffer destroyed');
  }
}

module.exports = {
  BufferedLogger,
  IpcLogBuffer
};









