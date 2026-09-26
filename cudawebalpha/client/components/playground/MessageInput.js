'use client';

import React, { useState, useRef, useEffect } from 'react';
import {
  Box,
  TextField,
  Button,
  IconButton,
  Badge,
  Tooltip,
  Typography,
  Paper
} from '@mui/material';
import SendIcon from '@mui/icons-material/Send';
import ImageIcon from '@mui/icons-material/Image';
import CancelIcon from '@mui/icons-material/Cancel';
import AttachFileIcon from '@mui/icons-material/AttachFile';
import StopIcon from '@mui/icons-material/Stop';
import { useTheme, alpha } from '@mui/material/styles';
import { playgroundStyles } from '@/styles/playground';
import { useTranslation } from 'react-i18next';

const MessageInput = ({
  userInput,
  handleInputChange,
  handleSendMessage,
  handleStopGeneration,
  loading,
  selectedModels,
  uploadedImage,
  handleImageUpload,
  handleRemoveImage,
  availableModels,
  isStreaming
}) => {
  const theme = useTheme();
  const styles = playgroundStyles(theme);
  const { t } = useTranslation();
  const textareaRef = useRef(null);
  const [charCount, setCharCount] = useState(0);
  const maxChars = 10000;

  const isDisabled = Object.values(loading).some(value => value) || selectedModels.length === 0;
  const isSendDisabled = isDisabled || (!userInput.trim() && !uploadedImage);
  const showStopButton = isStreaming && handleStopGeneration;

  // Check if any selected model supports vision
  const hasVisionModel = selectedModels.some(modelId => {
    const model = availableModels.find(m => m.id === modelId);
    return model && model.type === 'vision';
  });

  // Auto-resize textarea
  useEffect(() => {
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto';
      textareaRef.current.style.height = `${Math.min(textareaRef.current.scrollHeight, 200)}px`;
    }
  }, [userInput]);

  // Update character count
  useEffect(() => {
    setCharCount(userInput.length);
  }, [userInput]);

  const handleKeyPress = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (!isSendDisabled) {
        handleSendMessage();
      }
    }
  };

  return (
    <Box sx={styles.inputContainer}>
      {/* Image preview */}
      {uploadedImage && (
        <Box sx={styles.imagePreview}>
          <Paper
            elevation={0}
            sx={{
              position: 'relative',
              width: 120,
              height: 120,
              borderRadius: 2,
              overflow: 'hidden',
              border: `1px solid ${theme.palette.divider}`,
              bgcolor: theme.palette.mode === 'dark'
                ? alpha(theme.palette.background.paper, 0.5)
                : alpha(theme.palette.background.paper, 0.8)
            }}
          >
            <img
              src={uploadedImage}
              alt="Uploaded"
              style={{
                width: '100%',
                height: '100%',
                objectFit: 'cover'
              }}
            />
            <IconButton
              size="small"
              onClick={handleRemoveImage}
              sx={{
                position: 'absolute',
                top: 4,
                right: 4,
                bgcolor: alpha(theme.palette.error.main, 0.9),
                color: 'white',
                '&:hover': {
                  bgcolor: theme.palette.error.main
                },
                width: 24,
                height: 24
              }}
            >
              <CancelIcon fontSize="small" />
            </IconButton>
          </Paper>
        </Box>
      )}

      {/* Input wrapper */}
      <Box sx={styles.inputWrapper}>
        {/* Image upload button (only show if vision model is selected) */}
        {hasVisionModel && (
          <Tooltip title={t('playground.uploadImage', 'Upload image')} arrow>
            <span>
              <IconButton
                color="primary"
                component="label"
                disabled={isDisabled}
                size="small"
                sx={{
                  flexShrink: 0,
                  '&:hover': {
                    bgcolor: alpha(theme.palette.primary.main, 0.1)
                  }
                }}
              >
                <input
                  hidden
                  accept="image/*"
                  type="file"
                  onChange={handleImageUpload}
                />
                <ImageIcon fontSize="small" />
              </IconButton>
            </span>
          </Tooltip>
        )}

        {/* Text input */}
        <TextField
          inputRef={textareaRef}
          fullWidth
          variant="standard"
          placeholder={
            selectedModels.length === 0
              ? t('playground.selectModelFirst', 'Select a model first')
              : (() => {
                  const model = availableModels.find(m => m.id === selectedModels[0]);
                  const modelName = model?.modelName || model?.id || 'model';
                  return `Message ${modelName}...`;
                })()
          }
          value={userInput}
          onChange={(e) => {
            if (e.target.value.length <= maxChars) {
              handleInputChange(e);
            }
          }}
          disabled={isDisabled}
          onKeyPress={handleKeyPress}
          multiline
          maxRows={4}
          sx={styles.inputField}
          InputProps={{
            disableUnderline: true,
            sx: {
              fontSize: '0.9375rem',
              lineHeight: 1.5,
              py: 0.75
            }
          }}
        />

        {/* Stop or Send button */}
        {showStopButton ? (
          <Tooltip title={t('playground.stopGeneration', 'Stop generation')} arrow>
            <span>
              <Button
                variant="contained"
                color="error"
                endIcon={<StopIcon />}
                onClick={handleStopGeneration}
                sx={{
                  ...styles.sendButton,
                  flexShrink: 0,
                  minWidth: 'auto',
                  px: 2,
                  '& .MuiButton-endIcon': {
                    marginLeft: 0.5
                  }
                }}
              >
                {t('playground.stop', 'Stop')}
              </Button>
            </span>
          </Tooltip>
        ) : (
          <Tooltip
            title={
              isSendDisabled
                ? selectedModels.length === 0
                  ? t('playground.selectModelFirst', 'Select a model first')
                  : t('playground.typeMessage', 'Type a message')
                : t('playground.sendMessage', 'Send message (Enter)')
            }
            arrow
          >
            <span>
              <Button
                variant="contained"
                color="primary"
                endIcon={<SendIcon />}
                onClick={handleSendMessage}
                disabled={isSendDisabled}
                sx={{
                  ...styles.sendButton,
                  flexShrink: 0,
                  minWidth: 'auto',
                  px: 2,
                  '& .MuiButton-endIcon': {
                    marginLeft: 0.5
                  }
                }}
              >
                {t('playground.send', 'Send')}
              </Button>
            </span>
          </Tooltip>
        )}
      </Box>
    </Box>
  );
};

export default MessageInput;
