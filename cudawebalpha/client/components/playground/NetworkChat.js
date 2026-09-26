'use client';

import React from 'react';
import { Box, Typography, Paper, useTheme, alpha } from '@mui/material';
import { useTranslation } from 'react-i18next';
import NetworkCheckIcon from '@mui/icons-material/NetworkCheck';

export default function NetworkChat() {
  const theme = useTheme();
  const { t } = useTranslation();

  return (
    <Box
      sx={{
        flex: 1,
        display: 'flex',
        flexDirection: 'column',
        height: '100%',
        overflow: 'hidden'
      }}
    >
      <Box
        sx={{
          flex: 1,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          p: 4
        }}
      >
        <Paper
          sx={{
            p: 6,
            textAlign: 'center',
            borderRadius: 3,
            bgcolor: theme.palette.mode === 'dark' 
              ? alpha(theme.palette.background.paper, 0.5)
              : alpha(theme.palette.background.paper, 0.8),
            border: `1px dashed ${theme.palette.divider}`,
            maxWidth: 500
          }}
        >
          <NetworkCheckIcon 
            sx={{ 
              fontSize: 64, 
              color: 'text.secondary', 
              mb: 2,
              opacity: 0.5
            }} 
          />
          <Typography variant="h5" fontWeight={600} gutterBottom>
            {t('playground.networkChat.title', 'Network Chat')}
          </Typography>
          <Typography variant="body2" color="text.secondary">
            {t('playground.networkChat.description', 'Network chat functionality coming soon')}
          </Typography>
        </Paper>
      </Box>
    </Box>
  );
}




