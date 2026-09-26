'use client';

import React from 'react';
import { Box, Typography, Paper, useTheme, alpha } from '@mui/material';
import { useTranslation } from 'react-i18next';
import ConstructionIcon from '@mui/icons-material/Construction';

export default function InProgressPage() {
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
          <ConstructionIcon 
            sx={{ 
              fontSize: 64, 
              color: theme.palette.mode === 'dark' ? '#FFA726' : '#F57C00',
              mb: 2,
              opacity: 0.8
            }} 
          />
          <Typography variant="h5" fontWeight={600} gutterBottom>
            {t('inProgress.title', 'Feature In Progress')}
          </Typography>
          <Typography variant="body2" color="text.secondary">
            {t('inProgress.description', 'This feature is currently under development. Please check back soon!')}
          </Typography>
        </Paper>
      </Box>
    </Box>
  );
}








