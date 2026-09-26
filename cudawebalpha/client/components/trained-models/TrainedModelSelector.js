'use client';

import React, { useState } from 'react';
import {
  Box,
  Button,
  Chip,
  CircularProgress,
  Collapse,
  IconButton,
  List,
  ListItem,
  ListItemButton,
  ListItemIcon,
  ListItemText,
  Paper,
  Typography
} from '@mui/material';
import PlayArrowIcon from '@mui/icons-material/PlayArrow';
import CheckBoxIcon from '@mui/icons-material/CheckBox';
import CheckBoxOutlineBlankIcon from '@mui/icons-material/CheckBoxOutlineBlank';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import ExpandLessIcon from '@mui/icons-material/ExpandLess';
import FiberManualRecordIcon from '@mui/icons-material/FiberManualRecord';

/**
 * Simple clickable list model selector for trained models page
 */
export default function TrainedModelSelector({ 
  models = [], 
  selectedModels = [], 
  onChange,
  loadedOllamaModels = [],
  onLoadModel,      // Callback to load a model into Ollama
  loadingModelId    // ID of model currently being loaded (for spinner)
}) {
  // Start collapsed if a model is already selected
  const [expanded, setExpanded] = useState(selectedModels.length === 0);

  // Check if a model is loaded in Ollama
  const isModelLoaded = (modelId) => {
    return loadedOllamaModels.some(ollamaName => {
      if (ollamaName === modelId) return true;
      const cleanOllama = ollamaName.replace(/:latest$/, '');
      const cleanModel = modelId.replace(/:latest$/, '');
      if (cleanOllama === cleanModel) return true;
      if (ollamaName.startsWith(cleanModel) || cleanModel.startsWith(cleanOllama)) return true;
      return false;
    });
  };

  // Filter only Ollama models
  const ollamaModels = models.filter(m => 
    m.providerId?.toLowerCase() === 'ollama' && m.modelName && m.endpoint
  );

  // Group models by loaded status
  const { loaded, notLoaded } = React.useMemo(() => {
    const groups = { loaded: [], notLoaded: [] };
    
    ollamaModels.forEach(model => {
      if (isModelLoaded(model.id)) {
        groups.loaded.push(model);
      } else {
        groups.notLoaded.push(model);
      }
    });
    
    return groups;
  }, [ollamaModels, loadedOllamaModels]);

  const handleSelectModel = (modelId) => {
    console.log('TrainedModelSelector: Model clicked:', modelId);
    
    let newSelectedModels;
    if (selectedModels.includes(modelId)) {
      // Deselect - allow no selection
      newSelectedModels = [];
      setExpanded(true); // Expand to show options when deselecting
    } else {
      // Select this model only (single selection)
      newSelectedModels = [modelId];
      setExpanded(false); // Collapse after selection to save space
    }
    
    console.log('New selected model:', newSelectedModels);
    
    if (onChange) {
      onChange({ target: { value: newSelectedModels } });
    }
  };

  const isSelected = (modelId) => selectedModels.includes(modelId);

  return (
    <Paper variant="outlined" sx={{ borderRadius: 2, overflow: 'hidden' }}>
      {/* Header with selected models */}
      <Box 
        sx={{ 
          p: 1.5, 
          bgcolor: 'background.default',
          borderBottom: 1,
          borderColor: 'divider',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          cursor: 'pointer'
        }}
        onClick={() => setExpanded(!expanded)}
      >
        <Box sx={{ flex: 1 }}>
          <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 0.5 }}>
            Select a model to test
          </Typography>
          <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5, minHeight: 28 }}>
            {selectedModels.length === 0 ? (
              <Typography variant="body2" color="text.secondary">
                Click on a model below to select it
              </Typography>
            ) : (
              selectedModels.map((modelId) => {
                const model = models.find(m => m.id === modelId);
                return (
                  <Chip 
                    key={modelId} 
                    label={model?.modelName || modelId}
                    color="primary" 
                    size="small"
                    onDelete={() => handleSelectModel(modelId)}
                    sx={{ height: 24, fontSize: '0.8rem' }} 
                  />
                );
              })
            )}
          </Box>
        </Box>
        <IconButton size="small">
          {expanded ? <ExpandLessIcon /> : <ExpandMoreIcon />}
        </IconButton>
      </Box>

      {/* Expandable model list */}
      <Collapse in={expanded}>
        <Box sx={{ maxHeight: 200, overflow: 'auto' }}>
          {/* Loaded & Ready Models */}
          {loaded.length > 0 && (
            <>
              <Box sx={{ px: 2, py: 0.5, bgcolor: 'success.50' }}>
                <Typography variant="caption" fontWeight={700} color="success.main">
                  LOADED & READY ({loaded.length})
                </Typography>
              </Box>
              <List dense disablePadding>
                {loaded.map(model => (
                  <ListItem key={model.id} disablePadding>
                    <ListItemButton 
                      onClick={() => handleSelectModel(model.id)}
                      sx={{
                        py: 1,
                        bgcolor: isSelected(model.id) ? 'primary.50' : 'transparent',
                        '&:hover': {
                          bgcolor: isSelected(model.id) ? 'primary.100' : 'action.hover'
                        }
                      }}
                    >
                      <ListItemIcon sx={{ minWidth: 36 }}>
                        {isSelected(model.id) ? (
                          <CheckBoxIcon color="primary" />
                        ) : (
                          <CheckBoxOutlineBlankIcon />
                        )}
                      </ListItemIcon>
                      <ListItemIcon sx={{ minWidth: 24 }}>
                        <FiberManualRecordIcon sx={{ fontSize: 10, color: '#4caf50' }} />
                      </ListItemIcon>
                      <ListItemText 
                        primary={model.modelName}
                        primaryTypographyProps={{ 
                          sx: { 
                            fontSize: '0.875rem',
                            fontWeight: isSelected(model.id) ? 600 : 400
                          } 
                        }}
                      />
                      <Chip 
                        label={isSelected(model.id) ? "Selected" : "Ready"} 
                        size="small" 
                        color={isSelected(model.id) ? "primary" : "success"}
                        variant="outlined"
                        sx={{ fontSize: '0.7rem', height: 20 }}
                      />
                    </ListItemButton>
                  </ListItem>
                ))}
              </List>
            </>
          )}

          {/* Not Loaded Models */}
          {notLoaded.length > 0 && (
            <>
              <Box sx={{ px: 2, py: 0.5, bgcolor: 'grey.100' }}>
                <Typography variant="caption" fontWeight={700} color="text.secondary">
                  NOT LOADED ({notLoaded.length})
                </Typography>
              </Box>
              <List dense disablePadding>
                {notLoaded.map(model => {
                  const isLoading = loadingModelId === model.id;
                  return (
                    <ListItem key={model.id} disablePadding>
                      <ListItemButton 
                        sx={{ 
                          py: 1, 
                          opacity: isLoading ? 0.7 : 1,
                          cursor: isLoading ? 'wait' : 'default'
                        }}
                        disableRipple
                      >
                        <ListItemIcon sx={{ minWidth: 36 }}>
                          <CheckBoxOutlineBlankIcon color="disabled" />
                        </ListItemIcon>
                        <ListItemIcon sx={{ minWidth: 24 }}>
                          <FiberManualRecordIcon sx={{ fontSize: 10, color: '#bdbdbd' }} />
                        </ListItemIcon>
                        <ListItemText 
                          primary={model.modelName}
                          primaryTypographyProps={{ sx: { fontSize: '0.875rem' } }}
                        />
                        {isLoading ? (
                          <Chip 
                            icon={<CircularProgress size={12} color="inherit" />}
                            label="Loading..." 
                            size="small" 
                            color="warning"
                            variant="outlined"
                            sx={{ fontSize: '0.7rem', height: 24 }}
                          />
                        ) : (
                          <Button
                            size="small"
                            variant="outlined"
                            color="primary"
                            startIcon={<PlayArrowIcon sx={{ fontSize: 14 }} />}
                            onClick={(e) => {
                              e.stopPropagation();
                              if (onLoadModel) {
                                onLoadModel(model.id, model.modelName);
                              }
                            }}
                            sx={{ 
                              fontSize: '0.7rem', 
                              height: 24,
                              minWidth: 'auto',
                              px: 1.5,
                              textTransform: 'none'
                            }}
                          >
                            Load
                          </Button>
                        )}
                      </ListItemButton>
                    </ListItem>
                  );
                })}
              </List>
            </>
          )}

          {ollamaModels.length === 0 && (
            <Box sx={{ p: 3, textAlign: 'center' }}>
              <Typography variant="body2" color="text.secondary">
                No Ollama models available. Load a model first.
              </Typography>
            </Box>
          )}
        </Box>
      </Collapse>
    </Paper>
  );
}
