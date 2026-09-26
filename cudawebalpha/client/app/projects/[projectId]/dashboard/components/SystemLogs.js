'use client';

import { Box, Typography, Switch, FormControlLabel, Paper } from '@mui/material';
import { useTheme, alpha } from '@mui/material/styles';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import * as styles from '../styles/dashboardStyles';

export default function SystemLogs({ logs, live = false, onToggleLive }) {
  const theme = useTheme();
  const { t } = useTranslation();
  const logContainerRef = useRef(null);
  const [autoScroll, setAutoScroll] = useState(true);

  // Auto-scroll to bottom when new logs arrive
  useEffect(() => {
    if (autoScroll && logContainerRef.current) {
      logContainerRef.current.scrollTop = logContainerRef.current.scrollHeight;
    }
  }, [logs, autoScroll]);

  const formatTimestamp = (date) => {
    return date.toLocaleTimeString('en-US', {
      hour12: false,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit'
    });
  };

  const handleScroll = () => {
    if (logContainerRef.current) {
      const { scrollTop, scrollHeight, clientHeight } = logContainerRef.current;
      const isNearBottom = scrollHeight - scrollTop - clientHeight < 50;
      setAutoScroll(isNearBottom);
    }
  };

  return (
    <Paper
      sx={{
        p: 2.5,
        borderRadius: 2,
        bgcolor: theme.palette.mode === 'dark'
          ? alpha(theme.palette.background.paper, 0.5)
          : alpha(theme.palette.background.paper, 0.8)
      }}
    >
      <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', mb: 2 }}>
        <Typography variant="h6" fontWeight={600}>
          {t('dashboard.systemLogs.title')}
        </Typography>
        <FormControlLabel
          control={
            <Switch
              checked={live}
              onChange={(e) => onToggleLive(e.target.checked)}
              size="small"
              color="primary"
            />
          }
          label={
            <Typography variant="body2" color="text.secondary">
              {t('dashboard.systemLogs.liveUpdates')}
            </Typography>
          }
        />
      </Box>
      <Box
        ref={logContainerRef}
        onScroll={handleScroll}
        sx={styles.getLogContainerStyles(theme)}
      >
        {logs.map((log) => (
          <Box key={log.id} sx={styles.getLogEntryStyles(theme, log.level)}>
            <Typography
              variant="body2"
              sx={{
                color: 'text.secondary',
                fontFamily: '"JetBrains Mono", monospace',
                fontSize: '0.75rem',
                minWidth: 80
              }}
            >
              [{formatTimestamp(log.timestamp)}]
            </Typography>
            <Typography
              variant="body2"
              sx={styles.getLogLevelStyles(theme, log.level)}
            >
              {log.level}
            </Typography>
            <Typography
              variant="body2"
              sx={{
                color: 'text.primary',
                flex: 1
              }}
            >
              {log.message}
            </Typography>
          </Box>
        ))}
      </Box>
    </Paper>
  );
}




