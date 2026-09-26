#!/usr/bin/env node
/**
 * Standardized Logger Module
 * Provides consistent logging across all scripts
 */

const fs = require('fs');
const path = require('path');

class Logger {
  constructor(options = {}) {
    this.logFile = options.logFile || null;
    this.quiet = options.quiet || false;
    this.verbose = options.verbose || false;
    this.colors = options.colors !== false; // Default to true
    this.jsonLogging = options.jsonLogging || false; // JSON structured logging
    this.telemetryFile = options.telemetryFile || null; // Separate telemetry file
    
    // ANSI color codes
    this.colorsEnabled = this.colors && process.stdout.isTTY;
    this.RED = this.colorsEnabled ? '\u001b[0;31m' : '';
    this.GREEN = this.colorsEnabled ? '\u001b[0;32m' : '';
    this.YELLOW = this.colorsEnabled ? '\u001b[1;33m' : '';
    this.NC = this.colorsEnabled ? '\u001b[0m' : ''; // No Color
    
    // Operation tracking for telemetry
    this.operationStartTimes = new Map();
  }

  _formatMessage(level, message, metadata = {}) {
    const timestamp = new Date().toISOString();
    const prefix = level === 'error' ? 'ERROR' : level === 'warn' ? 'WARN' : 'INFO';
    const color = level === 'error' ? this.RED : level === 'warn' ? this.YELLOW : this.GREEN;
    
    if (this.jsonLogging) {
      // Structured JSON logging
      const logEntry = {
        timestamp,
        level: level.toUpperCase(),
        message,
        ...metadata,
      };
      
      // Add memory usage if available
      try {
        const memUsage = process.memoryUsage();
        logEntry.memory = {
          heapUsed: Math.round(memUsage.heapUsed / 1024 / 1024), // MB
          heapTotal: Math.round(memUsage.heapTotal / 1024 / 1024), // MB
          rss: Math.round(memUsage.rss / 1024 / 1024), // MB
        };
      } catch (err) {
        // Ignore memory check errors
      }
      
      return {
        console: `${color}[${prefix}]${this.NC} ${message}`,
        log: JSON.stringify(logEntry),
      };
    } else {
      // Traditional text logging
      const timestampShort = timestamp.replace('T', ' ').substring(0, 19);
      return {
        console: `${color}[${prefix}]${this.NC} ${message}`,
        log: `[${timestampShort}] [${prefix}] ${message}`
      };
    }
  }
  
  _writeTelemetry(entry) {
    if (this.telemetryFile) {
      try {
        fs.appendFileSync(this.telemetryFile, JSON.stringify(entry) + '\n', 'utf8');
      } catch (error) {
        // Silently fail if can't write to telemetry file
      }
    }
  }

  _write(message, metadata = {}) {
    if (!this.quiet) {
      console.log(message.console);
    }
    
    if (this.logFile) {
      try {
        fs.appendFileSync(this.logFile, message.log + '\n', 'utf8');
      } catch (error) {
        // Silently fail if can't write to log file
      }
    }
    
    // Write to telemetry file if JSON logging is enabled
    if (this.jsonLogging && this.telemetryFile && metadata.telemetry) {
      try {
        const telemetryEntry = JSON.parse(message.log);
        this._writeTelemetry(telemetryEntry);
      } catch (err) {
        // Ignore parse errors
      }
    }
  }

  info(message, metadata = {}) {
    this._write(this._formatMessage('info', message, metadata), metadata);
  }

  warn(message, metadata = {}) {
    this._write(this._formatMessage('warn', message, metadata), metadata);
  }

  error(message, metadata = {}) {
    // Include error stack in metadata if available
    if (metadata.error && metadata.error.stack) {
      metadata.stack = metadata.error.stack;
    }
    this._write(this._formatMessage('error', message, metadata), metadata);
  }
  
  /**
   * Log structured telemetry entry
   * @param {string} operation - Operation name
   * @param {Object} data - Telemetry data
   * @param {string} status - Status: 'start', 'end', 'error'
   */
  telemetry(operation, data = {}, status = 'info') {
    const timestamp = new Date().toISOString();
    const entry = {
      timestamp,
      operation,
      status,
      ...data,
    };
    
    // Calculate duration if operation was tracked
    if (status === 'end' && this.operationStartTimes.has(operation)) {
      const startTime = this.operationStartTimes.get(operation);
      entry.duration = Date.now() - startTime;
      this.operationStartTimes.delete(operation);
    } else if (status === 'start') {
      this.operationStartTimes.set(operation, Date.now());
    }
    
    // Add memory usage
    try {
      const memUsage = process.memoryUsage();
      entry.memory = {
        heapUsed: Math.round(memUsage.heapUsed / 1024 / 1024), // MB
        heapTotal: Math.round(memUsage.heapTotal / 1024 / 1024), // MB
        rss: Math.round(memUsage.rss / 1024 / 1024), // MB
      };
    } catch (err) {
      // Ignore memory check errors
    }
    
    // Write to telemetry file
    this._writeTelemetry(entry);
    
    // Also log to console/log file if verbose
    if (this.verbose) {
      const message = `[TELEMETRY] ${operation} ${status}${entry.duration ? ` (${entry.duration}ms)` : ''}`;
      this.info(message, { telemetry: true });
    }
  }

  verbose(message) {
    if (this.verbose) {
      this._write(this._formatMessage('info', `[VERBOSE] ${message}`));
    }
  }

  log(message) {
    // Raw log without formatting
    if (!this.quiet) {
      console.log(message);
    }
    if (this.logFile) {
      try {
        fs.appendFileSync(this.logFile, message + '\n', 'utf8');
      } catch (error) {
        // Silently fail
      }
    }
  }

  progress(packageName, percentage, message) {
    // Structured progress logging for package installation
    // Format: [PROGRESS] <package> <percentage>% - <message>
    let progressMessage = '';
    
    if (packageName) {
      progressMessage = `Installing ${packageName}...`;
      if (percentage !== null && percentage !== undefined) {
        progressMessage += ` ${percentage}%`;
      }
    } else if (message) {
      progressMessage = message;
    } else {
      progressMessage = 'Installing packages...';
    }
    
    // Log with INFO level but special format
    const timestamp = new Date().toISOString();
    
    if (this.jsonLogging) {
      const logEntry = {
        timestamp,
        level: 'PROGRESS',
        message: progressMessage,
        package: packageName || null,
        percentage: percentage !== null && percentage !== undefined ? percentage : null,
      };
      
      const consoleMsg = `${this.GREEN}[PROGRESS]${this.NC} ${progressMessage}`;
      const logMsg = JSON.stringify(logEntry);
      
      if (!this.quiet) {
        console.log(consoleMsg);
      }
      
      if (this.logFile) {
        try {
          fs.appendFileSync(this.logFile, logMsg + '\n', 'utf8');
        } catch (error) {
          // Silently fail
        }
      }
      
      // Write to telemetry
      if (this.telemetryFile) {
        this._writeTelemetry(logEntry);
      }
    } else {
      const timestampShort = timestamp.replace('T', ' ').substring(0, 19);
      const consoleMsg = `${this.GREEN}[PROGRESS]${this.NC} ${progressMessage}`;
      const logMsg = `[${timestampShort}] [PROGRESS] ${progressMessage}`;
      
      if (!this.quiet) {
        console.log(consoleMsg);
      }
      
      if (this.logFile) {
        try {
          fs.appendFileSync(this.logFile, logMsg + '\n', 'utf8');
        } catch (error) {
          // Silently fail
        }
      }
    }
  }
}

// Create default logger instance
let defaultLogger = null;

function getLogger(options) {
  if (!defaultLogger || options) {
    defaultLogger = new Logger(options);
  }
  return defaultLogger;
}

module.exports = {
  Logger,
  getLogger
};
