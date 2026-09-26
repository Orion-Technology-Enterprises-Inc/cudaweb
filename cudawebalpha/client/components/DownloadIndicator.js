'use client';

import { Badge, Box, CircularProgress, IconButton, LinearProgress, Tooltip, Typography, alpha } from '@mui/material';
import React, { useCallback, useEffect, useRef, useState } from 'react';

import DownloadIcon from '@mui/icons-material/Download';
import { useRouter } from 'next/navigation';
import { useTranslation } from 'react-i18next';

/**
 * Download Indicator Component
 * Shows active download progress in the navbar with a mini progress bar
 */
export default function DownloadIndicator({ theme }) {
  const { t } = useTranslation();
  const router = useRouter();
  const [downloads, setDownloads] = useState([]);
  const [isAvailable, setIsAvailable] = useState(false);
  const isMounted = useRef(true);

  // Check if Download Manager API is available
  useEffect(() => {
    isMounted.current = true;
    const available = typeof window !== 'undefined' && !!window.electron?.downloadManager;
    setIsAvailable(available);
    
    return () => {
      isMounted.current = false;
    };
  }, []);

  // Fetch downloads
  const fetchDownloads = useCallback(async () => {
    if (!isAvailable || !window.electron?.downloadManager?.getDownloads) return;
    
    try {
      const result = await window.electron.downloadManager.getDownloads();
      if (result.success && isMounted.current) {
        setDownloads(result.downloads || []);
      }
    } catch (error) {
      console.error('[DownloadIndicator] Failed to fetch downloads:', error);
    }
  }, [isAvailable]);

  // Initial fetch and polling
  useEffect(() => {
    if (!isAvailable) return;
    
    fetchDownloads();
    
    // Poll every 5 seconds for status updates
    const intervalId = setInterval(fetchDownloads, 5000);
    
    return () => clearInterval(intervalId);
  }, [isAvailable, fetchDownloads]);

  // Listen to download events
  useEffect(() => {
    if (!isAvailable || !window.electron?.downloadManager) return;

    // Progress updates
    const unsubProgress = window.electron.downloadManager.onProgress?.((data) => {
      if (!isMounted.current) return;
      setDownloads(prev => prev.map(d => 
        d.id === data.downloadId 
          ? { ...d, progress: data.progress }
          : d
      ));
    });

    // Status changes
    const unsubStatus = window.electron.downloadManager.onStatusChange?.((data) => {
      if (!isMounted.current) return;
      setDownloads(prev => prev.map(d => 
        d.id === data.downloadId 
          ? { ...d, status: data.status, error: data.error }
          : d
      ));
    });

    // Queue updates
    const unsubQueue = window.electron.downloadManager.onQueueUpdate?.((data) => {
      if (!isMounted.current) return;
      setDownloads(data || []);
    });

    return () => {
      if (unsubProgress) unsubProgress();
      if (unsubStatus) unsubStatus();
      if (unsubQueue) unsubQueue();
    };
  }, [isAvailable]);

  // Navigate to HuggingFace page
  const handleClick = () => {
    router.push('/huggingface');
  };

  // Don't render if not available
  if (!isAvailable) {
    return null;
  }

  // Calculate active downloads and overall progress
  const activeDownloads = downloads.filter(d => 
    d.status === 'downloading' || d.status === 'queued'
  );
  const activeCount = activeDownloads.length;
  
  // Calculate overall progress (average of all active downloads)
  let overallProgress = 0;
  if (activeCount > 0) {
    const totalProgress = activeDownloads.reduce((sum, d) => {
      return sum + (d.progress?.percentage || 0);
    }, 0);
    overallProgress = totalProgress / activeCount;
  }

  // Get the current downloading item for display
  const currentDownload = activeDownloads.find(d => d.status === 'downloading');
  const currentModelName = currentDownload?.modelId?.split('/').pop() || '';

  // Format bytes helper
  const formatBytes = (bytes) => {
    if (!bytes || bytes === 0) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return `${(bytes / Math.pow(k, i)).toFixed(1)} ${sizes[i]}`;
  };

  // Get tooltip content
  const getTooltipContent = () => {
    if (activeCount === 0) {
      return t('download.noActiveDownloads', 'No active downloads');
    }
    
    if (currentDownload) {
      const progress = currentDownload.progress;
      let details = `${currentModelName}: ${Math.round(overallProgress)}%`;
      if (progress?.downloadedBytes && progress?.totalBytes) {
        details += ` (${formatBytes(progress.downloadedBytes)} / ${formatBytes(progress.totalBytes)})`;
      }
      if (activeCount > 1) {
        details += ` +${activeCount - 1} more`;
      }
      return details;
    }
    
    return t('download.activeDownloads', { count: activeCount, defaultValue: `${activeCount} download${activeCount > 1 ? 's' : ''} active` });
  };

  // Render icon with progress
  const renderIcon = () => {
    if (activeCount > 0) {
      return (
        <Box sx={{ position: 'relative', display: 'inline-flex' }}>
          {/* Background circle */}
          <CircularProgress
            variant="determinate"
            value={100}
            size={24}
            thickness={4}
            sx={{
              color: alpha(theme.palette.primary.main, 0.2)
            }}
          />
          {/* Progress circle */}
          <CircularProgress
            variant="determinate"
            value={overallProgress}
            size={24}
            thickness={4}
            sx={{
              color: theme.palette.primary.main,
              position: 'absolute',
              left: 0,
              animationDuration: '550ms'
            }}
          />
          {/* Download icon in center */}
          <Box
            sx={{
              top: 0,
              left: 0,
              bottom: 0,
              right: 0,
              position: 'absolute',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center'
            }}
          >
            <DownloadIcon sx={{ fontSize: 12, color: theme.palette.primary.main }} />
          </Box>
          {/* Badge for count > 1 */}
          {activeCount > 1 && (
            <Badge
              badgeContent={activeCount}
              color="primary"
              sx={{
                position: 'absolute',
                top: -4,
                right: -4,
                '& .MuiBadge-badge': {
                  fontSize: '0.6rem',
                  height: 14,
                  minWidth: 14
                }
              }}
            />
          )}
        </Box>
      );
    }

    // No active downloads - show simple icon
    return <DownloadIcon fontSize="small" />;
  };

  return (
    <Tooltip 
      title={
        <Box sx={{ textAlign: 'center' }}>
          <Typography variant="caption" sx={{ display: 'block' }}>
            {getTooltipContent()}
          </Typography>
          {activeCount > 0 && currentDownload?.progress && (
            <LinearProgress 
              variant="determinate" 
              value={overallProgress} 
              sx={{ mt: 0.5, height: 3, borderRadius: 1 }}
            />
          )}
        </Box>
      }
      arrow
    >
      <IconButton
        onClick={handleClick}
        size="small"
        sx={{
          bgcolor: activeCount > 0 
            ? alpha(theme.palette.primary.main, 0.1)
            : 'transparent',
          color: activeCount > 0 
            ? theme.palette.primary.main 
            : theme.palette.text.primary,
          p: 1,
          borderRadius: 1.5,
          transition: 'all 0.2s ease',
          '&:hover': {
            bgcolor: activeCount > 0
              ? alpha(theme.palette.primary.main, 0.2)
              : theme.palette.mode === 'dark' 
                ? 'rgba(255, 255, 255, 0.08)' 
                : 'rgba(0, 0, 0, 0.04)'
          }
        }}
      >
        {renderIcon()}
      </IconButton>
    </Tooltip>
  );
}
