'use client';

import {
  Box,
  Button,
  Chip,
  IconButton,
  Tooltip,
  Typography,
  useTheme
} from '@mui/material';

import FiberManualRecordIcon from '@mui/icons-material/FiberManualRecord';
import InfoOutlinedIcon from '@mui/icons-material/InfoOutlined';
import React from 'react';

/**
 * Chat Header Component - Shows active model with status
 */
export default function ChatHeader({
  modelName,
  providerName = 'Ollama',
  onInfoClick,
  onClearChat,
  showClearButton = false,
  isClearDisabled = false
}) {
  const theme = useTheme();

  if (!modelName) {
    return null;
  }

  return (
    <Box
      sx={{
        p: 2,
        borderBottom: `1px solid ${theme.palette.divider}`,
        bgcolor: theme.palette.background.default,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 2
      }}
    >
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, flex: 1, minWidth: 0 }}>
        {/* Model Name */}
        <Typography
          variant="h6"
          sx={{
            fontSize: '1rem',
            fontWeight: 600,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap'
          }}
        >
          {modelName}
        </Typography>

        {/* Active Status */}
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, flexShrink: 0 }}>
          <FiberManualRecordIcon sx={{ fontSize: 8, color: 'success.main' }} />
          <Typography variant="caption" color="success.main" sx={{ fontWeight: 500 }}>
            Active
          </Typography>
        </Box>

        {/* Provider Tag */}
        <Chip
          label={providerName}
          size="small"
          sx={{
            height: 20,
            fontSize: '0.7rem',
            fontWeight: 500,
            bgcolor: theme.palette.mode === 'dark' 
              ? 'rgba(255, 255, 255, 0.1)' 
              : 'rgba(0, 0, 0, 0.06)',
            color: 'text.secondary'
          }}
        />

        {/* Info Icon */}
        {onInfoClick && (
          <Tooltip title="Model Information">
            <IconButton
              size="small"
              onClick={onInfoClick}
              sx={{
                width: 28,
                height: 28,
                color: 'text.secondary',
                '&:hover': {
                  bgcolor: theme.palette.mode === 'dark' 
                    ? 'rgba(255, 255, 255, 0.08)' 
                    : 'rgba(0, 0, 0, 0.04)'
                }
              }}
            >
              <InfoOutlinedIcon sx={{ fontSize: 18 }} />
            </IconButton>
          </Tooltip>
        )}
      </Box>

      {/* Clear Chat Button */}
      {showClearButton && (
        <Button
          size="small"
          variant="text"
          color="inherit"
          onClick={onClearChat}
          disabled={isClearDisabled}
          sx={{ flexShrink: 0, color: 'text.secondary' }}
        >
          Clear Chat
        </Button>
      )}
    </Box>
  );
}

