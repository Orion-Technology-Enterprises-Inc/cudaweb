'use client';

import {
  Box,
  Grid,
  LinearProgress,
  Paper,
  Typography,
  useTheme
} from '@mui/material';
import { useCallback, useEffect, useState } from 'react';

import GpuIcon from '@mui/icons-material/DeveloperBoard';
import MemoryIcon from '@mui/icons-material/Memory';
import SpeedIcon from '@mui/icons-material/Speed';

/**
 * Format bytes to human readable format (GB with 2 decimal places)
 */
function formatBytesToGB(bytes) {
  if (!bytes || bytes === 0) return '0';
  const gb = bytes / (1024 * 1024 * 1024);
  return gb.toFixed(2);
}

/**
 * System Resources Monitor Component
 * Displays real-time CPU, memory, and GPU usage
 * Uses same data source as navbar (getSystemInfo) for consistency
 */
export default function SystemResourcesMonitor({ 
  active = false,
  updateInterval = 2000 
}) {
  const theme = useTheme();
  const [stats, setStats] = useState(null);
  const [error, setError] = useState(null);

  const fetchStats = useCallback(async () => {
    if (!active) return;

    try {
      if (typeof window !== 'undefined' && window.electron?.system?.getSystemInfo) {
        const result = await window.electron.system.getSystemInfo();
        if (result.success) {
          setStats(result.data);
          setError(null);
        } else {
          setError(result.error || 'Failed to fetch system info');
        }
      } else {
        // Fallback: use browser APIs if available (limited)
        setStats({
          cpu: { usage: 0, cores: navigator.hardwareConcurrency || 0 },
          memory: {
            used: 0,
            total: 0,
            usage: 0
          },
          gpu: { available: false, usage: 0, used: 0, total: 0 }
        });
      }
    } catch (err) {
      console.error('Failed to fetch system stats:', err);
      setError(err.message);
    }
  }, [active]);

  useEffect(() => {
    if (!active) {
      setStats(null);
      return;
    }

    // Initial fetch
    fetchStats();

    // Use event-driven updates if available (more efficient)
    if (window.electron?.system?.onSystemInfoUpdate && window.electron?.system?.subscribeSystemInfo) {
      // Subscribe to events
      window.electron.system.subscribeSystemInfo();
      
      const unsubscribe = window.electron.system.onSystemInfoUpdate((result) => {
        if (result && result.success) {
          setStats(result.data);
          setError(null);
        }
      });
      
      return () => {
        if (unsubscribe) unsubscribe();
        window.electron.system.unsubscribeSystemInfo();
      };
    } else {
      // Fallback to polling if events not available (backward compatibility)
      const pollInterval = Math.max(updateInterval, 5000);
      const interval = setInterval(fetchStats, pollInterval);
      return () => clearInterval(interval);
    }
  }, [active, updateInterval, fetchStats]);

  if (!active) {
    return null;
  }

  if (error) {
    return (
      <Paper sx={{ p: 2 }}>
        <Typography variant="caption" color="error">
          Failed to load system resources: {error}
        </Typography>
      </Paper>
    );
  }

  if (!stats) {
    return (
      <Paper sx={{ p: 2 }}>
        <Typography variant="body2" color="text.secondary">
          Loading system resources...
        </Typography>
      </Paper>
    );
  }

  return (
    <Paper sx={{ p: 2 }}>
      <Typography variant="subtitle2" sx={{ mb: 2, fontWeight: 600 }}>
        System Resources
      </Typography>
      <Grid container spacing={2}>
        {/* CPU Usage */}
        <Grid item xs={12} sm={4}>
          <Box>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 0.5 }}>
              <SpeedIcon sx={{ fontSize: 16, color: theme.palette.primary.main }} />
              <Typography variant="caption" color="text.secondary">
                CPU
              </Typography>
            </Box>
            <Typography variant="h6" sx={{ mb: 0.5 }}>
              {stats.cpu?.usage?.toFixed(1) || 0}%
            </Typography>
            <LinearProgress
              variant="determinate"
              value={stats.cpu?.usage || 0}
              sx={{
                height: 6,
                borderRadius: 1,
                bgcolor: theme.palette.action.hover,
                '& .MuiLinearProgress-bar': {
                  bgcolor: theme.palette.primary.main
                }
              }}
            />
            <Typography variant="caption" color="text.secondary" sx={{ mt: 0.5, display: 'block' }}>
              {stats.cpu?.cores || 0} cores
            </Typography>
          </Box>
        </Grid>

        {/* Memory Usage */}
        <Grid item xs={12} sm={4}>
          <Box>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 0.5 }}>
              <MemoryIcon sx={{ fontSize: 16, color: theme.palette.secondary.main }} />
              <Typography variant="caption" color="text.secondary">
                Memory
              </Typography>
            </Box>
            <Typography variant="h6" sx={{ mb: 0.5 }}>
              {stats.memory?.usage?.toFixed(1) || 0}%
            </Typography>
            <LinearProgress
              variant="determinate"
              value={stats.memory?.usage || 0}
              sx={{
                height: 6,
                borderRadius: 1,
                bgcolor: theme.palette.action.hover,
                '& .MuiLinearProgress-bar': {
                  bgcolor: theme.palette.secondary.main
                }
              }}
            />
            <Typography variant="caption" color="text.secondary" sx={{ mt: 0.5, display: 'block' }}>
              {formatBytesToGB(stats.memory?.used)} / {formatBytesToGB(stats.memory?.total)} GB
            </Typography>
          </Box>
        </Grid>

        {/* GPU Usage */}
        <Grid item xs={12} sm={4}>
          <Box>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 0.5 }}>
              <GpuIcon sx={{ fontSize: 16, color: theme.palette.success.main }} />
              <Typography variant="caption" color="text.secondary">
                GPU
              </Typography>
            </Box>
            {stats.gpu?.available ? (
              <>
                <Typography variant="h6" sx={{ mb: 0.5 }}>
                  {stats.gpu.usage?.toFixed(1) || 0}%
                </Typography>
                <LinearProgress
                  variant="determinate"
                  value={stats.gpu.usage || 0}
                  sx={{
                    height: 6,
                    borderRadius: 1,
                    bgcolor: theme.palette.action.hover,
                    '& .MuiLinearProgress-bar': {
                      bgcolor: theme.palette.success.main
                    }
                  }}
                />
                <Typography variant="caption" color="text.secondary" sx={{ mt: 0.5, display: 'block' }}>
                  {formatBytesToGB(stats.gpu.used)} / {formatBytesToGB(stats.gpu.total)} GB
                </Typography>
              </>
            ) : (
              <>
                <Typography variant="body2" color="text.secondary" sx={{ mb: 0.5 }}>
                  Not available
                </Typography>
                <LinearProgress
                  variant="determinate"
                  value={0}
                  sx={{
                    height: 6,
                    borderRadius: 1,
                    bgcolor: theme.palette.action.hover
                  }}
                />
              </>
            )}
          </Box>
        </Grid>
      </Grid>
    </Paper>
  );
}

