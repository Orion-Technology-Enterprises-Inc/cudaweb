'use client';

import React from 'react';
import { Box, Paper, Typography, Avatar } from '@mui/material';
import { useTheme, alpha } from '@mui/material/styles';
import SmartToyIcon from '@mui/icons-material/SmartToy';
import AutoAwesomeIcon from '@mui/icons-material/AutoAwesome';

/**
 * TypingIndicator component
 * Shows animated indicator while waiting for AI response
 */
export default function TypingIndicator({ modelName }) {
  const theme = useTheme();

  return (
    <Box
      sx={{
        display: 'flex',
        justifyContent: 'flex-start',
        alignItems: 'flex-start',
        gap: 0.75,
        mb: 2.5
      }}
    >
      <Box sx={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', maxWidth: '75%' }}>
        <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 0.75 }}>
          <Avatar 
            sx={{ 
              width: 28, 
              height: 28, 
              bgcolor: alpha(theme.palette.primary.main, 0.15),
              color: theme.palette.primary.main
            }}
          >
            <SmartToyIcon sx={{ fontSize: '1rem' }} />
          </Avatar>
          <Paper
            elevation={0}
            sx={{
              p: 1.5,
              px: 2,
              bgcolor: theme.palette.mode === 'dark' 
                ? alpha(theme.palette.background.paper, 0.6)
                : theme.palette.grey[100],
              borderRadius: 2,
              borderTopLeftRadius: 4,
              position: 'relative',
              overflow: 'hidden',
              minWidth: 120,
              // Shimmer effect
              '&::before': {
                content: '""',
                position: 'absolute',
                top: 0,
                left: '-100%',
                width: '100%',
                height: '100%',
                background: `linear-gradient(90deg, transparent, ${alpha(theme.palette.primary.main, 0.1)}, transparent)`,
                animation: 'shimmer 1.5s infinite',
                '@keyframes shimmer': {
                  '0%': { left: '-100%' },
                  '100%': { left: '100%' }
                }
              }
            }}
          >
            {modelName && (
              <Typography 
                variant="caption" 
                sx={{
                  display: 'block', 
                  mb: 0.75,
                  fontSize: '0.75rem',
                  opacity: 0.7,
                  fontWeight: 500
                }}
              >
                {modelName}
              </Typography>
            )}
            <Box
              sx={{
                display: 'flex',
                alignItems: 'center',
                gap: 1
              }}
            >
              <AutoAwesomeIcon 
                sx={{ 
                  fontSize: 16, 
                  color: theme.palette.primary.main,
                  animation: 'sparkle 1s infinite',
                  '@keyframes sparkle': {
                    '0%, 100%': { 
                      transform: 'scale(1) rotate(0deg)',
                      opacity: 0.7 
                    },
                    '50%': { 
                      transform: 'scale(1.2) rotate(15deg)',
                      opacity: 1 
                    }
                  }
                }} 
              />
              <Box
                sx={{
                  display: 'flex',
                  gap: 0.5,
                  alignItems: 'center'
                }}
              >
                {[0, 1, 2].map((i) => (
                  <Box
                    key={i}
                    sx={{
                      width: 6,
                      height: 6,
                      borderRadius: '50%',
                      bgcolor: theme.palette.primary.main,
                      animation: 'typing-dot 1.2s infinite ease-in-out',
                      animationDelay: `${i * 0.15}s`,
                      '@keyframes typing-dot': {
                        '0%, 80%, 100%': {
                          transform: 'scale(0.6)',
                          opacity: 0.4
                        },
                        '40%': {
                          transform: 'scale(1)',
                          opacity: 1
                        }
                      }
                    }}
                  />
                ))}
              </Box>
              <Typography 
                variant="caption" 
                sx={{ 
                  color: 'text.secondary',
                  fontStyle: 'italic',
                  ml: 0.5
                }}
              >
                Thinking...
              </Typography>
            </Box>
          </Paper>
        </Box>
      </Box>
    </Box>
  );
}




