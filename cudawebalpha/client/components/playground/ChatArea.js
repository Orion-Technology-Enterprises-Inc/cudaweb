'use client';

import React, { useRef, useEffect, useState } from 'react';
import { Box, Typography, Paper, Grid, IconButton, Fade } from '@mui/material';
import { useTheme } from '@mui/material/styles';
import ChatBubbleOutlineIcon from '@mui/icons-material/ChatBubbleOutline';
import KeyboardArrowDownIcon from '@mui/icons-material/KeyboardArrowDown';
import ChatMessage from './ChatMessage';
import TypingIndicator from './TypingIndicator';
import { playgroundStyles } from '@/styles/playground';
import { useTranslation } from 'react-i18next';

const ChatArea = ({ selectedModels, conversations, loading, getModelName }) => {
  const theme = useTheme();
  const styles = playgroundStyles(theme);
  const { t } = useTranslation();

  // Refs for each model's chat container
  const chatContainerRefs = {
    model1: useRef(null),
    model2: useRef(null),
    model3: useRef(null)
  };

  // State for scroll-to-bottom buttons
  const [showScrollButtons, setShowScrollButtons] = useState({});

  // Auto-scroll to bottom when new messages arrive or during streaming
  useEffect(() => {
    Object.entries(chatContainerRefs).forEach(([key, ref]) => {
      if (ref.current) {
        const container = ref.current;
        const isNearBottom = container.scrollHeight - container.scrollTop - container.clientHeight < 150;
        
        // Check if any model is currently streaming
        const modelIndex = parseInt(key.replace('model', '')) - 1;
        const modelId = selectedModels[modelIndex];
        const modelConversation = conversations[modelId] || [];
        const lastMessage = modelConversation[modelConversation.length - 1];
        const isStreaming = lastMessage?.isStreaming;
        
        // Always scroll during streaming, or if near bottom
        if (isStreaming || isNearBottom) {
          // Use smooth scroll for better UX, but immediate for streaming
          if (isStreaming) {
            container.scrollTop = container.scrollHeight;
          } else {
            container.scrollTo({
              top: container.scrollHeight,
              behavior: 'smooth'
            });
          }
        }
      }
    });
  }, [conversations, selectedModels]);

  // Check scroll position to show/hide scroll-to-bottom button
  useEffect(() => {
    const handleScroll = (refKey, ref) => {
      if (!ref.current) return;
      const container = ref.current;
      const isNearBottom = container.scrollHeight - container.scrollTop - container.clientHeight < 100;
      setShowScrollButtons(prev => ({ ...prev, [refKey]: !isNearBottom }));
    };

    Object.entries(chatContainerRefs).forEach(([key, ref]) => {
      if (ref.current) {
        ref.current.addEventListener('scroll', () => handleScroll(key, ref));
        // Initial check
        handleScroll(key, ref);
      }
    });

    return () => {
      Object.entries(chatContainerRefs).forEach(([key, ref]) => {
        if (ref.current) {
          ref.current.removeEventListener('scroll', () => handleScroll(key, ref));
        }
      });
    };
  }, [selectedModels, conversations]);

  const scrollToBottom = (refKey) => {
    const ref = chatContainerRefs[refKey];
    if (ref?.current) {
      ref.current.scrollTo({
        top: ref.current.scrollHeight,
        behavior: 'smooth'
      });
    }
  };

  if (selectedModels.length === 0) {
    return (
      <Box sx={styles.emptyStateBox}>
        <ChatBubbleOutlineIcon
          sx={{
            fontSize: 64,
            color: 'text.secondary',
            opacity: 0.5,
            mb: 2
          }}
        />
        <Typography variant="h6" color="text.secondary" fontWeight={500}>
          {t('playground.selectModelFirst', 'Select a model to start chatting')}
        </Typography>
        <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
          {t('playground.selectModelHint', 'Choose one or more models from the dropdown above')}
        </Typography>
      </Box>
    );
  }

  return (
    <Grid container spacing={2} sx={styles.chatContainer}>
      {selectedModels.map((modelId, index) => {
        const modelConversation = conversations[modelId] || [];
        const isLoading = loading[modelId];
        const refKey = `model${index + 1}`;
        const modelName = getModelName(modelId);

        return (
          <Grid
            item
            xs={12}
            md={selectedModels.length > 1 ? 12 / selectedModels.length : 12}
            key={modelId}
            sx={{
              height: '100%',
              display: 'flex',
              flexDirection: 'column',
              minHeight: 0
            }}
          >
            <Paper
              elevation={0}
              sx={{
                ...styles.modelPaper,
                position: 'relative'
              }}
            >
              <Box sx={styles.modelHeader}>
                <Typography variant="subtitle2" fontWeight={600}>
                  {modelName}
                </Typography>
                {isLoading && (
                  <Box
                    sx={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 0.5,
                      ml: 1
                    }}
                  >
                    <Box
                      sx={{
                        width: 6,
                        height: 6,
                        borderRadius: '50%',
                        bgcolor: 'currentColor',
                        animation: 'pulse 1.5s infinite',
                        '@keyframes pulse': {
                          '0%, 100%': { opacity: 1 },
                          '50%': { opacity: 0.5 }
                        }
                      }}
                    />
                  </Box>
                )}
              </Box>

              <Box
                ref={chatContainerRefs[refKey]}
                sx={styles.modelChatBox}
              >
                {modelConversation.length === 0 ? (
                  <Box
                    sx={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      height: '100%',
                      width: '100%'
                    }}
                  >
                    <Box
                      sx={{
                        bgcolor: theme.palette.background.default,
                        border: `1px solid ${theme.palette.divider}`,
                        borderRadius: 2,
                        p: 3,
                        maxWidth: 500,
                        textAlign: 'center'
                      }}
                    >
                      <Typography
                        variant="body1"
                        fontWeight={600}
                        color="text.primary"
                        sx={{
                          mb: 1
                        }}
                      >
                        Session Initialized
                      </Typography>
                      <Typography
                        variant="body2"
                        color="text.secondary"
                        sx={{ fontSize: '0.875rem' }}
                      >
                        Ask {modelName} anything to see how it performs with your fine-tuning data.
                      </Typography>
                    </Box>
                  </Box>
                ) : (
                  <>
                    {modelConversation.map((message, msgIndex) => (
                      <ChatMessage
                        key={msgIndex}
                        message={{
                          ...message,
                          timestamp: message.timestamp || new Date().toISOString()
                        }}
                        modelName={message.role === 'assistant' ? modelName : null}
                      />
                    ))}
                    {/* Only show TypingIndicator if loading AND no message is currently streaming */}
                    {isLoading && !modelConversation.some(msg => msg.isStreaming) && (
                      <TypingIndicator modelName={modelName} />
                    )}
                  </>
                )}
              </Box>

              {/* Scroll to bottom button */}
              {showScrollButtons[refKey] && (
                <Fade in={showScrollButtons[refKey]}>
                  <IconButton
                    onClick={() => scrollToBottom(refKey)}
                    sx={{
                      position: 'absolute',
                      bottom: 16,
                      right: 16,
                      zIndex: 10,
                      bgcolor: theme.palette.background.paper,
                      border: `1px solid ${theme.palette.divider}`,
                      boxShadow: theme.shadows[4],
                      '&:hover': {
                        bgcolor: theme.palette.action.hover
                      }
                    }}
                  >
                    <KeyboardArrowDownIcon />
                  </IconButton>
                </Fade>
              )}
            </Paper>
          </Grid>
        );
      })}
    </Grid>
  );
};

export default ChatArea;
