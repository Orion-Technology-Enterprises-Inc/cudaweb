'use client';

import {
  Box,
  Button,
  Card,
  CardContent,
  Chip,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
  IconButton,
  Tooltip,
  Typography,
  alpha,
  useTheme
} from '@mui/material';
import React, { useState } from 'react';

import ArrowUpwardIcon from '@mui/icons-material/ArrowUpward';
import DeleteIcon from '@mui/icons-material/Delete';
import MemoryIcon from '@mui/icons-material/Memory';
import RocketLaunchIcon from '@mui/icons-material/RocketLaunch';
import SmartToyIcon from '@mui/icons-material/SmartToy';
import { toast } from 'sonner';

const formatFileSize = (bytes) => {
  if (!bytes || bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(1))} ${sizes[i]}`;
};

const formatTimestamp = (dateString) => {
  if (!dateString) return null;
  try {
    return new Date(dateString).toLocaleString(undefined, {
      dateStyle: 'short',
      timeStyle: 'short',
    });
  } catch {
    return null;
  }
};

/**
 * Last meaningful segment of a model id or path.
 *
 * base_model is an absolute path for anything the app downloaded, and printing
 * it raw filled the card's subtitle with a directory tree.
 */
const shortLabel = (value) => {
  if (!value) return '';
  const text = String(value).trim();
  if (!/[\\/]/.test(text)) return text;
  const cacheMatch = text.match(/models--([^\\/]+)/);
  if (cacheMatch) return cacheMatch[1].replace(/--/g, '/');
  const segments = text.replace(/\\/g, '/').split('/').filter(Boolean);
  return segments[segments.length - 1] || text;
};

/**
 * Loaded by either runtime.
 *
 * A trained model can be served by the built-in Local HF worker when Ollama is
 * not installed. Asking only Ollama meant such a model showed "Not loaded" for
 * ever, with a button offering to load what was already loaded.
 */
const isModelLoaded = (model, loadedOllamaModels = [], loadedLocalModels = []) => {
  const rawId = model.model_id || model.id || '';
  if (loadedLocalModels.includes(rawId)) return true;

  const modelId = rawId.toLowerCase().replace(/:latest$/, '');
  return loadedOllamaModels.some((name) => {
    const clean = (name || '').toLowerCase().replace(/:latest$/, '');
    return clean === modelId || clean.startsWith(modelId) || modelId.startsWith(clean);
  });
};

/**
 * Empty state component shown when no model is selected
 * @param {Object} props
 * @param {Array} props.trainedModels - List of available trained models
 * @param {Array} props.loadedOllamaModels - List of model names currently loaded in Ollama
 * @param {Array} props.loadedLocalModels - Trained model ids being served by the Local HF worker
 * @param {Function} props.onSelectModel - Callback when a model is selected
 * @param {Function} props.onModelDeleted - Callback when a model is deleted
 * @param {boolean} props.isLoading - Whether models are being loaded
 */
export default function EmptyChatState({ trainedModels = [], loadedOllamaModels = [], loadedLocalModels = [], onSelectModel, onModelDeleted, isLoading = false }) {
  const theme = useTheme();
  const [deletingModelId, setDeletingModelId] = useState(null);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [modelToDelete, setModelToDelete] = useState(null);

  // Top 3 models sorted by updated_at or created_at (most recent first)
  const topModels = React.useMemo(() => {
    const sorted = [...trainedModels].sort((a, b) => {
      const aDate = a.updated_at || a.created_at || '';
      const bDate = b.updated_at || b.created_at || '';
      return new Date(bDate) - new Date(aDate);
    });
    return sorted.slice(0, 3);
  }, [trainedModels]);

  const hasModels = trainedModels.length > 0;

  // Open delete confirmation dialog
  const handleDeleteClick = (e, model) => {
    e.stopPropagation(); // Prevent card click
    setModelToDelete(model);
    setDeleteDialogOpen(true);
  };

  // Close delete dialog
  const handleDeleteCancel = () => {
    setDeleteDialogOpen(false);
    setModelToDelete(null);
  };

  // Confirm and execute delete
  const handleDeleteConfirm = async () => {
    if (!modelToDelete) return;
    
    setDeleteDialogOpen(false);
    setDeletingModelId(modelToDelete.id);
    
    try {
      const response = await fetch(`/api/trained-models/${modelToDelete.task_id}`, {
        method: 'DELETE',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          model_id: modelToDelete.model_id,
          base_model: modelToDelete.base_model,
          model_path: modelToDelete.model_path ?? null
        })
      });

      const data = await response.json();

      if (data.success) {
        toast.success(`Model "${modelToDelete.model_name || modelToDelete.task_id}" deleted successfully`);
        
        // Notify parent to refresh models list
        if (onModelDeleted) {
          onModelDeleted(modelToDelete.task_id);
        }
      } else {
        toast.error(`Failed to delete model: ${data.error || 'Unknown error'}`);
      }
    } catch (error) {
      console.error('Error deleting model:', error);
      toast.error(`Error deleting model: ${error.message}`);
    } finally {
      setDeletingModelId(null);
      setModelToDelete(null);
    }
  };

  return (
    <Box
      sx={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        height: '100%',
        p: 4,
        textAlign: 'center',
        animation: 'fadeIn 0.4s ease-in',
        '@keyframes fadeIn': {
          from: { opacity: 0, transform: 'translateY(10px)' },
          to: { opacity: 1, transform: 'translateY(0)' }
        }
      }}
    >
      {/* Main Icon */}
      <Box
        sx={{
          width: 120,
          height: 120,
          borderRadius: '50%',
          bgcolor: alpha(theme.palette.primary.main, 0.1),
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          mb: 3,
          transition: 'all 0.3s ease',
          '&:hover': {
            transform: 'scale(1.05)',
            bgcolor: alpha(theme.palette.primary.main, 0.15)
          }
        }}
      >
        <SmartToyIcon sx={{ fontSize: 64, color: 'primary.main' }} />
      </Box>

      {/* Title */}
      <Typography variant="h5" fontWeight={600} gutterBottom>
        {hasModels ? 'Ready to Test Your Models' : 'No Models Available'}
      </Typography>

      {/* Description */}
      <Typography variant="body1" color="text.secondary" sx={{ mb: 4, maxWidth: 500 }}>
        {hasModels ? (
          <>
            Select a model from the list on the left to start chatting.
            <br />
            Use the Load button on any unloaded model to load it first.
          </>
        ) : (
          <>
            Train a model first to test it here.
            <br />
            Once trained and converted to GGUF, it will appear in the sidebar on the left.
          </>
        )}
      </Typography>

      {/* Quick Action Cards - only show if we have models */}
      {hasModels && topModels.length > 0 && (
        <>
          <Box
            sx={{
              display: 'flex',
              alignItems: 'center',
              gap: 1,
              mb: 2,
              color: 'text.secondary'
            }}
          >
            <ArrowUpwardIcon sx={{ fontSize: 16 }} />
            <Typography variant="body2" fontWeight={500}>
              Or select from your recent models
            </Typography>
          </Box>

          <Box
            sx={{
              display: 'flex',
              flexDirection: 'column',
              gap: 2,
              width: '100%',
              maxWidth: 600
            }}
          >
            {topModels.map((model, index) => (
              <Card
                key={model.id || model.task_id || `model-${index}`}
                variant="outlined"
                sx={{
                  transition: 'all 0.2s',
                  cursor: 'pointer',
                  animation: `slideIn 0.4s ease-out ${index * 0.1}s both`,
                  '@keyframes slideIn': {
                    from: { opacity: 0, transform: 'translateX(-20px)' },
                    to: { opacity: 1, transform: 'translateX(0)' }
                  },
                  '&:hover': {
                    boxShadow: theme.shadows[4],
                    borderColor: 'primary.main',
                    transform: 'translateY(-2px)'
                  }
                }}
              >
                <CardContent sx={{ p: 2, '&:last-child': { pb: 2 } }}>
                  <Box sx={{ display: 'flex', alignItems: 'center', gap: 2 }}>
                    <Box
                      sx={{
                        width: 40,
                        height: 40,
                        borderRadius: 1,
                        bgcolor: alpha(theme.palette.primary.main, 0.1),
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        flexShrink: 0
                      }}
                    >
                      <MemoryIcon sx={{ color: 'primary.main' }} />
                    </Box>

                    <Box sx={{ flex: 1, textAlign: 'left', minWidth: 0 }}>
                      <Typography variant="subtitle2" fontWeight={600} noWrap>
                        {model.model_name || 'Untitled Model'}
                      </Typography>
                      <Typography variant="caption" color="text.secondary" noWrap>
                        {shortLabel(model.base_model) || 'Unknown base model'}
                        {(model.updated_at || model.created_at) && (
                          <> · {formatTimestamp(model.updated_at || model.created_at)}</>
                        )}
                      </Typography>
                      <Box sx={{ display: 'flex', gap: 0.5, mt: 0.5, flexWrap: 'wrap' }}>
                        {isModelLoaded(model, loadedOllamaModels, loadedLocalModels) ? (
                          <Chip
                            label="Loaded"
                            size="small"
                            color="success"
                            variant="outlined"
                            sx={{ height: 18, fontSize: '0.65rem' }}
                          />
                        ) : (
                          <Chip
                            label="Not loaded"
                            size="small"
                            variant="outlined"
                            sx={{ height: 18, fontSize: '0.65rem' }}
                          />
                        )}
                        {/*
                          Shown only when known. These were `model.quantization
                          || 'Q8_0'` and an unconditional size, and neither field
                          was ever sent - so every model claimed Q8_0 and 0 B.
                        */}
                        {model.quantization && (
                          <Chip
                            label={model.quantization}
                            size="small"
                            variant="outlined"
                            sx={{ height: 18, fontSize: '0.65rem' }}
                          />
                        )}
                        {model.file_size > 0 && (
                          <Chip
                            label={formatFileSize(model.file_size)}
                            size="small"
                            variant="outlined"
                            sx={{ height: 18, fontSize: '0.65rem' }}
                          />
                        )}
                        {model.syncStatus?.onDisk && (
                          <Chip
                            label="On Disk"
                            size="small"
                            color="success"
                            variant="outlined"
                            sx={{ height: 18, fontSize: '0.65rem' }}
                          />
                        )}
                        {model.syncStatus?.inOllama && (
                          <Chip
                            label="In Ollama"
                            size="small"
                            color="primary"
                            variant="outlined"
                            sx={{ height: 18, fontSize: '0.65rem' }}
                          />
                        )}
                      </Box>
                    </Box>

                    <Box sx={{ display: 'flex', gap: 1, alignItems: 'center', flexShrink: 0 }}>
                      <Tooltip
                        title={isModelLoaded(model, loadedOllamaModels, loadedLocalModels)
                          ? 'Select and start chatting'
                          : 'Load this model and select it (may take a few seconds)'}
                      >
                        <span>
                          <Button
                            variant="contained"
                            size="small"
                            startIcon={<RocketLaunchIcon />}
                            onClick={() => onSelectModel && onSelectModel(model)}
                            disabled={isLoading || deletingModelId === model.id}
                          >
                            {isModelLoaded(model, loadedOllamaModels, loadedLocalModels) ? 'Use Model' : 'Load and use'}
                          </Button>
                        </span>
                      </Tooltip>
                      <Tooltip title="Delete model">
                        <IconButton
                          size="small"
                          color="error"
                          onClick={(e) => handleDeleteClick(e, model)}
                          disabled={deletingModelId === model.id}
                        >
                          {deletingModelId === model.id ? (
                            <CircularProgress size={18} color="error" />
                          ) : (
                            <DeleteIcon fontSize="small" />
                          )}
                        </IconButton>
                      </Tooltip>
                    </Box>
                  </Box>
                </CardContent>
              </Card>
            ))}
          </Box>
        </>
      )}

      {/* Help Text */}
      <Box
        sx={{
          mt: 4,
          p: 2,
          borderRadius: 2,
          bgcolor: alpha(theme.palette.info.main, 0.1),
          maxWidth: 500
        }}
      >
        <Typography variant="body2" color="text.secondary">
          💡 <strong>Tip:</strong> In the sidebar on the left, click Load on a model, then click the model to start chatting.
          Loading may take a few seconds the first time.
        </Typography>
      </Box>

      {/* Delete Confirmation Dialog */}
      <Dialog
        open={deleteDialogOpen}
        onClose={handleDeleteCancel}
        aria-labelledby="delete-dialog-title"
        aria-describedby="delete-dialog-description"
      >
        <DialogTitle id="delete-dialog-title">
          Delete Trained Model?
        </DialogTitle>
        <DialogContent>
          <DialogContentText id="delete-dialog-description">
            Are you sure you want to delete <strong>{modelToDelete?.model_name || modelToDelete?.task_id}</strong>?
            <br /><br />
            This will:
            <ul style={{ margin: '8px 0', paddingLeft: '20px' }}>
              <li>Remove the model from Ollama</li>
              <li>Delete the GGUF files from disk</li>
            </ul>
            This action cannot be undone.
          </DialogContentText>
        </DialogContent>
        <DialogActions>
          <Button onClick={handleDeleteCancel} color="inherit">
            Cancel
          </Button>
          <Button onClick={handleDeleteConfirm} color="error" variant="contained" autoFocus>
            Delete
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
}

