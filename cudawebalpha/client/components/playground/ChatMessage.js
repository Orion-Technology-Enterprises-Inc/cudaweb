'use client';

import { Alert, Avatar, Box, Paper, Typography, alpha, useTheme } from '@mui/material';
import React, { useState } from 'react';

import AutoFixHighIcon from '@mui/icons-material/AutoFixHigh';
import CodeBlock from './CodeBlock';
import ExpandLessIcon from '@mui/icons-material/ExpandLess';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import MessageActions from './MessageActions';
import MessageTimestamp from './MessageTimestamp';
import PersonIcon from '@mui/icons-material/Person';
import PsychologyIcon from '@mui/icons-material/Psychology';
import ReactMarkdown from 'react-markdown';
import SmartToyIcon from '@mui/icons-material/SmartToy';
import { playgroundStyles } from '@/styles/playground';
import { useTranslation } from 'react-i18next';

/**
 * ChatMessage component - Modern & Sleek Design
 */
export default function ChatMessage({ message, modelName, onRegenerate, onDelete }) {
  const theme = useTheme();
  const { t } = useTranslation();
  const styles = playgroundStyles(theme);
  const [showThinking, setShowThinking] = useState(message.showThinking || false);
  const [showActions, setShowActions] = useState(false);

  const hasThinking = message.thinking && message.thinking.trim().length > 0;
  const timestamp = message.timestamp || new Date().toISOString();

  // Markdown component overrides for proper formatting (shared by string and array content)
  const markdownComponents = {
        p: ({ children }) => (
          <Typography 
            variant="body1" 
            sx={{ 
              mb: 1.5, 
              fontSize: '0.9375rem',
              lineHeight: 1.7,
              '&:last-child': { mb: 0 } 
            }}
          >
            {children}
          </Typography>
        ),
        h1: ({ children }) => (
          <Typography variant="h5" sx={{ mt: 2, mb: 1, fontWeight: 600 }}>
            {children}
          </Typography>
        ),
        h2: ({ children }) => (
          <Typography variant="h6" sx={{ mt: 2, mb: 1, fontWeight: 600 }}>
            {children}
          </Typography>
        ),
        h3: ({ children }) => (
          <Typography variant="subtitle1" sx={{ mt: 1.5, mb: 1, fontWeight: 600 }}>
            {children}
          </Typography>
        ),
        ul: ({ children }) => (
          <Box component="ul" sx={{ pl: 2.5, mb: 1.5, mt: 0.5, '& li': { mb: 0.5 } }}>
            {children}
          </Box>
        ),
        ol: ({ children }) => (
          <Box component="ol" sx={{ pl: 2.5, mb: 1.5, mt: 0.5, '& li': { mb: 0.5 } }}>
            {children}
          </Box>
        ),
        li: ({ children }) => (
          <Typography component="li" sx={{ fontSize: '0.9375rem', lineHeight: 1.6 }}>
            {children}
          </Typography>
        ),
        strong: ({ children }) => (
          <Box component="strong" sx={{ fontWeight: 600 }}>
            {children}
          </Box>
        ),
        em: ({ children }) => (
          <Box component="em" sx={{ fontStyle: 'italic' }}>
            {children}
          </Box>
        ),
        blockquote: ({ children }) => (
          <Box 
            sx={{ 
              borderLeft: `3px solid ${theme.palette.primary.main}`,
              pl: 2,
              py: 0.5,
              my: 1.5,
              bgcolor: theme.palette.mode === 'dark' 
                ? 'rgba(255, 255, 255, 0.05)' 
                : 'rgba(0, 0, 0, 0.03)',
              borderRadius: '0 4px 4px 0'
            }}
          >
            {children}
          </Box>
        ),
        code: ({ inline, children, className }) => {
          if (inline) {
            return (
              <Box
                component="code"
                sx={{
                  fontFamily: 'monospace',
                  fontSize: '0.875em',
                  bgcolor: theme.palette.mode === 'dark'
                    ? 'rgba(255, 255, 255, 0.15)'
                    : 'rgba(0, 0, 0, 0.1)',
                  px: 0.5,
                  py: 0.25,
                  borderRadius: 0.25
                }}
              >
                {children}
              </Box>
            );
          }
          return null;
        },
        hr: () => (
          <Box 
            component="hr" 
            sx={{ 
              border: 'none', 
              borderTop: `1px solid ${theme.palette.divider}`,
              my: 2 
            }} 
          />
        )
  };

  // Treat code block as prose/markdown when language is text, markdown, or empty (e.g. model wrapped whole reply in ```)
  const isProseCodeBlock = (lang) => {
    if (!lang) return true;
    const l = (lang || '').toLowerCase();
    return l === 'text' || l === 'markdown' || l === 'md';
  };

  const renderContent = (content) => {
    if (typeof content === 'string') {
      // Check if content contains code blocks
      const codeBlockRegex = /```(\w+)?\n([\s\S]*?)```/g;
      const parts = [];
      let lastIndex = 0;
      let match;

      while ((match = codeBlockRegex.exec(content)) !== null) {
        // Add text before code block
        if (match.index > lastIndex) {
          const textBefore = content.substring(lastIndex, match.index);
          if (textBefore.trim()) {
            parts.push({ type: 'markdown', content: textBefore });
          }
        }
        const lang = match[1] || '';
        parts.push({
          type: 'code',
          language: lang || 'javascript',
          code: match[2],
          treatAsMarkdown: isProseCodeBlock(lang)
        });
        lastIndex = match.index + match[0].length;
      }

      // Add remaining text
      if (lastIndex < content.length) {
        const remainingText = content.substring(lastIndex);
        if (remainingText.trim()) {
          parts.push({ type: 'markdown', content: remainingText });
        }
      }

      // If no code blocks found, render as markdown
      if (parts.length === 0) {
        return (
          <Box sx={styles.messageContent}>
            <ReactMarkdown components={markdownComponents}>
              {content}
            </ReactMarkdown>
          </Box>
        );
      }

      // Render parts with code blocks (or markdown when block is prose)
      return (
        <Box sx={styles.messageContent}>
          {parts.map((part, index) => {
            if (part.type === 'code') {
              if (part.treatAsMarkdown) {
                return (
                  <ReactMarkdown key={index} components={markdownComponents}>
                    {part.code}
                  </ReactMarkdown>
                );
              }
              return <CodeBlock key={index} code={part.code} language={part.language} />;
            } else {
              return (
                <ReactMarkdown
                  key={index}
                  components={markdownComponents}
                >
                  {part.content}
                </ReactMarkdown>
              );
            }
          })}
        </Box>
      );
    } else if (Array.isArray(content)) {
      // Handle array content (for vision models)
      return (
        <Box sx={styles.messageContent}>
          {content.map((item, i) => {
            if (item.type === 'text') {
              return (
                <ReactMarkdown 
                  key={i} 
                  components={markdownComponents}
                >
                  {item.text}
                </ReactMarkdown>
              );
            } else if (item.type === 'image_url') {
              return (
                <Box key={i} sx={{ mt: 1, mb: 1, borderRadius: 1, overflow: 'hidden' }}>
                  <img
                    src={item.image_url.url}
                    alt="Uploaded image"
                    style={{
                      maxWidth: '100%',
                      maxHeight: '400px',
                      borderRadius: '8px',
                      objectFit: 'contain'
                    }}
                  />
                </Box>
              );
            }
            return null;
          })}
        </Box>
      );
    }
    return null;
  };

  // User message - Right aligned
  if (message.role === 'user') {
    return (
      <Box
        sx={{
          display: 'flex',
          justifyContent: 'flex-end',
          alignItems: 'flex-start',
          gap: 0.75,
          mb: 2.5,
          position: 'relative'
        }}
        onMouseEnter={() => setShowActions(true)}
        onMouseLeave={() => setShowActions(false)}
      >
        {showActions && (
          <Box sx={{ position: 'absolute', top: -8, right: 48, zIndex: 10 }}>
            <MessageActions
              message={message}
              showDelete={true}
              onDelete={onDelete}
                        />
                      </Box>
        )}
        <Box sx={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', maxWidth: '75%' }}>
          <Box sx={{ display: 'flex', alignItems: 'flex-end', gap: 0.75 }}>
            <Paper elevation={0} sx={styles.userMessageBubble}>
              {renderContent(message.content)}
              {message.isStreaming && (
                <Box
                  component="span"
                  sx={{
                    display: 'inline-block',
                    width: 2,
                    height: 14,
                    bgcolor: 'white',
                    ml: 0.5,
                    animation: 'blink 1s infinite',
                    '@keyframes blink': {
                      '0%, 50%': { opacity: 1 },
                      '51%, 100%': { opacity: 0 }
                    }
                  }}
                />
          )}
        </Paper>
            <Avatar sx={{ ...styles.avatar, ...styles.avatarUser }}>
              <PersonIcon sx={{ fontSize: '1rem' }} />
            </Avatar>
          </Box>
          <Box sx={{ mt: 0.5, pr: 3.5 }}>
            <MessageTimestamp timestamp={timestamp} />
          </Box>
        </Box>
      </Box>
    );
  }

  // Assistant message - Left aligned
  if (message.role === 'assistant') {
    return (
      <Box
        sx={{
          display: 'flex',
          justifyContent: 'flex-start',
          alignItems: 'flex-start',
          gap: 0.75,
          mb: 2.5,
          position: 'relative'
        }}
        onMouseEnter={() => setShowActions(true)}
        onMouseLeave={() => setShowActions(false)}
      >
        <Box sx={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', maxWidth: '75%' }}>
          <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 0.75 }}>
            <Avatar sx={{ ...styles.avatar, ...styles.avatarAssistant }}>
              <SmartToyIcon sx={{ fontSize: '1rem' }} />
            </Avatar>
            <Paper 
              elevation={0} 
              sx={{
                ...styles.assistantMessageBubble,
                ...(message.isStreaming && {
                  position: 'relative',
                  overflow: 'hidden',
                  '&::after': {
                    content: '""',
                    position: 'absolute',
                    top: 0,
                    left: 0,
                    right: 0,
                    height: '2px',
                    background: `linear-gradient(90deg, transparent, ${theme.palette.primary.main}, transparent)`,
                    animation: 'streaming-bar 1.5s infinite',
                    '@keyframes streaming-bar': {
                      '0%': { transform: 'translateX(-100%)' },
                      '100%': { transform: 'translateX(100%)' }
                    }
                  }
                })
              }}
            >
              {modelName && (
                <Typography 
                  variant="caption" 
          sx={{
                    display: 'block', 
                    mb: 0.5,
                    fontSize: '0.75rem',
                    opacity: 0.7,
                    fontWeight: 500
                  }}
                >
              {modelName}
            </Typography>
          )}

              {/* Reasoning process */}
          {hasThinking && (
                <Box sx={{ mb: 1.5 }}>
              <Box
                sx={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  mb: 1,
                      pb: 0.75,
                      borderBottom: `1px solid ${alpha(theme.palette.divider, 0.5)}`
                }}
              >
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
                  {message.isStreaming ? (
                    <AutoFixHighIcon
                      fontSize="small"
                      sx={{
                            color: theme.palette.primary.main,
                        animation: 'thinking-pulse 1.5s infinite',
                        '@keyframes thinking-pulse': {
                          '0%': { opacity: 0.4 },
                          '50%': { opacity: 1 },
                          '100%': { opacity: 0.4 }
                        }
                      }}
                    />
                  ) : (
                        <PsychologyIcon fontSize="small" sx={{ color: theme.palette.primary.main }} />
                  )}
                      <Typography variant="caption" sx={{ color: theme.palette.primary.main, fontWeight: 600, fontSize: '0.75rem' }}>
                        {t('playground.reasoningProcess', 'Reasoning Process')}
                  </Typography>
                </Box>
                    <Box
                      component="button"
                      onClick={() => setShowThinking(!showThinking)}
                      sx={{
                        border: 'none',
                        background: 'none',
                        cursor: 'pointer',
                        color: 'text.secondary',
                        p: 0.25,
                        display: 'flex',
                        alignItems: 'center',
                        '&:hover': {
                          color: 'text.primary'
                        }
                      }}
                    >
                  {showThinking ? <ExpandLessIcon fontSize="small" /> : <ExpandMoreIcon fontSize="small" />}
                    </Box>
              </Box>

                  {showThinking && (
                <Box
                  sx={{
                    p: 1,
                        bgcolor: theme.palette.mode === 'dark' ? 'rgba(0,0,0,0.3)' : 'rgba(0,0,0,0.05)',
                    borderRadius: 1,
                    fontFamily: 'monospace',
                        fontSize: '0.8125rem',
                        maxHeight: '200px',
                        overflowY: 'auto'
                  }}
                >
                      <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap', color: 'text.secondary' }}>
                    {message.thinking}
                  </Typography>
                    </Box>
                  )}
            </Box>
          )}

              {/* Message content */}
              {message.isStreaming && !message.content && (
                // Waiting for first token - shimmer effect
                <Box
                  sx={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 1,
                    py: 0.5
                  }}
                >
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
                          animation: 'streaming-dot 1.2s infinite ease-in-out',
                          animationDelay: `${i * 0.15}s`,
                          '@keyframes streaming-dot': {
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
                      animation: 'fade-pulse 1.5s infinite',
                      '@keyframes fade-pulse': {
                        '0%, 100%': { opacity: 0.5 },
                        '50%': { opacity: 1 }
                      }
                    }}
                  >
                    {t('playground.generating', 'Generating...')}
                  </Typography>
                </Box>
              )}
              {renderContent(message.content)}
              {message.isStreaming && message.content && (
                // Streaming cursor - more visible pulsing cursor
                <Box
                  component="span"
                  sx={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    verticalAlign: 'middle',
                    ml: 0.5
                  }}
                >
                  <Box
                    sx={{
                      width: 8,
                      height: 18,
                      bgcolor: theme.palette.primary.main,
                      borderRadius: 0.5,
                      animation: 'cursor-blink 0.8s infinite',
                      boxShadow: `0 0 8px ${alpha(theme.palette.primary.main, 0.6)}`,
                      '@keyframes cursor-blink': {
                        '0%, 100%': { 
                          opacity: 1,
                          transform: 'scaleY(1)'
                        },
                        '50%': { 
                          opacity: 0.3,
                          transform: 'scaleY(0.8)'
                        }
                      }
                    }}
                  />
                </Box>
              )}
            </Paper>
            {showActions && (
              <Box sx={{ position: 'absolute', top: -8, left: 40, zIndex: 10 }}>
                <MessageActions
                  message={message}
                  showRegenerate={true}
                  onRegenerate={onRegenerate}
                />
              </Box>
            )}
          </Box>
          <Box sx={{ mt: 0.5, pl: 3.5 }}>
            <MessageTimestamp timestamp={timestamp} />
          </Box>
        </Box>
      </Box>
    );
  }

  // Error message
  if (message.role === 'error') {
    return (
      <Box sx={{ display: 'flex', justifyContent: 'flex-start', mb: 2.5 }}>
        <Alert
          severity="error"
        sx={{
            maxWidth: '75%',
            borderRadius: 2,
            '& .MuiAlert-message': {
              width: '100%'
            }
          }}
        >
          {modelName && (
            <Typography variant="caption" sx={{ display: 'block', mb: 0.5, fontWeight: 600 }}>
              {modelName}
            </Typography>
          )}
          <Typography variant="body2">{message.content}</Typography>
        </Alert>
      </Box>
    );
  }

  return null;
}
