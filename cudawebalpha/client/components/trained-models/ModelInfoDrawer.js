'use client';

import {
  Box,
  Drawer,
  IconButton,
  List,
  ListItem,
  ListItemText,
  Typography,
  useTheme
} from '@mui/material';

import CloseIcon from '@mui/icons-material/Close';
import React from 'react';

const formatFileSize = (bytes) => {
  if (bytes == null || bytes === 0) return '—';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(k)), sizes.length - 1);
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(1))} ${sizes[i]}`;
};

const formatDate = (dateString) => {
  if (!dateString) return '—';
  try {
    return new Date(dateString).toLocaleString();
  } catch {
    return '—';
  }
};

const truncatePath = (pathStr, maxLen = 50) => {
  if (!pathStr) return '—';
  if (pathStr.length <= maxLen) return pathStr;
  return `…${pathStr.slice(-maxLen + 1)}`;
};

/**
 * Drawer showing model details: name, base model, task ID, dates, size, quantization, GGUF path.
 * @param {boolean} open
 * @param {Function} onClose
 * @param {Object} model - Selected model (from availableModels: modelName, baseModel, taskId, createdAt, updatedAt, fileSize, quantization, ggufPath)
 */
export default function ModelInfoDrawer({ open, onClose, model }) {
  const theme = useTheme();

  if (!model) {
    return (
      <Drawer anchor="right" open={open} onClose={onClose}>
        <Box sx={{ width: 320, p: 2 }}>
          <Typography color="text.secondary">No model selected</Typography>
        </Box>
      </Drawer>
    );
  }

  const rows = [
    { label: 'Model name', value: model.modelName || model.id || '—' },
    { label: 'Base model', value: model.baseModel || '—' },
    { label: 'Task ID', value: model.taskId || '—' },
    { label: 'Created', value: formatDate(model.createdAt) },
    { label: 'Updated', value: formatDate(model.updatedAt) },
    { label: 'File size', value: formatFileSize(model.fileSize) },
    { label: 'Quantization', value: model.quantization || '—' },
    { label: 'GGUF path', value: truncatePath(model.ggufPath) },
  ];

  return (
    <Drawer
      anchor="right"
      open={open}
      onClose={onClose}
      PaperProps={{
        sx: {
          width: { xs: '100%', sm: 360 },
          maxWidth: '100%',
        },
      }}
    >
      <Box sx={{ p: 2, borderBottom: `1px solid ${theme.palette.divider}` }}>
        <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <Typography variant="h6" fontWeight={600}>
            Model information
          </Typography>
          <IconButton size="small" onClick={onClose} aria-label="Close">
            <CloseIcon />
          </IconButton>
        </Box>
      </Box>
      <List dense disablePadding>
        {rows.map(({ label, value }) => (
          <ListItem key={label} sx={{ flexDirection: 'column', alignItems: 'stretch', py: 1.5, px: 2 }}>
            <Typography variant="caption" color="text.secondary" sx={{ textTransform: 'uppercase', letterSpacing: 0.5, mb: 0.25 }}>
              {label}
            </Typography>
            <ListItemText
              primary={value}
              primaryTypographyProps={{
                variant: 'body2',
                sx: { wordBreak: 'break-all' },
              }}
            />
          </ListItem>
        ))}
      </List>
    </Drawer>
  );
}
