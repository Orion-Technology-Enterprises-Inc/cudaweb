/**
 * Download Manager for Hugging Face Models
 * 
 * Features:
 * - Cancel/pause/resume functionality via process signal handling
 * - Structured JSON progress output (no tqdm parsing)
 * - HF token support for gated models
 * - Persistent download state to disk
 * - Pre-download disk space validation
 * - User-friendly error messages with action suggestions
 * - Download queue with configurable concurrency
 */

const { app } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawnProcess, killProcess, isProcessRunning } = require('../../lib/utils/process-utils');

// Error categories with user-friendly messages and actions
const ERROR_MESSAGES = {
  GATED_MODEL: {
    message: 'This model requires accepting the license agreement on Hugging Face.',
    action: 'Visit the model page on Hugging Face, accept the license, then add your HF token in Settings.',
    code: 'GATED_MODEL'
  },
  AUTH_REQUIRED: {
    message: 'Authentication required to download this model.',
    action: 'Add your Hugging Face token in Settings > Hugging Face.',
    code: 'AUTH_REQUIRED'
  },
  INVALID_TOKEN: {
    message: 'Your Hugging Face token is invalid or expired.',
    action: 'Generate a new token at huggingface.co/settings/tokens and update it in Settings.',
    code: 'INVALID_TOKEN'
  },
  MODEL_NOT_FOUND: {
    message: 'Model not found on Hugging Face.',
    action: 'Check the model ID is correct and the model exists on huggingface.co.',
    code: 'MODEL_NOT_FOUND'
  },
  NETWORK_ERROR: {
    message: 'Network error occurred during download.',
    action: 'Check your internet connection and try again.',
    code: 'NETWORK_ERROR'
  },
  DISK_SPACE: {
    message: 'Not enough disk space to download this model.',
    action: 'Free up disk space or change the download location.',
    code: 'DISK_SPACE'
  },
  CANCELLED: {
    message: 'Download was cancelled.',
    action: 'You can restart the download anytime.',
    code: 'CANCELLED'
  },
  PYTHON_ERROR: {
    message: 'Python environment error.',
    action: 'Ensure Python is installed and the runtime is set up correctly.',
    code: 'PYTHON_ERROR'
  },
  UNKNOWN: {
    message: 'An unexpected error occurred.',
    action: 'Try again or check the logs for more details.',
    code: 'UNKNOWN'
  }
};

// Download status enum
const DownloadStatus = {
  QUEUED: 'queued',
  DOWNLOADING: 'downloading',
  PAUSED: 'paused',
  COMPLETED: 'completed',
  FAILED: 'failed',
  CANCELLED: 'cancelled'
};

class DownloadManager {
  constructor(options = {}) {
    this.maxConcurrent = options.maxConcurrent || 1;
    this.mainWindow = options.mainWindow || null;
    
    // Defer path resolution until app is ready
    this._stateFilePath = options.stateFilePath || null;
    this._modelsDir = options.modelsDir || null;
    
    // In-memory state
    this.downloads = new Map(); // id -> DownloadItem
    this.processes = new Map(); // id -> { process, aborted }
    this.hfToken = null;
    this._initialized = false;
    this._autoSaveInterval = null;
  }

  /**
   * Lazy initialization - called on first use
   */
  _ensureInitialized() {
    if (this._initialized) return;
    
    try {
      // Now app should be ready
      if (!this._stateFilePath) {
        this._stateFilePath = path.join(app.getPath('userData'), 'download-state.json');
      }
      if (!this._modelsDir) {
        this._modelsDir = path.join(app.getPath('userData'), 'models', 'downloaded');
      }
      
      // Load persisted state
      this._loadState();
      
      // Auto-save state periodically
      this._autoSaveInterval = setInterval(() => this._saveState(), 30000);
      
      this._initialized = true;
      console.log('[DownloadManager] Initialized successfully');
    } catch (error) {
      console.error('[DownloadManager] Initialization failed:', error);
      throw error;
    }
  }

  get stateFilePath() {
    this._ensureInitialized();
    return this._stateFilePath;
  }

  get modelsDir() {
    this._ensureInitialized();
    return this._modelsDir;
  }

  /**
   * Set the main window for sending IPC events
   */
  setMainWindow(mainWindow) {
    this.mainWindow = mainWindow;
  }

  /**
   * Set HF token for authenticated downloads
   */
  setToken(token) {
    this.hfToken = token;
    this._saveState();
    return true;
  }

  /**
   * Get current HF token
   */
  getToken() {
    return this.hfToken;
  }

  /**
   * Check disk space before download
   * @param {string} modelId - Model ID to check
   * @returns {Promise<{available: number, required: number, sufficient: boolean, error?: string}>}
   */
  async checkDiskSpace(modelId) {
    try {
      // Ensure models directory exists
      if (!fs.existsSync(this.modelsDir)) {
        fs.mkdirSync(this.modelsDir, { recursive: true });
      }

      // Get available disk space
      const stats = fs.statfsSync ? fs.statfsSync(this.modelsDir) : null;
      let availableBytes = Infinity;
      
      if (stats) {
        availableBytes = stats.bavail * stats.bsize;
      } else {
        // Fallback for older Node versions - try df command on Unix
        if (os.platform() !== 'win32') {
          try {
            const { execSync } = require('child_process');
            const output = execSync(`df -k "${this.modelsDir}" | tail -1 | awk '{print $4}'`, { encoding: 'utf8' });
            availableBytes = parseInt(output.trim()) * 1024;
          } catch (e) {
            console.warn('[DownloadManager] Could not determine disk space:', e.message);
          }
        }
      }

      // Estimate required space (we'll get actual size from Python script)
      // For now, return available space - actual check happens in Python
      return {
        available: availableBytes,
        required: 0, // Will be filled by pre-download check
        sufficient: true,
        modelId
      };
    } catch (error) {
      console.error('[DownloadManager] Disk space check failed:', error);
      return {
        available: 0,
        required: 0,
        sufficient: false,
        error: error.message
      };
    }
  }

  /**
   * Add a model to the download queue
   * @param {string} modelId - Hugging Face model ID (e.g., "microsoft/phi-3-mini")
   * @param {Object} options - Download options
   * @returns {Object} DownloadItem
   */
  async addDownload(modelId, options = {}) {
    // Check if already downloading or queued
    for (const [id, item] of this.downloads) {
      if (item.modelId === modelId && 
          (item.status === DownloadStatus.DOWNLOADING || item.status === DownloadStatus.QUEUED)) {
        return { success: false, error: 'Model is already in the download queue', item };
      }
    }

    // If same model was cancelled or failed with progress, resume that download instead of creating new
    for (const [id, item] of this.downloads) {
      if (item.modelId === modelId &&
          (item.status === DownloadStatus.CANCELLED || item.status === DownloadStatus.FAILED) &&
          item.progress && item.progress.downloadedBytes > 0) {
        item.status = DownloadStatus.QUEUED;
        item.error = null;
        item.errorDetails = null;
        this._saveState();
        this._emitStatusChange(id, DownloadStatus.QUEUED);
        this._emitQueueUpdate();
        this._processQueue();
        return { success: true, item };
      }
    }

    // Generate unique ID
    const id = `dl_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
    
    // Determine target directory
    const parts = modelId.split('/');
    const localPath = parts.length === 2
      ? path.join(this.modelsDir, parts[0], parts[1])
      : path.join(this.modelsDir, modelId.replace('/', '_'));

    // Create download item
    const downloadItem = {
      id,
      modelId,
      status: DownloadStatus.QUEUED,
      progress: null,
      error: null,
      errorDetails: null,
      createdAt: Date.now(),
      startedAt: null,
      completedAt: null,
      localPath,
      retryCount: 0,
      priority: options.priority || false
    };

    // Add to downloads map
    if (options.priority) {
      // Insert at the beginning for priority downloads
      const entries = Array.from(this.downloads.entries());
      this.downloads = new Map([[id, downloadItem], ...entries]);
    } else {
      this.downloads.set(id, downloadItem);
    }

    this._saveState();
    this._emitQueueUpdate();

    // Try to start download if slots available
    this._processQueue();

    return { success: true, item: downloadItem };
  }

  /**
   * Cancel a download
   * @param {string} downloadId - Download ID
   * @returns {boolean} Success
   */
  async cancelDownload(downloadId) {
    const item = this.downloads.get(downloadId);
    if (!item) {
      return { success: false, error: 'Download not found' };
    }

    // Update status FIRST to prevent race conditions
    item.status = DownloadStatus.CANCELLED;
    item.error = ERROR_MESSAGES.CANCELLED;
    item.completedAt = Date.now();

    // If downloading, kill the process
    const processInfo = this.processes.get(downloadId);
    if (processInfo) {
      processInfo.aborted = true;
      
      // Clear stuck check interval
      if (processInfo.stuckCheckInterval) {
        clearInterval(processInfo.stuckCheckInterval);
      }
      
      if (processInfo.process) {
        await killProcess(processInfo.process, { gracefulTimeout: 3000, forceTimeout: 5000 });
      }
      this.processes.delete(downloadId);
    }
    
    this._saveState();
    this._emitStatusChange(downloadId, DownloadStatus.CANCELLED);
    this._emitQueueUpdate();

    // Process next in queue
    this._processQueue();

    return { success: true };
  }

  /**
   * Pause a download
   * @param {string} downloadId - Download ID
   * @returns {boolean} Success
   */
  async pauseDownload(downloadId) {
    const item = this.downloads.get(downloadId);
    if (!item) {
      return { success: false, error: 'Download not found' };
    }

    if (item.status !== DownloadStatus.DOWNLOADING) {
      return { success: false, error: 'Download is not active' };
    }

    // Update status FIRST to prevent race conditions
    item.status = DownloadStatus.PAUSED;

    // Kill the process gracefully (download can be resumed later)
    const processInfo = this.processes.get(downloadId);
    if (processInfo) {
      processInfo.aborted = true;
      
      // Clear stuck check interval
      if (processInfo.stuckCheckInterval) {
        clearInterval(processInfo.stuckCheckInterval);
      }
      
      if (processInfo.process) {
        // Send SIGTERM for graceful shutdown - Python will save state
        await killProcess(processInfo.process, { gracefulTimeout: 5000, forceTimeout: 8000 });
      }
      this.processes.delete(downloadId);
    }
    
    this._saveState();
    this._emitStatusChange(downloadId, DownloadStatus.PAUSED);
    this._emitQueueUpdate();

    return { success: true };
  }

  /**
   * Resume a paused download
   * @param {string} downloadId - Download ID
   * @returns {boolean} Success
   */
  async resumeDownload(downloadId) {
    const item = this.downloads.get(downloadId);
    if (!item) {
      return { success: false, error: 'Download not found' };
    }

    if (item.status !== DownloadStatus.PAUSED && item.status !== DownloadStatus.FAILED && item.status !== DownloadStatus.CANCELLED) {
      return { success: false, error: 'Download cannot be resumed' };
    }

    // Reset to queued and process
    item.status = DownloadStatus.QUEUED;
    item.error = null;
    item.errorDetails = null;
    
    this._saveState();
    this._emitStatusChange(downloadId, DownloadStatus.QUEUED);
    this._emitQueueUpdate();

    // Try to start
    this._processQueue();

    return { success: true };
  }

  /**
   * Remove a download from the list
   * @param {string} downloadId - Download ID
   * @returns {boolean} Success
   */
  async removeDownload(downloadId) {
    const item = this.downloads.get(downloadId);
    if (!item) {
      return { success: false, error: 'Download not found' };
    }

    // Cancel if active
    if (item.status === DownloadStatus.DOWNLOADING) {
      await this.cancelDownload(downloadId);
    }

    // Remove from map
    this.downloads.delete(downloadId);
    
    this._saveState();
    this._emitQueueUpdate();

    return { success: true };
  }

  /**
   * Get all downloads (queue + history)
   * @returns {Array} Download items
   */
  getDownloads() {
    return Array.from(this.downloads.values());
  }

  /**
   * Get download by ID
   * @param {string} downloadId - Download ID
   * @returns {Object|null} Download item
   */
  getDownload(downloadId) {
    return this.downloads.get(downloadId) || null;
  }

  /**
   * Get active downloads count
   * @returns {number}
   */
  getActiveCount() {
    return Array.from(this.downloads.values())
      .filter(d => d.status === DownloadStatus.DOWNLOADING).length;
  }

  /**
   * Clear completed/failed/cancelled downloads from history
   * @returns {number} Number of items cleared
   */
  clearHistory() {
    let cleared = 0;
    for (const [id, item] of this.downloads) {
      if ([DownloadStatus.COMPLETED, DownloadStatus.FAILED, DownloadStatus.CANCELLED].includes(item.status)) {
        this.downloads.delete(id);
        cleared++;
      }
    }
    this._saveState();
    this._emitQueueUpdate();
    return cleared;
  }

  /**
   * Process the download queue - start downloads if slots available
   */
  _processQueue() {
    const activeCount = this.getActiveCount();
    if (activeCount >= this.maxConcurrent) {
      return;
    }

    // Find queued downloads
    const queued = Array.from(this.downloads.values())
      .filter(d => d.status === DownloadStatus.QUEUED)
      .sort((a, b) => {
        // Priority first, then by creation time
        if (a.priority !== b.priority) return b.priority - a.priority;
        return a.createdAt - b.createdAt;
      });

    // Start downloads up to max concurrent
    const slotsAvailable = this.maxConcurrent - activeCount;
    for (let i = 0; i < Math.min(slotsAvailable, queued.length); i++) {
      this._startDownload(queued[i].id);
    }
  }

  /**
   * Start a download
   * @param {string} downloadId - Download ID
   */
  async _startDownload(downloadId) {
    const item = this.downloads.get(downloadId);
    if (!item || item.status !== DownloadStatus.QUEUED) {
      return;
    }

    try {
      // Check if this is a resume (has previous progress)
      const isResume = item.progress && item.progress.downloadedBytes > 0;
      
      // Update status
      item.status = DownloadStatus.DOWNLOADING;
      item.startedAt = Date.now();
      
      // Only reset progress for new downloads, preserve for resumes
      if (!isResume) {
        item.progress = {
          percentage: 0,
          downloadedBytes: 0,
          totalBytes: item.modelSize || 0,
          speed: 0,
          eta: null,
          currentFile: '',
          filesCompleted: 0,
          filesTotal: 0
        };
      } else {
        // Mark as resuming
        item.progress.currentFile = 'Resuming...';
        item.progress.speed = 0;
        item.progress.isStuck = false;
      }

      this._saveState();
      this._emitStatusChange(downloadId, DownloadStatus.DOWNLOADING);

      // Get Python executable
      const { findPythonExecutable } = require('./training-utils');
      const { getRuntimePythonPath, isVenvReady } = require('./runtime-manager');
      
      let pythonCmd;
      // isVenvReady() returns {ready, timedOut} rather than a boolean, so it
      // must be destructured - an object is always truthy, and testing it
      // directly took this branch even when the runtime was not ready.
      if ((await isVenvReady()).ready) {
        const runtimePythonPath = getRuntimePythonPath();
        if (runtimePythonPath && fs.existsSync(runtimePythonPath)) {
          pythonCmd = runtimePythonPath;
        }
      }
      
      if (!pythonCmd) {
        const pythonInfo = findPythonExecutable(null, null, { context: 'Download Manager' });
        if (!pythonInfo.cmd || pythonInfo.error) {
          throw new Error(pythonInfo.error || 'Python not found');
        }
        pythonCmd = pythonInfo.cmd;
      }

      // Get script path
      let scriptPath;
      if (app.isPackaged && process.resourcesPath) {
        scriptPath = path.join(process.resourcesPath, 'python/services/download_hf_model.py');
      } else {
        scriptPath = path.resolve(__dirname, '../../python/services/download_hf_model.py');
      }

      if (!fs.existsSync(scriptPath)) {
        throw new Error(`Download script not found: ${scriptPath}`);
      }

      // Build arguments
      const args = [
        scriptPath,
        '--model-id', item.modelId,
        '--output-dir', item.localPath,
        '--json-progress'  // Enable structured JSON output
      ];

      // Add token if available
      if (this.hfToken) {
        args.push('--token', this.hfToken);
      }

      console.log(`[DownloadManager] Starting download: ${item.modelId}`);
      console.log(`[DownloadManager] Command: ${pythonCmd} ${args.join(' ')}`);

      // Spawn process
      const pythonProcess = spawnProcess(pythonCmd, args, {
        cwd: path.dirname(scriptPath),
        stdio: ['pipe', 'pipe', 'pipe'],
        env: { ...process.env, PYTHONUNBUFFERED: '1' }
      });

      // Track process
      this.processes.set(downloadId, { 
        process: pythonProcess, 
        aborted: false,
        startTime: Date.now()
      });

      let stdout = '';
      let stderr = '';
      let lastProgressTime = Date.now();

      // Handle stdout - JSON progress lines
      pythonProcess.stdout.on('data', (data) => {
        const output = data.toString();
        stdout += output;

        // Parse JSON progress lines
        const lines = output.split('\n').filter(l => l.trim());
        for (const line of lines) {
          try {
            const json = JSON.parse(line);
            this._handleProgressMessage(downloadId, json);
            lastProgressTime = Date.now();
          } catch (e) {
            // Not JSON, log it
            console.log(`[DownloadManager] ${item.modelId}: ${line}`);
          }
        }
      });

      // Handle stderr - error messages
      pythonProcess.stderr.on('data', (data) => {
        const output = data.toString();
        stderr += output;
        console.log(`[DownloadManager] ${item.modelId} stderr: ${output.trim()}`);
      });

      // Handle process close
      pythonProcess.on('close', (code) => {
        const processInfo = this.processes.get(downloadId);
        const wasAborted = processInfo?.aborted || false;
        this.processes.delete(downloadId);

        if (wasAborted) {
          // Already handled by cancel/pause
          return;
        }

        if (code === 0) {
          // Success
          item.status = DownloadStatus.COMPLETED;
          item.completedAt = Date.now();
          item.progress = { ...item.progress, percentage: 100 };
          console.log(`[DownloadManager] Download completed: ${item.modelId}`);
        } else {
          // Failed
          item.status = DownloadStatus.FAILED;
          item.completedAt = Date.now();
          item.error = this._parseError(stderr, stdout, code);
          item.errorDetails = { stderr, stdout, code };
          console.error(`[DownloadManager] Download failed: ${item.modelId}`, item.error);
        }

        this._saveState();
        this._emitStatusChange(downloadId, item.status, item.error);
        this._emitQueueUpdate();

        // Process next in queue
        this._processQueue();
      });

      // Handle process error
      pythonProcess.on('error', (error) => {
        const processInfo = this.processes.get(downloadId);
        const wasAborted = processInfo?.aborted || false;
        this.processes.delete(downloadId);

        if (wasAborted) {
          return;
        }

        item.status = DownloadStatus.FAILED;
        item.completedAt = Date.now();
        item.error = {
          ...ERROR_MESSAGES.PYTHON_ERROR,
          message: `Failed to start Python: ${error.message}`
        };

        this._saveState();
        this._emitStatusChange(downloadId, DownloadStatus.FAILED, item.error);
        this._emitQueueUpdate();

        this._processQueue();
      });

      // Stuck detection
      const stuckCheckInterval = setInterval(() => {
        if (!this.processes.has(downloadId)) {
          clearInterval(stuckCheckInterval);
          return;
        }

        const timeSinceProgress = Date.now() - lastProgressTime;
        if (timeSinceProgress > 120000) { // 2 minutes without progress
          console.warn(`[DownloadManager] Download ${item.modelId} appears stuck (no progress for ${Math.round(timeSinceProgress / 1000)}s)`);
          
          // Send warning to UI
          if (item.progress) {
            item.progress.isStuck = true;
            item.progress.stuckDuration = Math.round(timeSinceProgress / 1000);
          }
          this._emitProgress(downloadId, item.progress);
        }
      }, 15000);

      // Store interval ref for cleanup
      const processInfo = this.processes.get(downloadId);
      if (processInfo) {
        processInfo.stuckCheckInterval = stuckCheckInterval;
      }

    } catch (error) {
      console.error(`[DownloadManager] Failed to start download:`, error);
      
      item.status = DownloadStatus.FAILED;
      item.completedAt = Date.now();
      item.error = {
        ...ERROR_MESSAGES.PYTHON_ERROR,
        message: error.message
      };

      this._saveState();
      this._emitStatusChange(downloadId, DownloadStatus.FAILED, item.error);
      this._emitQueueUpdate();

      this._processQueue();
    }
  }

  /**
   * Handle progress message from Python
   */
  _handleProgressMessage(downloadId, message) {
    const item = this.downloads.get(downloadId);
    if (!item) return;

    switch (message.type) {
      case 'progress':
        item.progress = {
          percentage: message.percentage || 0,
          downloadedBytes: message.downloaded_bytes || 0,
          totalBytes: message.total_bytes || 0,
          speed: message.speed || 0,
          eta: message.eta || null,
          currentFile: message.current_file || '',
          filesCompleted: message.files_completed || 0,
          filesTotal: message.files_total || 0,
          isStuck: false
        };
        this._emitProgress(downloadId, item.progress);
        break;

      case 'info':
        console.log(`[DownloadManager] ${item.modelId}: ${message.message}`);
        // Update model info if provided
        if (message.model_size) {
          item.modelSize = message.model_size;
        }
        if (message.total_files) {
          if (!item.progress) item.progress = {};
          item.progress.filesTotal = message.total_files;
        }
        break;

      case 'disk_check':
        // Pre-download disk space check result
        if (!message.sufficient) {
          console.error(`[DownloadManager] Insufficient disk space for ${item.modelId}`);
          // Will be handled by process exit
        }
        break;

      case 'error':
        console.error(`[DownloadManager] Error from Python:`, message.message);
        break;

      case 'complete':
        console.log(`[DownloadManager] Python reports download complete for ${item.modelId}`);
        break;

      case 'cancelled':
        console.log(`[DownloadManager] Python reports download cancelled for ${item.modelId}`);
        // Mark as paused/cancelled - this is handled by the pause/cancel methods
        break;

      case 'warning':
        console.warn(`[DownloadManager] Warning for ${item.modelId}: ${message.message}`);
        break;

      default:
        // Only log if it's not a final result object (which has success field)
        if (!('success' in message)) {
          console.log(`[DownloadManager] Unknown message type:`, message);
        }
    }
  }

  /**
   * Parse error from stderr/stdout into user-friendly message
   */
  _parseError(stderr, stdout, code) {
    // First, try to extract error from JSON output
    try {
      const lines = stdout.split('\n').filter(l => l.trim());
      for (const line of lines) {
        try {
          const json = JSON.parse(line);
          if (json.type === 'error' && json.error_code) {
            // Use the error code from Python
            const errorCode = json.error_code.toUpperCase();
            if (ERROR_MESSAGES[errorCode]) {
              return ERROR_MESSAGES[errorCode];
            }
          }
          // Check for final result with error
          if (json.success === false && json.error_code) {
            const errorCode = json.error_code.toUpperCase();
            if (ERROR_MESSAGES[errorCode]) {
              return ERROR_MESSAGES[errorCode];
            }
            // Return custom error message
            return {
              ...ERROR_MESSAGES.UNKNOWN,
              message: json.error || ERROR_MESSAGES.UNKNOWN.message
            };
          }
        } catch (e) {
          // Not JSON, continue
        }
      }
    } catch (e) {
      // Ignore JSON parsing errors
    }

    const combined = `${stderr}\n${stdout}`.toLowerCase();

    // Check for cancellation first (exit code 130 is SIGINT)
    if (code === 130 || code === 143 || combined.includes('sigterm') || 
        combined.includes('download cancelled by user')) {
      return ERROR_MESSAGES.CANCELLED;
    }

    // Check for specific error patterns
    if (combined.includes('401') || combined.includes('unauthorized')) {
      if (combined.includes('gated') || combined.includes('restricted')) {
        return ERROR_MESSAGES.GATED_MODEL;
      }
      return ERROR_MESSAGES.AUTH_REQUIRED;
    }

    if (combined.includes('403') || combined.includes('forbidden')) {
      return ERROR_MESSAGES.GATED_MODEL;
    }

    if (combined.includes('404') || combined.includes('repository not found') || 
        combined.includes('does not exist on the hub')) {
      return ERROR_MESSAGES.MODEL_NOT_FOUND;
    }

    if (combined.includes('invalid token') || combined.includes('token is invalid')) {
      return ERROR_MESSAGES.INVALID_TOKEN;
    }

    if (combined.includes('connection') || combined.includes('network error') || 
        combined.includes('timeout') || combined.includes('ssl')) {
      return ERROR_MESSAGES.NETWORK_ERROR;
    }

    // More specific disk space detection - avoid matching JSON disk_check messages
    if (combined.includes('insufficient disk space') || 
        combined.includes('no space left on device') || 
        combined.includes('enospc') ||
        (combined.includes('"error_code": "disk_space"') || combined.includes('"error_code":"disk_space"'))) {
      return ERROR_MESSAGES.DISK_SPACE;
    }

    // Extract any error message from the output
    const errorMatch = stderr.match(/error[:\s]+(.+?)(?:\n|$)/i) ||
                       stdout.match(/"error":\s*"([^"]+)"/i);
    
    if (errorMatch) {
      return {
        ...ERROR_MESSAGES.UNKNOWN,
        message: errorMatch[1].trim()
      };
    }

    return ERROR_MESSAGES.UNKNOWN;
  }

  /**
   * Emit progress update to renderer
   */
  _emitProgress(downloadId, progress) {
    if (this.mainWindow && !this.mainWindow.isDestroyed()) {
      this.mainWindow.webContents.send('dm:progress', { downloadId, progress });
    }
  }

  /**
   * Emit status change to renderer
   */
  _emitStatusChange(downloadId, status, error = null) {
    if (this.mainWindow && !this.mainWindow.isDestroyed()) {
      this.mainWindow.webContents.send('dm:status-change', { downloadId, status, error });
    }
  }

  /**
   * Emit queue update to renderer
   */
  _emitQueueUpdate() {
    if (this.mainWindow && !this.mainWindow.isDestroyed()) {
      this.mainWindow.webContents.send('dm:queue-update', this.getDownloads());
    }
  }

  /**
   * Load state from disk
   */
  _loadState() {
    try {
      // Use _stateFilePath directly to avoid infinite recursion through the getter
      if (fs.existsSync(this._stateFilePath)) {
        const data = JSON.parse(fs.readFileSync(this._stateFilePath, 'utf8'));
        
        // Restore downloads
        if (data.downloads && Array.isArray(data.downloads)) {
          for (const item of data.downloads) {
            // Reset downloading status to paused (process is dead)
            if (item.status === DownloadStatus.DOWNLOADING) {
              item.status = DownloadStatus.PAUSED;
            }
            this.downloads.set(item.id, item);
          }
        }

        // Restore token
        if (data.hfToken) {
          this.hfToken = data.hfToken;
        }

        // Restore settings
        if (data.maxConcurrent) {
          this.maxConcurrent = data.maxConcurrent;
        }

        console.log(`[DownloadManager] Loaded ${this.downloads.size} downloads from state file`);
      }
    } catch (error) {
      console.error('[DownloadManager] Failed to load state:', error);
    }
  }

  /**
   * Save state to disk
   */
  _saveState() {
    try {
      // Ensure initialized before saving (but don't use the getter to avoid recursion if called during init)
      if (!this._stateFilePath) {
        return; // Not initialized yet, skip save
      }
      
      const data = {
        version: 1,
        downloads: Array.from(this.downloads.values()),
        hfToken: this.hfToken,
        maxConcurrent: this.maxConcurrent,
        savedAt: Date.now()
      };

      // Ensure directory exists - use _stateFilePath directly
      const dir = path.dirname(this._stateFilePath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }

      fs.writeFileSync(this._stateFilePath, JSON.stringify(data, null, 2));
    } catch (error) {
      console.error('[DownloadManager] Failed to save state:', error);
    }
  }

  /**
   * Cleanup on shutdown
   */
  async shutdown() {
    console.log('[DownloadManager] Shutting down...');
    
    // Clear auto-save interval
    if (this._autoSaveInterval) {
      clearInterval(this._autoSaveInterval);
    }

    // Kill all active processes gracefully
    for (const [downloadId, processInfo] of this.processes) {
      if (processInfo.stuckCheckInterval) {
        clearInterval(processInfo.stuckCheckInterval);
      }
      
      const item = this.downloads.get(downloadId);
      if (item && item.status === DownloadStatus.DOWNLOADING) {
        item.status = DownloadStatus.PAUSED;
      }
      
      if (processInfo.process) {
        processInfo.aborted = true;
        await killProcess(processInfo.process, { gracefulTimeout: 3000, forceTimeout: 5000 });
      }
    }
    
    this.processes.clear();
    this._saveState();
    
    console.log('[DownloadManager] Shutdown complete');
  }
}

// Singleton instance - use global to survive hot reloads in dev mode
if (!global._downloadManagerInstance) {
  global._downloadManagerInstance = null;
}

function getDownloadManager(options = {}) {
  if (!global._downloadManagerInstance) {
    global._downloadManagerInstance = new DownloadManager(options);
  } else if (options.mainWindow) {
    global._downloadManagerInstance.setMainWindow(options.mainWindow);
  }
  return global._downloadManagerInstance;
}

module.exports = {
  DownloadManager,
  getDownloadManager,
  DownloadStatus,
  ERROR_MESSAGES
};
