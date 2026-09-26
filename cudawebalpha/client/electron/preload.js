const { contextBridge, ipcRenderer } = require('electron');

// 在渲染进程中暴露安全的 API
contextBridge.exposeInMainWorld('electron', {
  // 获取应用版本
  getAppVersion: () => ipcRenderer.invoke('get-app-version'),

  // 获取当前语言
  getLanguage: () => {
    // 尝试从本地存储获取语言设置
    const storedLang = localStorage.getItem('i18nextLng');
    // 如果存在则返回，否则返回系统语言或默认为中文
    return storedLang || navigator.language.startsWith('zh') ? 'zh' : 'en';
  },

  // 获取用户数据目录
  getUserDataPath: () => {
    try {
      return ipcRenderer.sendSync('get-user-data-path');
    } catch (error) {
      console.error('获取用户数据目录失败:', error);
      return null;
    }
  },

  // 更新相关 API
  updater: {
    // 检查更新
    detectCuda: () => ipcRenderer.invoke('detect-cuda'),
    openDriverDownload: () => ipcRenderer.invoke('open-driver-download'),
    getLatestDriverInfo: () => ipcRenderer.invoke('get-latest-driver-info'),
    downloadNvidiaDriver: () => ipcRenderer.invoke('download-nvidia-driver'),
    onDriverDownloadProgress: (cb) => {
      const h = (_e, p) => cb(p);
      ipcRenderer.on('driver-download-progress', h);
      return () => ipcRenderer.removeListener('driver-download-progress', h);
    },
    checkForUpdates: () => ipcRenderer.invoke('check-update'),

    // 下载更新
    downloadUpdate: () => ipcRenderer.invoke('download-update'),

    // 安装更新
    installUpdate: () => ipcRenderer.invoke('install-update'),

    // 监听更新事件
    onUpdateAvailable: callback => {
      const handler = (_, info) => callback(info);
      ipcRenderer.on('update-available', handler);
      return () => ipcRenderer.removeListener('update-available', handler);
    },

    onUpdateNotAvailable: callback => {
      const handler = () => callback();
      ipcRenderer.on('update-not-available', handler);
      return () => ipcRenderer.removeListener('update-not-available', handler);
    },

    onUpdateError: callback => {
      const handler = (_, error) => callback(error);
      ipcRenderer.on('update-error', handler);
      return () => ipcRenderer.removeListener('update-error', handler);
    },

    onDownloadProgress: callback => {
      const handler = (_, progress) => callback(progress);
      ipcRenderer.on('download-progress', handler);
      return () => ipcRenderer.removeListener('download-progress', handler);
    },

    onUpdateDownloaded: callback => {
      const handler = (_, info) => callback(info);
      ipcRenderer.on('update-downloaded', handler);
      return () => ipcRenderer.removeListener('update-downloaded', handler);
    }
  },

  // Training API
  training: {
    // Start training
    startTraining: (taskId, config) => ipcRenderer.invoke('start-training', taskId, config),

    // Cancel training
    cancelTraining: taskId => ipcRenderer.invoke('cancel-training', taskId),

    // Pause training
    pauseTraining: taskId => ipcRenderer.invoke('pause-training', taskId),

    // Get training status
    getTrainingStatus: taskId => ipcRenderer.invoke('get-training-status', taskId),

    // Get all active trainings
    getActiveTrainings: () => ipcRenderer.invoke('get-active-trainings'),

    // Listen to training progress
    onTrainingProgress: callback => {
      const handler = (_, data) => callback(data);
      ipcRenderer.on('training-progress', handler);
      return () => ipcRenderer.removeListener('training-progress', handler);
    },

    // Listen to training completion
    onTrainingCompleted: callback => {
      const handler = (_, data) => callback(data);
      ipcRenderer.on('training-completed', handler);
      return () => ipcRenderer.removeListener('training-completed', handler);
    },

    // Listen to training errors
    onTrainingError: callback => {
      const handler = (_, data) => callback(data);
      ipcRenderer.on('training-error', handler);
      return () => ipcRenderer.removeListener('training-error', handler);
    },

    // Convert existing trained model to GGUF
    convertToGGUF: (taskId, quantization) => ipcRenderer.invoke('convert-to-gguf', taskId, quantization),

    // Cancel GGUF conversion
    cancelGGUFConversion: taskId => ipcRenderer.invoke('cancel-gguf-conversion', taskId),

    // Read training artifact file (metrics history, log, etc.)
    readTrainingArtifact: filePath => ipcRenderer.invoke('read-training-artifact', filePath),

    // Delete training model files from disk
    deleteTrainingModel: taskId => ipcRenderer.invoke('delete-training-model', taskId)
  },

  // Test IPC connection
  testConnection: () => ipcRenderer.invoke('test-ipc-connection'),

  // System information API
  system: {
    // Get system information (CPU, RAM, etc.) - cached, 5s TTL
    getSystemInfo: () => ipcRenderer.invoke('get-system-info'),

    // Get system resources (CPU, memory, GPU usage) - cached, 3s TTL
    getSystemResources: () => ipcRenderer.invoke('get-system-resources'),

    // Subscribe to system info updates (event-driven)
    subscribeSystemInfo: () => ipcRenderer.invoke('subscribe-system-info'),
    unsubscribeSystemInfo: () => ipcRenderer.invoke('unsubscribe-system-info'),
    onSystemInfoUpdate: callback => {
      const handler = (_, data) => callback(data);
      ipcRenderer.on('system-info-update', handler);
      return () => ipcRenderer.removeListener('system-info-update', handler);
    },

    // Subscribe to system resources updates (event-driven)
    subscribeSystemResources: () => ipcRenderer.invoke('subscribe-system-resources'),
    unsubscribeSystemResources: () => ipcRenderer.invoke('unsubscribe-system-resources'),
    onSystemResourcesUpdate: callback => {
      const handler = (_, data) => callback(data);
      ipcRenderer.on('system-resources-update', handler);
      return () => ipcRenderer.removeListener('system-resources-update', handler);
    },

    // Get cache statistics (for debugging)
    getCacheStats: () => ipcRenderer.invoke('get-cache-stats')
  },

  // File dialog API
  dialog: {
    showDatasetFileDialog: () => ipcRenderer.invoke('show-dataset-file-dialog'),
    showModelFolderDialog: () => ipcRenderer.invoke('show-model-folder-dialog')
  },

  // File reading API
  fs: {
    // Read dataset file content
    readDatasetFile: filePath => ipcRenderer.invoke('read-dataset-file', filePath)
  },

  // Hugging Face model download API (Legacy - use downloadManager for new code)
  hf: {
    // Download a Hugging Face model using Python (Legacy)
    downloadModel: (modelId, localDir) => ipcRenderer.invoke('download-hf-model', modelId, localDir),

    // Get active downloads (Legacy)
    getActiveDownloads: () => ipcRenderer.invoke('get-active-downloads'),

    // Get incomplete downloads (for resuming)
    getIncompleteDownloads: () => ipcRenderer.invoke('get-incomplete-downloads'),

    // Check if a model is already downloaded
    checkModelDownloaded: modelId => ipcRenderer.invoke('check-model-downloaded', modelId),

    // Listen to download progress (Legacy)
    onDownloadProgress: callback => {
      const handler = (_, data) => callback(data);
      ipcRenderer.on('hf-download-progress', handler);
      return () => ipcRenderer.removeListener('hf-download-progress', handler);
    }
  },

  // Download Manager API (v2) - Enhanced download management
  // Features: Cancel/Pause/Resume, Queue, Token support, Better progress tracking
  downloadManager: {
    // Add a model to the download queue
    addDownload: (modelId, options = {}) => ipcRenderer.invoke('dm:add', modelId, options),

    // Cancel a download
    cancelDownload: downloadId => ipcRenderer.invoke('dm:cancel', downloadId),

    // Pause a download
    pauseDownload: downloadId => ipcRenderer.invoke('dm:pause', downloadId),

    // Resume a paused/failed download
    resumeDownload: downloadId => ipcRenderer.invoke('dm:resume', downloadId),

    // Remove a download from queue/history
    removeDownload: downloadId => ipcRenderer.invoke('dm:remove', downloadId),

    // Get all downloads (queue + history)
    getDownloads: () => ipcRenderer.invoke('dm:get-downloads'),

    // Get single download by ID
    getDownload: downloadId => ipcRenderer.invoke('dm:get-download', downloadId),

    // Clear completed/failed/cancelled downloads from history
    clearHistory: () => ipcRenderer.invoke('dm:clear-history'),

    // Set Hugging Face token for gated models
    setToken: token => ipcRenderer.invoke('dm:set-token', token),

    // Get token info (returns hasToken and maskedToken)
    getToken: () => ipcRenderer.invoke('dm:get-token'),

    // Check disk space for a model
    checkDiskSpace: modelId => ipcRenderer.invoke('dm:check-space', modelId),

    // Get error messages reference (for displaying user-friendly errors)
    getErrorMessages: () => ipcRenderer.invoke('dm:get-error-messages'),

    // Listen to download progress updates
    onProgress: callback => {
      const handler = (_, data) => callback(data);
      ipcRenderer.on('dm:progress', handler);
      return () => ipcRenderer.removeListener('dm:progress', handler);
    },

    // Listen to download status changes (queued, downloading, paused, completed, failed, cancelled)
    onStatusChange: callback => {
      const handler = (_, data) => callback(data);
      ipcRenderer.on('dm:status-change', handler);
      return () => ipcRenderer.removeListener('dm:status-change', handler);
    },

    // Listen to queue updates (full queue state)
    onQueueUpdate: callback => {
      const handler = (_, data) => callback(data);
      ipcRenderer.on('dm:queue-update', handler);
      return () => ipcRenderer.removeListener('dm:queue-update', handler);
    }
  },

  // Shell API for file operations
  shell: {
    // Show item in folder (Finder/Explorer)
    showItemInFolder: filePath => ipcRenderer.invoke('shell-show-item-in-folder', filePath)
  },

  // Runtime API
  runtime: {
    // Check if runtime is ready
    checkReady: () => ipcRenderer.invoke('runtime-check-ready'),

    // Listen to bootstrap progress
    onBootstrapProgress: callback => {
      const handler = (_, data) => callback(data);
      ipcRenderer.on('bootstrap-progress', handler);
      return () => ipcRenderer.removeListener('bootstrap-progress', handler);
    }
  },

  // Direct IPC access for bootstrap (if needed)
  ipcRenderer: {
    on: (channel, callback) => {
      const handler = (_, ...args) => callback(...args);
      ipcRenderer.on(channel, handler);
      return () => ipcRenderer.removeListener(channel, handler);
    },
    removeAllListeners: (channel) => {
      ipcRenderer.removeAllListeners(channel);
    }
  }
});

// 通知渲染进程 preload 脚本已加载完成
window.addEventListener('DOMContentLoaded', () => {
  console.log('Electron preload script loaded');
});
