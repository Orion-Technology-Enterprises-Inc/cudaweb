/**
 * Dashboard styles
 */

import { alpha } from '@mui/material/styles';

export const getDashboardContainerStyles = (theme) => ({
  py: 3,
  px: { xs: 2, sm: 3, md: 4 },
  maxWidth: '100%'
});

export const getNetworkStatusCardStyles = (theme) => ({
  height: '100%',
  p: 1.5,
  borderRadius: 1, // 8px
  transition: 'all 0.2s ease',
  position: 'relative',
  overflow: 'hidden',
  boxShadow: 'none',
  '&:hover': {
    boxShadow: 'none',
    bgcolor: theme.palette.mode === 'dark'
      ? 'rgba(255, 255, 255, 0.02)'
      : 'rgba(0, 0, 0, 0.01)'
  }
});

export const getStatusBadgeStyles = (theme, status) => ({
  px: 1.5,
  py: 0.5,
  borderRadius: 1,
  fontSize: '0.75rem',
  fontWeight: 600,
  textTransform: 'uppercase',
  letterSpacing: '0.5px',
  bgcolor: status === 'Active' || status === 'Connected'
    ? alpha(theme.palette.success.main, theme.palette.mode === 'dark' ? 0.2 : 0.15)
    : alpha(theme.palette.error.main, theme.palette.mode === 'dark' ? 0.2 : 0.15),
  color: status === 'Active' || status === 'Connected'
    ? theme.palette.success.main
    : theme.palette.error.main,
  border: `1px solid ${status === 'Active' || status === 'Connected'
    ? alpha(theme.palette.success.main, 0.3)
    : alpha(theme.palette.error.main, 0.3)}`
});

export const getStatisticsCardStyles = (theme) => ({
  height: '100%',
  p: 1.5,
  borderRadius: 1, // 8px
  transition: 'all 0.2s ease',
  position: 'relative',
  overflow: 'hidden',
  boxShadow: 'none',
  '&:hover': {
    boxShadow: 'none',
    bgcolor: theme.palette.mode === 'dark'
      ? 'rgba(255, 255, 255, 0.02)'
      : 'rgba(0, 0, 0, 0.01)'
  }
});

export const getGradientTextStyles = (theme, color) => ({
  color: theme.palette[color].main, // Use solid color instead of gradient for minimal design
  fontWeight: 600
});

export const getTrendIndicatorStyles = (theme, isPositive) => ({
  display: 'flex',
  alignItems: 'center',
  gap: 0.5,
  color: isPositive ? theme.palette.success.main : theme.palette.error.main,
  fontSize: '0.8125rem',
  fontWeight: 500
});

export const getTableContainerStyles = (theme) => ({
  borderRadius: 2,
  overflow: 'hidden',
  boxShadow: theme.palette.mode === 'dark'
    ? '0 2px 8px rgba(0, 0, 0, 0.3)'
    : '0 2px 8px rgba(0, 0, 0, 0.08)'
});

export const getTableHeaderStyles = (theme) => ({
  '& .MuiTableCell-head': {
    fontWeight: 600,
    fontSize: '0.875rem',
    bgcolor: theme.palette.mode === 'dark' ? alpha(theme.palette.background.paper, 0.5) : '#F8F9FA',
    borderBottom: `2px solid ${theme.palette.divider}`
  }
});

export const getLogContainerStyles = (theme) => ({
  height: 400,
  overflowY: 'auto',
  bgcolor: theme.palette.mode === 'dark' ? alpha(theme.palette.background.paper, 0.5) : '#FAFBFC',
  borderRadius: 1,
  p: 2,
  fontFamily: '"JetBrains Mono", monospace',
  fontSize: '0.8125rem',
  '&::-webkit-scrollbar': {
    width: 8
  },
  '&::-webkit-scrollbar-track': {
    background: 'transparent'
  },
  '&::-webkit-scrollbar-thumb': {
    background: theme.palette.mode === 'dark' ? '#4B5563' : '#9CA3AF',
    borderRadius: 4
  }
});

export const getLogEntryStyles = (theme, level) => {
  const levelColors = {
    INFO: theme.palette.info.main,
    SUCCESS: theme.palette.success.main,
    WARN: theme.palette.warning.main,
    ERROR: theme.palette.error.main
  };

  return {
    display: 'flex',
    gap: 1,
    py: 0.75,
    borderLeft: `3px solid ${alpha(levelColors[level] || theme.palette.text.secondary, 0.5)}`,
    pl: 1.5,
    mb: 0.5,
    '&:hover': {
      bgcolor: theme.palette.mode === 'dark'
        ? 'rgba(255, 255, 255, 0.03)'
        : 'rgba(0, 0, 0, 0.02)'
    }
  };
};

export const getLogLevelStyles = (theme, level) => {
  const levelColors = {
    INFO: theme.palette.info.main,
    SUCCESS: theme.palette.success.main,
    WARN: theme.palette.warning.main,
    ERROR: theme.palette.error.main
  };

  return {
    fontWeight: 600,
    color: levelColors[level] || theme.palette.text.secondary,
    minWidth: 60,
    textAlign: 'left'
  };
};

export const getHealthProgressStyles = (theme, value) => ({
  mt: 1,
  height: 8,
  borderRadius: 4,
  bgcolor: theme.palette.mode === 'dark' ? 'rgba(255, 255, 255, 0.1)' : 'rgba(0, 0, 0, 0.08)',
  overflow: 'hidden',
  '& .MuiLinearProgress-bar': {
    borderRadius: 4,
    background: value >= 90
      ? `linear-gradient(90deg, ${theme.palette.success.main} 0%, ${theme.palette.success.light} 100%)`
      : value >= 70
      ? `linear-gradient(90deg, ${theme.palette.warning.main} 0%, ${theme.palette.warning.light} 100%)`
      : `linear-gradient(90deg, ${theme.palette.error.main} 0%, ${theme.palette.error.light} 100%)`
  }
});



