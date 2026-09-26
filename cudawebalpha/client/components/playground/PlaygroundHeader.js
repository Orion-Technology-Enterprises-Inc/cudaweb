'use client';

import { Box, IconButton, Tooltip, Typography } from '@mui/material';

import DeleteIcon from '@mui/icons-material/Delete';
import ModelSelector from './ModelSelector';
import React from 'react';
import { playgroundStyles } from '@/styles/playground';
import { useTheme } from '@mui/material/styles';
import { useTranslation } from 'react-i18next';

const PlaygroundHeader = ({
  availableModels,
  selectedModels,
  handleModelSelection,
  handleClearConversations,
  conversations,
  outputMode,
  handleOutputModeChange
}) => {
  const theme = useTheme();
  const styles = playgroundStyles(theme);
  const { t } = useTranslation();

  const isClearDisabled = selectedModels.length === 0 || Object.values(conversations).every(conv => conv.length === 0);

  const totalMessages = Object.values(conversations).reduce((sum, conv) => sum + conv.length, 0);

  return (
    <Box sx={styles.controlsContainer}>
      <Box
        sx={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          mb: 0
        }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5 }}>
          <Typography variant="h6" fontWeight={600} sx={{ fontSize: '1.125rem' }}>
            {t('playground.title', 'Model Testing')}
          </Typography>
          {totalMessages > 0 && (
            <Typography variant="body2" color="text.secondary" sx={{ fontSize: '0.875rem' }}>
              {totalMessages} {t('playground.messages', 'messages')}
            </Typography>
          )}
        </Box>

        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
          <Box sx={{ minWidth: 200, maxWidth: 300 }}>
            <ModelSelector models={availableModels} selectedModels={selectedModels} onChange={handleModelSelection} />
          </Box>
          <Tooltip title={t('playground.clearConversation', 'Clear Chat')} arrow>
            <span>
              <IconButton
                color="error"
                onClick={handleClearConversations}
                disabled={isClearDisabled}
                size="small"
                sx={{
                  width: 32,
                  height: 32,
                  '&:hover': {
                    bgcolor: theme.palette.mode === 'dark' ? 'rgba(211, 47, 47, 0.1)' : 'rgba(211, 47, 47, 0.08)'
                  }
                }}>
                <DeleteIcon fontSize="small" />
              </IconButton>
            </span>
          </Tooltip>
        </Box>
      </Box>
    </Box>
  );
};

export default PlaygroundHeader;
