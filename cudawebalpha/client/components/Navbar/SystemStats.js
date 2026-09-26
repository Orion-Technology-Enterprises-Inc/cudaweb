'use client';

import { Box, Tooltip, Typography, useTheme } from '@mui/material';
import { useEffect, useState, useCallback } from 'react';
import MemoryIcon from '@mui/icons-material/Memory';
import CpuIcon from '@mui/icons-material/Computer';
import GpuIcon from '@mui/icons-material/MemoryOutlined';
import WhatshotIcon from '@mui/icons-material/Whatshot';

/**
 * Format bytes to human readable format
 */
function formatBytes(bytes) {
  if (!bytes || bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return Math.round((bytes / Math.pow(k, i)) * 100) / 100 + ' ' + sizes[i];
}

/**
 * SystemStats Component
 * Displays live CPU, RAM, and VRAM usage in the navbar
 */
export default function SystemStats({ theme: themeProp }) {
  const theme = useTheme();
  const [stats, setStats] = useState({
    cpu: { usage: 0, temperature: { available: false, temperature: 0 } },
    memory: { usage: 0, used: 0, total: 0 },
    gpu: { usage: 0, used: 0, total: 0, available: false, temperature: { available: false, temperature: 0 } }
  });

  const fetchStats = useCallback(async () => {
    try {
      if (typeof window === 'undefined' || !window.electron?.system?.getSystemInfo) {
        return;
      }

      const result = await window.electron.system.getSystemInfo();
      if (result && result.success) {
        setStats({
          cpu: result.data.cpu || { usage: 0, temperature: { available: false, temperature: 0 } },
          memory: result.data.memory || { usage: 0, used: 0, total: 0 },
          gpu: result.data.gpu || { usage: 0, used: 0, total: 0, available: false, temperature: { available: false, temperature: 0 } }
        });
      }
    } catch (err) {
      // Silently fail - stats are optional
      console.debug('Failed to fetch system stats:', err);
    }
  }, []);

  useEffect(() => {
    // Only fetch if Electron is available
    if (typeof window !== 'undefined' && window.electron?.system?.getSystemInfo) {
      // Fetch immediately
      fetchStats();
      
      // Use event-driven updates if available (more efficient)
      if (window.electron.system.onSystemInfoUpdate && window.electron.system.subscribeSystemInfo) {
        // Subscribe to events
        window.electron.system.subscribeSystemInfo();
        
        const unsubscribe = window.electron.system.onSystemInfoUpdate((result) => {
          if (result && result.success) {
            setStats({
              cpu: result.data.cpu || { usage: 0, temperature: { available: false, temperature: 0 } },
              memory: result.data.memory || { usage: 0, used: 0, total: 0 },
              gpu: result.data.gpu || { usage: 0, used: 0, total: 0, available: false, temperature: { available: false, temperature: 0 } }
            });
          }
        });
        
        return () => {
          if (unsubscribe) unsubscribe();
          window.electron.system.unsubscribeSystemInfo();
        };
      } else {
        // Fallback to polling if events not available (backward compatibility)
        const interval = setInterval(fetchStats, 5000); // Reduced from 2s to 5s
        return () => clearInterval(interval);
      }
    }
  }, [fetchStats]);

  // Don't render if Electron is not available
  if (typeof window === 'undefined' || !window.electron?.system?.getSystemInfo) {
    return null;
  }

  const getColor = (usage) => {
    if (usage > 80) return 'error.main';
    if (usage > 60) return 'warning.main';
    return 'success.main';
  };

  const getTempColor = (temp) => {
    if (temp >= 80) return 'error.main';
    if (temp >= 70) return 'warning.main';
    if (temp >= 60) return 'info.main';
    return 'success.main';
  };

  return (
    <Box
      sx={{
        display: { xs: 'none', lg: 'flex' },
        alignItems: 'center',
        gap: 2,
        px: 1.5,
        py: 0.5,
        borderRadius: 1.5,
        bgcolor: theme.palette.mode === 'dark' 
          ? 'rgba(255, 255, 255, 0.05)' 
          : 'rgba(0, 0, 0, 0.02)',
        border: `1px solid ${theme.palette.divider}`,
        mr: 1
      }}>
      {/* CPU */}
      <Tooltip 
        title={
          stats.cpu.temperature?.available
            ? `CPU: ${stats.cpu.usage.toFixed(1)}% | ${stats.cpu.temperature.temperature.toFixed(1)}°C`
            : `CPU: ${stats.cpu.usage.toFixed(1)}%`
        } 
        arrow>
        <Box
          sx={{
            display: 'flex',
            alignItems: 'center',
            gap: 0.5,
            cursor: 'default'
          }}>
          <CpuIcon sx={{ fontSize: 16, color: getColor(stats.cpu.usage) }} />
          <Typography
            variant="caption"
            sx={{
              fontSize: '0.75rem',
              fontWeight: 600,
              color: getColor(stats.cpu.usage),
              minWidth: '35px'
            }}>
            {stats.cpu.usage.toFixed(0)}%
          </Typography>
          {stats.cpu.temperature?.available && (
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.25, ml: 0.5 }}>
              <WhatshotIcon 
                sx={{ 
                  fontSize: 14, 
                  color: getTempColor(stats.cpu.temperature.temperature) 
                }} 
              />
              <Typography
                variant="caption"
                sx={{
                  fontSize: '0.7rem',
                  fontWeight: 500,
                  color: getTempColor(stats.cpu.temperature.temperature),
                  minWidth: '28px'
                }}>
                {stats.cpu.temperature.temperature.toFixed(0)}°
              </Typography>
            </Box>
          )}
        </Box>
      </Tooltip>

      {/* RAM */}
      <Tooltip
        title={`RAM: ${stats.memory.usage.toFixed(1)}% (${formatBytes(stats.memory.used)} / ${formatBytes(stats.memory.total)})`}
        arrow>
        <Box
          sx={{
            display: 'flex',
            alignItems: 'center',
            gap: 0.5,
            cursor: 'default'
          }}>
          <MemoryIcon sx={{ fontSize: 16, color: getColor(stats.memory.usage) }} />
          <Typography
            variant="caption"
            sx={{
              fontSize: '0.75rem',
              fontWeight: 600,
              color: getColor(stats.memory.usage),
              minWidth: '35px'
            }}>
            {stats.memory.usage.toFixed(0)}%
          </Typography>
        </Box>
      </Tooltip>

      {/* VRAM */}
      {stats.gpu.available ? (
        <Tooltip
          title={
            stats.gpu.temperature?.available
              ? `VRAM: ${stats.gpu.usage.toFixed(1)}% (${formatBytes(stats.gpu.used)} / ${formatBytes(stats.gpu.total)}) | GPU: ${stats.gpu.temperature.temperature.toFixed(1)}°C`
              : `VRAM: ${stats.gpu.usage.toFixed(1)}% (${formatBytes(stats.gpu.used)} / ${formatBytes(stats.gpu.total)})`
          }
          arrow>
          <Box
            sx={{
              display: 'flex',
              alignItems: 'center',
              gap: 0.5,
              cursor: 'default'
            }}>
            <GpuIcon sx={{ fontSize: 16, color: getColor(stats.gpu.usage) }} />
            <Typography
              variant="caption"
              sx={{
                fontSize: '0.75rem',
                fontWeight: 600,
                color: getColor(stats.gpu.usage),
                minWidth: '35px'
              }}>
              {stats.gpu.usage.toFixed(0)}%
            </Typography>
            {stats.gpu.temperature?.available && (
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.25, ml: 0.5 }}>
                <WhatshotIcon 
                  sx={{ 
                    fontSize: 14, 
                    color: getTempColor(stats.gpu.temperature.temperature) 
                  }} 
                />
                <Typography
                  variant="caption"
                  sx={{
                    fontSize: '0.7rem',
                    fontWeight: 500,
                    color: getTempColor(stats.gpu.temperature.temperature),
                    minWidth: '28px'
                  }}>
                  {stats.gpu.temperature.temperature.toFixed(0)}°
                </Typography>
              </Box>
            )}
          </Box>
        </Tooltip>
      ) : null}
    </Box>
  );
}

