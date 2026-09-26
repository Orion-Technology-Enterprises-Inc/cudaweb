'use client';

import React from 'react';
import { Box, Tabs, Tab, useTheme } from '@mui/material';
import { useTranslation } from 'react-i18next';

export default function ChatTabs({ value, onChange }) {
  const theme = useTheme();
  const { t } = useTranslation();

  return (
    <Box
      sx={{
        borderBottom: `1px solid ${theme.palette.divider}`,
        bgcolor: theme.palette.mode === 'dark' 
          ? 'rgba(0, 0, 0, 0.2)'
          : 'rgba(0, 0, 0, 0.02)'
      }}
    >
      <Tabs
        value={value}
        onChange={(e, newValue) => onChange(newValue)}
        sx={{
          minHeight: 48,
          '& .MuiTab-root': {
            textTransform: 'none',
            fontWeight: 600,
            fontSize: '0.9375rem',
            minHeight: 48,
            px: 3
          },
          '& .Mui-selected': {
            color: theme.palette.primary.main
          },
          '& .MuiTabs-indicator': {
            height: 3,
            borderRadius: '3px 3px 0 0'
          }
        }}
      >
        <Tab label={t('playground.tabs.chatWithModel', 'Chat with Model')} />
        <Tab label={t('playground.tabs.networkChat', 'Network Chat')} />
      </Tabs>
    </Box>
  );
}




