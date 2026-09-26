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
  TextField,
  Tooltip,
  Typography,
  Alert
} from '@mui/material';
import { useState, useEffect } from 'react';
import MemoryIcon from '@mui/icons-material/Memory';
import CloudDownloadIcon from '@mui/icons-material/CloudDownload';
import CheckCircleIcon from '@mui/icons-material/CheckCircle';
import DeleteIcon from '@mui/icons-material/Delete';
import { toast } from 'sonner';

const formatFileSize = (bytes) => {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(2))} ${sizes[i]}`;
};

const formatDate = (dateString) => {
  if (!dateString) return 'Unknown';
  try {
    const date = new Date(dateString);
    return date.toLocaleDateString();
  } catch {
    return 'Unknown';
  }
};

export default function TrainedModelsList({ models, onModelLoaded, onModelDeleted, loadingModels, onUseModel, selectedModels = [] }) {
  const [searchQuery, setSearchQuery] = useState('');
  const [loadingModelId, setLoadingModelId] = useState(null);
  const [deletingModelId, setDeletingModelId] = useState(null);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [modelToDelete, setModelToDelete] = useState(null);
  const [loadedOllamaModels, setLoadedOllamaModels] = useState([]);

  // Fetch Ollama models to check which are loaded
  useEffect(() => {
    const fetchOllamaModels = async () => {
      try {
        const response = await fetch('http://127.0.0.1:11434/api/tags');
        if (response.ok) {
          const data = await response.json();
          const modelNames = (data.models || []).map(m => m.name);
          setLoadedOllamaModels(modelNames);
        }
      } catch (error) {
        console.warn('Failed to fetch Ollama models:', error);
      }
    };

    fetchOllamaModels();
    // Refresh every 5 seconds to check for newly loaded models
    const interval = setInterval(fetchOllamaModels, 5000);
    return () => clearInterval(interval);
  }, []);

  // Check if a model is loaded in Ollama
  const isModelLoaded = (model) => {
    // Check if model_id matches any Ollama model name
    // Also check without :latest suffix and with different variations
    const modelId = model.model_id || '';
    return loadedOllamaModels.some(ollamaName => {
      // Exact match
      if (ollamaName === modelId) return true;
      // Match without :latest suffix
      if (ollamaName.replace(/:latest$/, '') === modelId.replace(/:latest$/, '')) return true;
      // Match if Ollama name starts with model_id (for truncated names)
      if (ollamaName.startsWith(modelId) || modelId.startsWith(ollamaName.replace(/:latest$/, ''))) return true;
      return false;
    });
  };

  const filteredModels = models.filter(model => {
    if (!searchQuery) return true;
    const query = searchQuery.toLowerCase();
    return (
      model.model_name?.toLowerCase().includes(query) ||
      model.base_model?.toLowerCase().includes(query) ||
      model.task_id?.toLowerCase().includes(query) ||
      model.quantization?.toLowerCase().includes(query)
    );
  });

  const handleLoadModel = async (model) => {
    // A GGUF is only needed for the Ollama route; a merged Hugging Face copy is
    // loadable on its own. Refusing on gguf_path alone blocked the very models
    // the Local HF fallback exists to serve.
    if (!model.gguf_path && !model.merged_path) {
      console.error('[TrainedModelsList] Cannot load model - nothing loadable on disk:', {
        model_id: model.model_id,
        task_id: model.task_id,
        model: model
      });
      toast.error('Cannot load model: no GGUF file and no merged copy on disk. Convert the model to GGUF first.');
      return;
    }

    setLoadingModelId(model.id);
    try {
      const response = await fetch('/api/trained-models/load', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          model_id: model.model_id,
          gguf_path: model.gguf_path,
          merged_path: model.merged_path,
          task_id: model.task_id,
          base_model: model.base_model,
          model_name: model.model_name
        })
      });

      const data = await response.json();

      if (data.success) {
        toast.success(`Model "${model.model_name}" loaded successfully`);
        // Refresh Ollama models list
        try {
          const ollamaRes = await fetch('http://127.0.0.1:11434/api/tags');
          if (ollamaRes.ok) {
            const ollamaData = await ollamaRes.json();
            const modelNames = (ollamaData.models || []).map(m => m.name);
            setLoadedOllamaModels(modelNames);
          }
        } catch (err) {
          console.warn('Failed to refresh Ollama models:', err);
        }
        if (onModelLoaded) {
          onModelLoaded(model.model_id);
        }
      } else {
        toast.error(`Failed to load model: ${data.error || 'Unknown error'}`);
      }
    } catch (error) {
      console.error('Error loading model:', error);
      toast.error(`Error loading model: ${error.message}`);
    } finally {
      setLoadingModelId(null);
    }
  };

  // Open delete confirmation dialog
  const handleDeleteClick = (model) => {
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
        
        // Refresh Ollama models list
        try {
          const ollamaRes = await fetch('http://127.0.0.1:11434/api/tags');
          if (ollamaRes.ok) {
            const ollamaData = await ollamaRes.json();
            const modelNames = (ollamaData.models || []).map(m => m.name);
            setLoadedOllamaModels(modelNames);
          }
        } catch (err) {
          console.warn('Failed to refresh Ollama models:', err);
        }
        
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

  if (loadingModels) {
    return (
      <Box sx={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', p: 4 }}>
        <CircularProgress />
        <Typography variant="body2" color="text.secondary" sx={{ mt: 2 }}>
          Scanning for trained models...
        </Typography>
      </Box>
    );
  }

  if (models.length === 0) {
    return (
      <Box sx={{ p: 4, textAlign: 'center' }}>
        <MemoryIcon sx={{ fontSize: 64, color: 'text.secondary', opacity: 0.5, mb: 2 }} />
        <Typography variant="h6" color="text.secondary" gutterBottom>
          No Trained Models Found
        </Typography>
        <Typography variant="body2" color="text.secondary">
          Train a model and convert it to GGUF format to see it here.
        </Typography>
      </Box>
    );
  }

  return (
    <>
    <Box sx={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <Box sx={{ p: 2, borderBottom: 1, borderColor: 'divider' }}>
        <Typography variant="h6" sx={{ mb: 2, fontWeight: 600 }}>
          Trained Models ({models.length})
        </Typography>
        <TextField
          fullWidth
          size="small"
          placeholder="Search models..."
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          sx={{ mb: 1 }}
        />
      </Box>

      <Box sx={{ flex: 1, overflow: 'auto', p: 2 }}>
        {filteredModels.length === 0 ? (
          <Alert severity="info">No models match your search query.</Alert>
        ) : (
          filteredModels.map((model) => (
            <Card
              key={model.id}
              variant="outlined"
              sx={{
                mb: 2,
                '&:hover': {
                  boxShadow: 2
                }
              }}
            >
              <CardContent>
                <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', mb: 1 }}>
                  <Box sx={{ flex: 1 }}>
                    <Typography variant="subtitle1" fontWeight={600} gutterBottom>
                      {model.model_name || 'Untitled Model'}
                    </Typography>
                    <Typography variant="body2" color="text.secondary" gutterBottom>
                      Base Model: {model.base_model || 'Unknown'}
                    </Typography>
                    <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap', mt: 1 }}>
                      <Chip
                        label={`Quantization: ${model.quantization || 'unknown'}`}
                        size="small"
                        variant="outlined"
                      />
                      <Chip
                        label={formatFileSize(model.file_size || 0)}
                        size="small"
                        variant="outlined"
                      />
                      {model.created_at && (
                        <Chip
                          label={`Created: ${formatDate(model.created_at)}`}
                          size="small"
                          variant="outlined"
                        />
                      )}
                    </Box>
                    {model.task_id && (
                      <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1 }}>
                        Task ID: {model.task_id}
                      </Typography>
                    )}
                  </Box>
                  {/* Delete button */}
                  <Tooltip title="Delete model (removes from Ollama and disk)">
                    <IconButton
                      size="small"
                      color="error"
                      onClick={() => handleDeleteClick(model)}
                      disabled={deletingModelId === model.id || !!deletingModelId}
                      sx={{ ml: 1 }}
                    >
                      {deletingModelId === model.id ? (
                        <CircularProgress size={20} color="error" />
                      ) : (
                        <DeleteIcon />
                      )}
                    </IconButton>
                  </Tooltip>
                </Box>

                <Box sx={{ mt: 2, display: 'flex', flexDirection: 'column', gap: 1 }}>
                  {isModelLoaded(model) ? (
                    <>
                      <Chip
                        icon={<CheckCircleIcon />}
                        label="Loaded in Ollama"
                        color="success"
                        size="small"
                      />
                      <Box sx={{ display: 'flex', gap: 1 }}>
                        <Button
                          variant="contained"
                          size="small"
                          onClick={() => onUseModel && onUseModel(model.model_id)}
                          disabled={selectedModels.includes(model.model_id)}
                          sx={{ flex: 1 }}
                        >
                          {selectedModels.includes(model.model_id) ? 'In Use' : 'Use in Chat'}
                        </Button>
                        <Button
                          variant="outlined"
                          size="small"
                          startIcon={<CloudDownloadIcon />}
                          onClick={() => handleLoadModel(model)}
                          disabled={loadingModelId === model.id || !!loadingModelId}
                        >
                          Reload
                        </Button>
                      </Box>
                    </>
                  ) : (
                    <Button
                      variant="contained"
                      size="small"
                      startIcon={
                        loadingModelId === model.id ? (
                          <CircularProgress size={16} />
                        ) : (
                          <CloudDownloadIcon />
                        )
                      }
                      onClick={() => handleLoadModel(model)}
                      disabled={loadingModelId === model.id || !!loadingModelId}
                      sx={{ flex: 1 }}
                    >
                      {loadingModelId === model.id ? 'Loading...' : 'Load model'}
                    </Button>
                  )}
                </Box>
              </CardContent>
            </Card>
          ))
        )}
      </Box>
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
    </>
  );
}

