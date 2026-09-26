'use client';

import { Badge, Box, CircularProgress, IconButton, Tooltip } from '@mui/material';
import React, { useEffect, useState } from 'react';
import { isTrainingIpcAvailable, testTrainingIpc } from '@/lib/util/checkIpcConnection';

import PsychologyIcon from '@mui/icons-material/Psychology';
import { useRouter } from 'next/navigation';
import { useTranslation } from 'react-i18next';

/**
 * Training Indicator Component
 * Shows active training jobs count in the navbar
 */
export default function TrainingIndicator({ theme }) {
  const { t } = useTranslation();
  const router = useRouter();
  const [activeTrainings, setActiveTrainings] = useState([]);
  const [ipcAvailable, setIpcAvailable] = useState(false);
  const [polling, setPolling] = useState(false);

  // Fetch active training jobs function (defined outside useEffects for reuse)
  const fetchActiveTrainings = React.useCallback(async () => {
    // First, try to get from Electron IPC (active processes)
    let activeTaskIds = [];
    if (window.electron?.training) {
      try {
        const result = await window.electron.training.getActiveTrainings();
        if (result && result.taskIds) {
          activeTaskIds = result.taskIds;
        }
      } catch (error) {
        console.error('Failed to fetch active trainings from IPC:', error);
      }
    }
    
    // Also check database for jobs with status 0 (running)
    // This catches cases where process might have crashed or not started yet
    try {
      const response = await fetch('/api/training?status=0');
      if (response.ok) {
        const data = await response.json();
        if (data.success && data.tasks) {
          const runningTaskIds = data.tasks.map(task => task.id);
          // Merge with IPC results (remove duplicates)
          const allTaskIds = [...new Set([...activeTaskIds, ...runningTaskIds])];
          setActiveTrainings(allTaskIds);
          return;
        }
      }
    } catch (error) {
      console.error('Failed to fetch active trainings from API:', error);
    }
    
    // Fallback to IPC results only
    setActiveTrainings(activeTaskIds);
  }, []);

  // Check IPC availability
  useEffect(() => {
    const checkIpc = async () => {
      const available = isTrainingIpcAvailable();
      setIpcAvailable(available);
      
      if (available) {
        try {
          const testResult = await testTrainingIpc();
          if (testResult.success) {
            fetchActiveTrainings();
          }
        } catch (error) {
          console.error('Training IPC test failed:', error);
        }
      }
    };
    
    checkIpc();
  }, [fetchActiveTrainings]);

  // Poll for active trainings when IPC is available
  useEffect(() => {
    if (!ipcAvailable || !window.electron?.training) return;

    fetchActiveTrainings();

    // Start polling (less frequent to reduce log spam)
    const intervalId = setInterval(() => {
      fetchActiveTrainings();
    }, 10000); // Increased to 10 seconds to reduce log spam

    setPolling(true);

    return () => {
      clearInterval(intervalId);
      setPolling(false);
    };
  }, [ipcAvailable, fetchActiveTrainings]);

  // Listen to training events
  useEffect(() => {
    if (!ipcAvailable || !window.electron?.training) return;

    const handleTrainingProgress = (data) => {
      // When progress is received (including 'started' type), ensure task is in active list
      const { taskId, progress } = data;
      if (taskId) {
        // Add to active list if not already present
        // This handles 'started', 'progress', and other types
        setActiveTrainings(prev => {
          if (!prev.includes(taskId)) {
            console.log(`[TrainingIndicator] Adding task ${taskId} to active list (type: ${progress?.type || 'unknown'})`);
            return [...prev, taskId];
          }
          return prev;
        });
      }
    };

    const handleTrainingCompleted = (data) => {
      // Remove from active list when completed
      const { taskId } = data;
      if (taskId) {
        setActiveTrainings(prev => prev.filter(id => id !== taskId));
      }
      // Refresh to get accurate count
      setTimeout(() => fetchActiveTrainings(), 1000);
    };

    const handleTrainingError = (data) => {
      // Remove from active list on error
      const { taskId } = data;
      if (taskId) {
        setActiveTrainings(prev => prev.filter(id => id !== taskId));
      }
      // Refresh to get accurate count
      setTimeout(() => fetchActiveTrainings(), 1000);
    };

    const cleanupProgress = window.electron.training.onTrainingProgress(handleTrainingProgress);
    const cleanupCompleted = window.electron.training.onTrainingCompleted(handleTrainingCompleted);
    const cleanupError = window.electron.training.onTrainingError(handleTrainingError);

    return () => {
      if (cleanupProgress) cleanupProgress();
      if (cleanupCompleted) cleanupCompleted();
      if (cleanupError) cleanupError();
    };
  }, [ipcAvailable, fetchActiveTrainings]);

  // Navigate to training page
  const handleOpenTrainingPage = () => {
    router.push('/train');
  };

  // Don't show if IPC is not available
  if (!ipcAvailable) {
    return null;
  }

  const activeCount = activeTrainings.length;

  // Render icon with badge
  const renderIcon = () => {
    if (activeCount > 0) {
      // Show spinner when training is active
      return (
        <Badge badgeContent={activeCount} color="primary">
          <CircularProgress size={20} color="primary" />
        </Badge>
      );
    }

    // Show training icon when no active trainings
    return <PsychologyIcon fontSize="small" />;
  };

  // Get tooltip text
  const getTooltipText = () => {
    if (activeCount > 0) {
      return t('train.activeTrainings', { count: activeCount, defaultValue: `${activeCount} training${activeCount > 1 ? 's' : ''} running` });
    }
    return t('train.noActiveTrainings', { defaultValue: 'No active trainings' });
  };

  return (
    <Tooltip title={getTooltipText()}>
      <IconButton
        onClick={handleOpenTrainingPage}
        size="small"
        sx={{
          bgcolor: 'transparent',
          color: theme.palette.text.primary,
          p: 1,
          borderRadius: 1.5,
          '&:hover': {
            bgcolor: theme.palette.mode === 'dark' 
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

