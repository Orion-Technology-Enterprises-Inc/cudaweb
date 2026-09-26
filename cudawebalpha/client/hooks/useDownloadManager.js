/**
 * React hook for the Download Manager API (v2)
 * 
 * Features:
 * - Cancel/Pause/Resume downloads
 * - Download queue management
 * - HF token support for gated models
 * - Real-time progress updates
 * - User-friendly error messages
 */

import { useCallback, useEffect, useRef, useState } from 'react';

// Download status enum (mirrors backend)
export const DownloadStatus = {
  QUEUED: 'queued',
  DOWNLOADING: 'downloading',
  PAUSED: 'paused',
  COMPLETED: 'completed',
  FAILED: 'failed',
  CANCELLED: 'cancelled'
};

// Error message mapping for user-friendly display
const DEFAULT_ERROR_MESSAGES = {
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

/**
 * Hook for managing model downloads
 * @returns {Object} Download manager state and actions
 */
export function useDownloadManager() {
  // State
  const [downloads, setDownloads] = useState([]);
  const [isLoading, setIsLoading] = useState(true);
  const [hasToken, setHasToken] = useState(false);
  const [maskedToken, setMaskedToken] = useState(null);
  const [errorMessages, setErrorMessages] = useState(DEFAULT_ERROR_MESSAGES);
  
  // Track if component is mounted
  const isMounted = useRef(true);
  
  // Check if Download Manager API is available
  const isAvailable = typeof window !== 'undefined' && window.electron?.downloadManager;

  // Load initial state
  const loadDownloads = useCallback(async () => {
    if (!isAvailable) return;
    
    try {
      const result = await window.electron.downloadManager.getDownloads();
      if (result.success && isMounted.current) {
        setDownloads(result.downloads || []);
      }
    } catch (error) {
      console.error('[useDownloadManager] Failed to load downloads:', error);
    }
  }, [isAvailable]);

  const loadToken = useCallback(async () => {
    if (!isAvailable) return;
    
    try {
      const result = await window.electron.downloadManager.getToken();
      if (result.success && isMounted.current) {
        setHasToken(result.hasToken);
        setMaskedToken(result.maskedToken);
      }
    } catch (error) {
      console.error('[useDownloadManager] Failed to load token:', error);
    }
  }, [isAvailable]);

  const loadErrorMessages = useCallback(async () => {
    if (!isAvailable) return;
    
    try {
      const result = await window.electron.downloadManager.getErrorMessages();
      if (result.success && isMounted.current) {
        setErrorMessages(result.errorMessages || DEFAULT_ERROR_MESSAGES);
      }
    } catch (error) {
      console.error('[useDownloadManager] Failed to load error messages:', error);
    }
  }, [isAvailable]);

  // Initialize
  useEffect(() => {
    isMounted.current = true;
    
    const init = async () => {
      setIsLoading(true);
      await Promise.all([loadDownloads(), loadToken(), loadErrorMessages()]);
      if (isMounted.current) {
        setIsLoading(false);
      }
    };
    
    init();
    
    return () => {
      isMounted.current = false;
    };
  }, [loadDownloads, loadToken, loadErrorMessages]);

  // Subscribe to events
  useEffect(() => {
    if (!isAvailable) return;

    // Progress updates
    const unsubProgress = window.electron.downloadManager.onProgress((data) => {
      if (!isMounted.current) return;
      
      setDownloads(prev => prev.map(d => 
        d.id === data.downloadId 
          ? { ...d, progress: data.progress }
          : d
      ));
    });

    // Status changes
    const unsubStatus = window.electron.downloadManager.onStatusChange((data) => {
      if (!isMounted.current) return;
      
      setDownloads(prev => prev.map(d => 
        d.id === data.downloadId 
          ? { ...d, status: data.status, error: data.error }
          : d
      ));
    });

    // Queue updates (full state refresh)
    const unsubQueue = window.electron.downloadManager.onQueueUpdate((data) => {
      if (!isMounted.current) return;
      setDownloads(data || []);
    });

    return () => {
      if (unsubProgress) unsubProgress();
      if (unsubStatus) unsubStatus();
      if (unsubQueue) unsubQueue();
    };
  }, [isAvailable]);

  // Actions
  const addDownload = useCallback(async (modelId, options = {}) => {
    if (!isAvailable) {
      return { success: false, error: 'Download Manager not available' };
    }
    
    try {
      const result = await window.electron.downloadManager.addDownload(modelId, options);
      if (result.success && result.item) {
        setDownloads(prev => [...prev, result.item]);
      }
      return result;
    } catch (error) {
      console.error('[useDownloadManager] addDownload failed:', error);
      return { success: false, error: error.message };
    }
  }, [isAvailable]);

  const cancelDownload = useCallback(async (downloadId) => {
    if (!isAvailable) return { success: false, error: 'Download Manager not available' };
    
    try {
      return await window.electron.downloadManager.cancelDownload(downloadId);
    } catch (error) {
      console.error('[useDownloadManager] cancelDownload failed:', error);
      return { success: false, error: error.message };
    }
  }, [isAvailable]);

  const pauseDownload = useCallback(async (downloadId) => {
    if (!isAvailable) return { success: false, error: 'Download Manager not available' };
    
    try {
      return await window.electron.downloadManager.pauseDownload(downloadId);
    } catch (error) {
      console.error('[useDownloadManager] pauseDownload failed:', error);
      return { success: false, error: error.message };
    }
  }, [isAvailable]);

  const resumeDownload = useCallback(async (downloadId) => {
    if (!isAvailable) return { success: false, error: 'Download Manager not available' };
    
    try {
      return await window.electron.downloadManager.resumeDownload(downloadId);
    } catch (error) {
      console.error('[useDownloadManager] resumeDownload failed:', error);
      return { success: false, error: error.message };
    }
  }, [isAvailable]);

  const removeDownload = useCallback(async (downloadId) => {
    if (!isAvailable) return { success: false, error: 'Download Manager not available' };
    
    try {
      const result = await window.electron.downloadManager.removeDownload(downloadId);
      if (result.success) {
        setDownloads(prev => prev.filter(d => d.id !== downloadId));
      }
      return result;
    } catch (error) {
      console.error('[useDownloadManager] removeDownload failed:', error);
      return { success: false, error: error.message };
    }
  }, [isAvailable]);

  const clearHistory = useCallback(async () => {
    if (!isAvailable) return { success: false, error: 'Download Manager not available' };
    
    try {
      const result = await window.electron.downloadManager.clearHistory();
      if (result.success) {
        setDownloads(prev => prev.filter(d => 
          d.status === DownloadStatus.QUEUED || d.status === DownloadStatus.DOWNLOADING
        ));
      }
      return result;
    } catch (error) {
      console.error('[useDownloadManager] clearHistory failed:', error);
      return { success: false, error: error.message };
    }
  }, [isAvailable]);

  const setToken = useCallback(async (token) => {
    if (!isAvailable) return { success: false, error: 'Download Manager not available' };
    
    try {
      const result = await window.electron.downloadManager.setToken(token);
      if (result.success) {
        setHasToken(!!token);
        setMaskedToken(token ? `${token.slice(0, 4)}...${token.slice(-4)}` : null);
      }
      return result;
    } catch (error) {
      console.error('[useDownloadManager] setToken failed:', error);
      return { success: false, error: error.message };
    }
  }, [isAvailable]);

  const checkDiskSpace = useCallback(async (modelId) => {
    if (!isAvailable) return { success: false, error: 'Download Manager not available' };
    
    try {
      return await window.electron.downloadManager.checkDiskSpace(modelId);
    } catch (error) {
      console.error('[useDownloadManager] checkDiskSpace failed:', error);
      return { success: false, error: error.message };
    }
  }, [isAvailable]);

  // Derived state
  const activeDownloads = downloads.filter(d => 
    d.status === DownloadStatus.DOWNLOADING || d.status === DownloadStatus.QUEUED
  );
  
  const completedDownloads = downloads.filter(d => d.status === DownloadStatus.COMPLETED);
  const failedDownloads = downloads.filter(d => d.status === DownloadStatus.FAILED);
  const pausedDownloads = downloads.filter(d => d.status === DownloadStatus.PAUSED);

  // Helper to check if a specific model is being downloaded
  const isModelDownloading = useCallback((modelId) => {
    return downloads.some(d => 
      d.modelId === modelId && 
      (d.status === DownloadStatus.DOWNLOADING || d.status === DownloadStatus.QUEUED)
    );
  }, [downloads]);

  // Helper to get download for a specific model
  // Prioritizes active downloads (downloading/queued) over completed/failed ones
  const getDownloadByModelId = useCallback((modelId) => {
    const modelDownloads = downloads.filter(d => d.modelId === modelId);
    if (modelDownloads.length === 0) return undefined;
    
    // Priority order: downloading > queued > paused > completed > failed > cancelled
    const priorityOrder = ['downloading', 'queued', 'paused', 'completed', 'failed', 'cancelled'];
    
    // Sort by priority, then by createdAt (most recent first)
    modelDownloads.sort((a, b) => {
      const aPriority = priorityOrder.indexOf(a.status);
      const bPriority = priorityOrder.indexOf(b.status);
      if (aPriority !== bPriority) return aPriority - bPriority;
      // Same status - prefer more recent
      return (b.createdAt || 0) - (a.createdAt || 0);
    });
    
    return modelDownloads[0];
  }, [downloads]);

  // Helper to get user-friendly error message
  const getErrorMessage = useCallback((error) => {
    if (!error) return null;
    
    const code = error.code || error.error_code || 'UNKNOWN';
    return errorMessages[code] || errorMessages.UNKNOWN;
  }, [errorMessages]);

  // Helper to format bytes
  const formatBytes = useCallback((bytes) => {
    if (!bytes || bytes === 0) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return `${(bytes / Math.pow(k, i)).toFixed(i === 0 ? 0 : 1)} ${sizes[i]}`;
  }, []);

  // Helper to format time in a human-readable way
  const formatTime = useCallback((seconds) => {
    if (!seconds || seconds === 0) return '0s';
    const totalSeconds = Math.floor(seconds);
    
    if (totalSeconds < 60) {
      return `${totalSeconds}s`;
    }
    
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const secs = totalSeconds % 60;
    
    if (hours > 0) {
      // e.g., "1h 30m" or "2h 5m"
      if (minutes > 0) {
        return `${hours}h ${minutes}m`;
      }
      return `${hours}h`;
    }
    
    // Less than an hour: "45m 30s" or "5m"
    if (secs > 0 && minutes < 10) {
      return `${minutes}m ${secs}s`;
    }
    return `${minutes}m`;
  }, []);

  // Helper to format speed
  const formatSpeed = useCallback((bytesPerSecond) => {
    if (!bytesPerSecond || bytesPerSecond === 0) return '0 B/s';
    const k = 1024;
    const sizes = ['B/s', 'KB/s', 'MB/s', 'GB/s'];
    const i = Math.floor(Math.log(bytesPerSecond) / Math.log(k));
    return `${(bytesPerSecond / Math.pow(k, i)).toFixed(1)} ${sizes[i]}`;
  }, []);

  return {
    // State
    isAvailable,
    isLoading,
    downloads,
    activeDownloads,
    completedDownloads,
    failedDownloads,
    pausedDownloads,
    hasToken,
    maskedToken,
    errorMessages,
    
    // Actions
    addDownload,
    cancelDownload,
    pauseDownload,
    resumeDownload,
    removeDownload,
    clearHistory,
    setToken,
    checkDiskSpace,
    refresh: loadDownloads,
    
    // Helpers
    isModelDownloading,
    getDownloadByModelId,
    getErrorMessage,
    formatBytes,
    formatTime,
    formatSpeed,
    
    // Constants
    DownloadStatus
  };
}

export default useDownloadManager;
