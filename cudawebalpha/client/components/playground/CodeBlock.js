'use client';

import React, { useState } from 'react';
import { Box, IconButton, Tooltip, Typography, Paper } from '@mui/material';
import ContentCopyIcon from '@mui/icons-material/ContentCopy';
import CheckIcon from '@mui/icons-material/Check';
import { Prism as SyntaxHighlighter } from 'react-syntax-highlighter';
import { vscDarkPlus } from 'react-syntax-highlighter/dist/esm/styles/prism';
import { oneLight } from 'react-syntax-highlighter/dist/esm/styles/prism';
import { useTheme } from '@mui/material/styles';
import { useTranslation } from 'react-i18next';

/**
 * CodeBlock component
 * Displays code with syntax highlighting and copy functionality
 */
export default function CodeBlock({ code, language = 'javascript' }) {
  const theme = useTheme();
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch (err) {
      console.error('Failed to copy code:', err);
    }
  };

  const style = theme.palette.mode === 'dark' ? vscDarkPlus : oneLight;

  return (
    <Paper
      elevation={0}
      sx={{
        position: 'relative',
        my: 1,
        borderRadius: 1,
        overflow: 'hidden',
        border: `1px solid ${theme.palette.divider}`,
        bgcolor: theme.palette.mode === 'dark' 
          ? 'rgba(30, 30, 30, 0.8)' 
          : 'rgba(250, 250, 250, 0.8)'
      }}
    >
      <Box
        sx={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          px: 1.5,
          py: 0.5,
          bgcolor: theme.palette.mode === 'dark' 
            ? 'rgba(0, 0, 0, 0.3)' 
            : 'rgba(0, 0, 0, 0.05)',
          borderBottom: `1px solid ${theme.palette.divider}`
        }}
      >
        <Typography variant="caption" color="text.secondary" sx={{ fontSize: '0.7rem' }}>
          {language}
        </Typography>
        <Tooltip title={copied ? t('playground.copied', 'Copied!') : t('playground.copyCode', 'Copy code')} arrow>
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
            {copied ? (
              <CheckIcon fontSize="small" sx={{ color: 'success.main' }} />
            ) : (
              <ContentCopyIcon fontSize="small" />
            )}
          </IconButton>
        </Tooltip>
      </Box>
      <Box
        sx={{
          '& pre': {
            margin: 0,
            padding: '12px !important',
            fontSize: '0.875rem',
            lineHeight: 1.6,
            overflowX: 'auto'
          }
        }}
      >
        <SyntaxHighlighter
          language={language}
          style={style}
          customStyle={{
            margin: 0,
            padding: 0,
            background: 'transparent'
          }}
        >
          {code}
        </SyntaxHighlighter>
      </Box>
    </Paper>
  );
}

