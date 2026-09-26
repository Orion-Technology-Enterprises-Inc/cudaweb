'use client';

import React, { useState } from 'react';
import { IconButton, Tooltip, Box } from '@mui/material';
import ContentCopyIcon from '@mui/icons-material/ContentCopy';
import RefreshIcon from '@mui/icons-material/Refresh';
import DeleteIcon from '@mui/icons-material/Delete';
import CheckIcon from '@mui/icons-material/Check';
import { useTranslation } from 'react-i18next';

/**
 * MessageActions component
 * Provides action buttons for messages (copy, regenerate, delete)
 */
export default function MessageActions({
  message,
  onCopy,
  onRegenerate,
  onDelete,
  showRegenerate = false,
  showDelete = false
}) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    const textToCopy = typeof message.content === 'string' 
      ? message.content 
      : JSON.stringify(message.content);
    
    try {
      await navigator.clipboard.writeText(textToCopy);
      setCopied(true);
      if (onCopy) onCopy();
      setTimeout(() => setCopied(false), 2000);
    } catch (err) {
      console.error('Failed to copy:', err);
    }
  };

  return (
    <Box
      sx={{
        display: 'flex',
        gap: 0.5,
        opacity: 0,
        transition: 'opacity 0.2s ease',
        '&:hover': {
          opacity: 1
        }
      }}
    >
      <Tooltip title={copied ? t('playground.copied', 'Copied!') : t('playground.copy', 'Copy')} arrow>
        <IconButton
          size="small"
          onClick={handleCopy}
          sx={{
            color: 'text.secondary',
            '&:hover': {
              bgcolor: 'action.hover',
              color: 'text.primary'
            }
          }}
        >
          {copied ? <CheckIcon fontSize="small" /> : <ContentCopyIcon fontSize="small" />}
        </IconButton>
      </Tooltip>

      {showRegenerate && onRegenerate && (
        <Tooltip title={t('playground.regenerate', 'Regenerate')} arrow>
          <IconButton
            size="small"
            onClick={onRegenerate}
            sx={{
              color: 'text.secondary',
              '&:hover': {
                bgcolor: 'action.hover',
                color: 'primary.main'
              }
            }}
          >
            <RefreshIcon fontSize="small" />
          </IconButton>
        </Tooltip>
      )}

      {showDelete && onDelete && (
        <Tooltip title={t('playground.delete', 'Delete')} arrow>
          <IconButton
            size="small"
            onClick={onDelete}
            sx={{
              color: 'text.secondary',
              '&:hover': {
                bgcolor: 'action.hover',
                color: 'error.main'
              }
            }}
          >
            <DeleteIcon fontSize="small" />
          </IconButton>
        </Tooltip>
      )}
    </Box>
  );
}




