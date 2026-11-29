'use client';

import {
  Box,
  Button,
  Chip,
  CircularProgress,
  Drawer,
  IconButton,
  InputBase,
  List,
  ListItem,
  ListItemButton,
  ListItemIcon,
  ListItemText,
  Paper,
  Skeleton,
  Tooltip,
  Typography,
  useMediaQuery,
  useTheme
} from '@mui/material';
import { alpha } from '@mui/material/styles';
import React, { useEffect, useMemo, useState } from 'react';

import CheckBoxIcon from '@mui/icons-material/CheckBox';
import CheckBoxOutlineBlankIcon from '@mui/icons-material/CheckBoxOutlineBlank';
import ChevronLeftIcon from '@mui/icons-material/ChevronLeft';
import ChevronRightIcon from '@mui/icons-material/ChevronRight';
import CloseIcon from '@mui/icons-material/Close';
import FiberManualRecordIcon from '@mui/icons-material/FiberManualRecord';
import HubOutlinedIcon from '@mui/icons-material/HubOutlined';
import Link from 'next/link';
import MenuIcon from '@mui/icons-material/Menu';
import PlayArrowIcon from '@mui/icons-material/PlayArrow';
import RefreshIcon from '@mui/icons-material/Refresh';
import SearchIcon from '@mui/icons-material/Search';
import StopIcon from '@mui/icons-material/Stop';

const formatFileSize = (bytes) => {
  if (bytes == null || bytes === 0) return null;
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(k)), sizes.length - 1);
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(1))} ${sizes[i]}`;
};

const MODEL_SIDEBAR_COLLAPSED_KEY = 'trained-models-sidebar-collapsed';

const formatRelativeDate = (dateString) => {
  if (!dateString) return null;
  try {
    const date = new Date(dateString);
    const now = new Date();
    const diffMs = now - date;
    const diffMins = Math.floor(diffMs / 60000);
    const diffHours = Math.floor(diffMs / 3600000);
    const diffDays = Math.floor(diffMs / 86400000);
    if (diffMins < 1) return 'just now';
    if (diffMins < 60) return `${diffMins}m ago`;
    if (diffHours < 24) return `${diffHours}h ago`;
    if (diffDays < 7) return `${diffDays} days ago`;
    return date.toLocaleDateString();
  } catch {
    return null;
  }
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
 * Model Sidebar Component - Left sidebar for model selection and management
 */
export default function ModelSidebar({
  models = [],
  selectedModels = [],
  onChange,
  loadedOllamaModels = [],
  loadedLocalModels = [],
  onLoadModel,
  onUnloadModel,
  onRefresh,
  loadingModelId,
  unloadingModelId,
  refreshing = false,
  searchQuery = '',
  onSearchChange,
  loadingModels = false,
}) {
  const theme = useTheme();
  const isDrawer = useMediaQuery(theme.breakpoints.down('md'));
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(() => {
    if (typeof window === 'undefined') return false;
    return window.sessionStorage?.getItem(MODEL_SIDEBAR_COLLAPSED_KEY) === 'true';
  });
  const [localSearchQuery, setLocalSearchQuery] = useState('');

  useEffect(() => {
    if (typeof window !== 'undefined') {
      window.sessionStorage?.setItem(MODEL_SIDEBAR_COLLAPSED_KEY, String(collapsed));
    }
  }, [collapsed]);

  // Use controlled or uncontrolled search
  const searchValue = searchQuery !== undefined ? searchQuery : localSearchQuery;
  const handleSearchChange = onSearchChange || ((e) => setLocalSearchQuery(e.target.value));

  // Check if a model is loaded - by Ollama, or by the built-in Local HF worker
  const isModelLoaded = (modelId) => {
    if (loadedLocalModels.includes(modelId)) return true;
    return loadedOllamaModels.some(ollamaName => {
      if (ollamaName === modelId) return true;
      const cleanOllama = ollamaName.replace(/:latest$/, '');
      const cleanModel = modelId.replace(/:latest$/, '');
      if (cleanOllama === cleanModel) return true;
      if (ollamaName.startsWith(cleanModel) || cleanModel.startsWith(cleanOllama)) return true;
      return false;
    });
  };

  // Which models this pane lists.
  //
  // This was `providerId === 'ollama' && endpoint`, which is why a trained model
  // served by the built-in Local HF worker never appeared here: its provider is
  // 'localhf' and it has no endpoint to speak to - the worker is a child
  // process, not a server. Requiring an endpoint of it hid the model entirely.
  const runnableModels = models.filter(m => {
    if (!m.modelName) return false;
    const provider = m.providerId?.toLowerCase();
    if (provider === 'localhf') return true;
    // Served by a paired machine through NVIDIA PAIR (see /api/pair/models).
    if (provider === 'pair' || provider === 'pair-relay') return !!m.endpoint;
    return provider === 'ollama' && !!m.endpoint;
  });

  const isPairModel = model => {
    const provider = model.providerId?.toLowerCase();
    return provider === 'pair' || provider === 'pair-relay';
  };

  // Filter models by search query
  const filteredModels = useMemo(() => {
    if (!searchValue.trim()) return runnableModels;
    const query = searchValue.toLowerCase();
    return runnableModels.filter(model => {
      const modelName = (model.modelName || '').toLowerCase();
      const modelId = (model.id || model.modelId || '').toLowerCase();
      return modelName.includes(query) || modelId.includes(query);
    });
  }, [runnableModels, searchValue]);

  // Group models by loaded status
  const { loaded, notLoaded, pair: pairModels } = useMemo(() => {
    const groups = { loaded: [], notLoaded: [], pair: [] };
    filteredModels.forEach(model => {
      // A PAIR model runs on the machine that offers it: there is nothing to
      // load or unload here, so it gets its own section instead.
      if (isPairModel(model)) {
        groups.pair.push(model);
      } else if (isModelLoaded(model.id)) {
        groups.loaded.push(model);
      } else {
        groups.notLoaded.push(model);
      }
    });
    return groups;
  }, [filteredModels, loadedOllamaModels, loadedLocalModels]);

  // Handle loading all models
  const handleLoadAll = async () => {
    for (const model of notLoaded) {
      if (loadingModelId !== model.id) {
        if (onLoadModel) {
          await onLoadModel(model.id, model.modelName);
          // Small delay between loads to avoid overwhelming Ollama
          await new Promise(resolve => setTimeout(resolve, 500));
        }
      }
    }
  };

  const handleSelectModel = (modelId) => {
    if (onChange) {
      onChange({ target: { value: [modelId] } });
    }
    if (isDrawer) {
      setDrawerOpen(false);
    }
  };

  const isSelected = (modelId) => selectedModels.includes(modelId);

  // Get model version info
  const getModelVersion = (model) => {
    const modelId = model.id || model.modelId || '';
    if (modelId.includes(':')) {
      const parts = modelId.split(':');
      if (parts.length > 1) {
        const version = parts[parts.length - 1];
        return version === 'latest' ? 'latest' : version;
      }
    }
    return 'latest';
  };

  // Secondary line for list item: base model, timestamp (visible), optional size
  const getModelSecondaryLine = (model) => {
    const parts = [];
    if (model.baseModel) {
      // Split on both separators: a base model downloaded by the app is an
      // absolute Windows path, and splitting on '/' alone returned the whole
      // thing - a line long enough to run under the Load button.
      const segments = model.baseModel.split(/[\\/]/).filter(Boolean);
      parts.push(segments[segments.length - 1] || model.baseModel);
    }
    const ts = formatTimestamp(model.updatedAt || model.createdAt);
    if (ts) parts.push(ts);
    const size = formatFileSize(model.fileSize);
    if (size) parts.push(size);
    if (parts.length === 0) return model.providerName || 'Ollama';
    return parts.join(' • ');
  };

  // Full timestamp for tooltip (trained / GGUF conversion time)
  const getModelTimestampTooltip = (model) => {
    const updated = formatTimestamp(model.updatedAt);
    const created = formatTimestamp(model.createdAt);
    if (updated && created && updated !== created) {
      return `Updated: ${updated} · Created: ${created}`;
    }
    if (updated) return `Updated: ${updated}`;
    if (created) return `Created: ${created}`;
    return null;
  };

  const sidebarPaperSx = {
    height: '100vh',
    display: 'flex',
    flexDirection: 'column',
    borderRight: `1px solid ${theme.palette.divider}`,
    borderRadius: 0,
    bgcolor: theme.palette.mode === 'dark'
      ? theme.palette.background.paper
      : theme.palette.grey[50],
    overflow: 'hidden',
  };

  const sidebarContent = (
    <>
      {/* Header */}
      <Box sx={{ p: 2, borderBottom: `1px solid ${theme.palette.divider}` }}>
        <Box sx={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 1 }}>
          <Box sx={{ flex: 1, minWidth: 0 }}>
            <Typography
              component="h2"
              sx={{ fontSize: '0.6875rem', fontWeight: 600, letterSpacing: '0.1em', textTransform: 'uppercase', color: 'text.secondary' }}>
              Models
            </Typography>
            <Typography variant="caption" color="text.secondary">
              Pick a model to chat with it
            </Typography>
          </Box>
          {((isDrawer || !collapsed) && onRefresh) ? (
            <Tooltip title="Refresh model list" arrow placement="left">
              <span>
                <IconButton
                  size="small"
                  onClick={onRefresh}
                  disabled={refreshing || loadingModels}
                  aria-label="Refresh model list"
                  sx={{
                    color: 'text.secondary',
                    '&:hover': { bgcolor: theme.palette.mode === 'dark' ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.04)' },
                  }}
                >
                  {refreshing || loadingModels ? (
                    <CircularProgress size={20} sx={{ display: 'block' }} />
                  ) : (
                    <RefreshIcon sx={{ fontSize: 20 }} />
                  )}
                </IconButton>
              </span>
            </Tooltip>
          ) : null}
          {isDrawer && (
            <Tooltip title="Close" arrow placement="left">
              <IconButton
                size="small"
                onClick={() => setDrawerOpen(false)}
                aria-label="Close model list"
                sx={{ color: 'text.secondary' }}
              >
                <CloseIcon sx={{ fontSize: 20 }} />
              </IconButton>
            </Tooltip>
          )}
          {!isDrawer && !collapsed && (
            <Tooltip title="Collapse sidebar" arrow placement="right">
              <IconButton
                size="small"
                onClick={() => setCollapsed(true)}
                aria-label="Collapse model sidebar"
                sx={{ color: 'text.secondary' }}
              >
                <ChevronLeftIcon sx={{ fontSize: 20 }} />
              </IconButton>
            </Tooltip>
          )}
        </Box>
      </Box>

      {/* Search - hide when collapsed (desktop only) */}
      {(isDrawer || !collapsed) && (
      <Box sx={{ p: 2, borderBottom: `1px solid ${theme.palette.divider}` }}>
        <Paper
          component="form"
          sx={{
            p: '4px 8px',
            display: 'flex',
            alignItems: 'center',
            bgcolor: theme.palette.mode === 'dark' 
              ? 'rgba(255, 255, 255, 0.05)' 
              : 'rgba(0, 0, 0, 0.04)',
            border: `1px solid ${theme.palette.divider}`
          }}
        >
          <SearchIcon sx={{ color: 'text.secondary', mr: 1, fontSize: 20 }} />
          <InputBase
            placeholder="Search models..."
            value={searchValue}
            onChange={handleSearchChange}
            sx={{ flex: 1, fontSize: '0.875rem' }}
            inputProps={{ 'aria-label': 'search models' }}
          />
        </Paper>
      </Box>
      )}

      {/* Model List */}
      <Box sx={{ flex: 1, overflow: 'auto' }}>
        {/* Loading skeleton */}
        {loadingModels && runnableModels.length === 0 && (
          <Box sx={{ px: 2, py: 2 }}>
            {[1, 2, 3, 4, 5].map((i) => (
              <Box key={i} sx={{ display: 'flex', alignItems: 'center', gap: 2, py: 1.5, px: 2 }}>
                <Skeleton variant="circular" width={24} height={24} />
                <Box sx={{ flex: 1 }}>
                  <Skeleton variant="text" width="70%" sx={{ fontSize: '0.875rem' }} />
                  <Skeleton variant="text" width="50%" sx={{ fontSize: '0.75rem', mt: 0.5 }} />
                </Box>
              </Box>
            ))}
          </Box>
        )}

        {/* LOADED & READY Section */}
        {!loadingModels && loaded.length > 0 && (
          <>
            <Box sx={{ px: 2, py: 1, bgcolor: theme.palette.mode === 'dark' ? alpha(theme.palette.primary.main, 0.1) : alpha(theme.palette.primary.main, 0.08) }}>
              <Typography variant="caption" fontWeight={700} color="success.main" sx={{ textTransform: 'uppercase', letterSpacing: 0.5 }}>
                LOADED & READY ({loaded.length})
              </Typography>
            </Box>
            <List dense disablePadding>
              {loaded.map(model => {
                const selected = isSelected(model.id);
                const isUnloading = unloadingModelId === model.id;
                return (
                  <ListItem key={model.id} disablePadding>
                    <ListItemButton
                      onClick={() => handleSelectModel(model.id)}
                      disabled={isUnloading}
                      sx={{
                        py: 1.5,
                        px: 2,
                        bgcolor: selected 
                          ? (theme.palette.mode === 'dark' ? alpha(theme.palette.primary.main, 0.2) : alpha(theme.palette.primary.main, 0.1))
                          : 'transparent',
                        borderLeft: selected ? `3px solid ${theme.palette.primary.main}` : '3px solid transparent',
                        '&:hover': {
                          bgcolor: selected 
                            ? (theme.palette.mode === 'dark' ? alpha(theme.palette.primary.main, 0.25) : alpha(theme.palette.primary.main, 0.15))
                            : (theme.palette.mode === 'dark' ? 'rgba(255, 255, 255, 0.05)' : 'rgba(0, 0, 0, 0.03)')
                        }
                      }}
                    >
                      <ListItemIcon sx={{ minWidth: 32 }}>
                        {selected ? (
                          <CheckBoxIcon color="primary" sx={{ fontSize: 20 }} />
                        ) : (
                          <CheckBoxOutlineBlankIcon sx={{ fontSize: 20, color: 'text.secondary' }} />
                        )}
                      </ListItemIcon>
                      {/* minWidth 0 so a long name ellipsises instead of running under Unload. */}
                      <ListItemText
                        sx={{ minWidth: 0, pr: 1, my: 0 }}
                        primary={
                          <Typography
                            noWrap
                            variant="body2"
                            sx={{
                              fontWeight: selected ? 600 : 400,
                              fontSize: '0.875rem',
                              color: selected ? 'primary.main' : 'text.primary'
                            }}
                          >
                            {model.modelName || model.id}
                          </Typography>
                        }
                        secondary={
                          getModelTimestampTooltip(model) ? (
                            <Tooltip title={getModelTimestampTooltip(model)} arrow placement="top">
                              <Typography noWrap component="span" variant="caption" color="text.secondary" sx={{ display: 'block', fontSize: '0.75rem' }}>
                                {getModelSecondaryLine(model)}
                              </Typography>
                            </Tooltip>
                          ) : (
                            <Typography noWrap component="span" variant="caption" color="text.secondary" sx={{ display: 'block', fontSize: '0.75rem' }}>
                              {getModelSecondaryLine(model)}
                            </Typography>
                          )
                        }
                      />
                      {selected && (
                        <FiberManualRecordIcon sx={{ fontSize: 8, color: 'success.main', ml: 1, flexShrink: 0 }} />
                      )}
                      {isUnloading ? (
                        <Tooltip title="Unloading model...">
                          <CircularProgress size={16} sx={{ ml: 1 }} />
                        </Tooltip>
                      ) : (
                        <Tooltip 
                          title="Unload this model (you can reload it later)"
                          arrow
                          placement="left"
                        >
                          <Button
                            size="small"
                            variant="text"
                            color="error"
                            onClick={(e) => {
                              e.stopPropagation();
                              if (onUnloadModel) {
                                onUnloadModel(model.id, model.modelName);
                              }
                            }}
                            sx={{
                              fontSize: '0.65rem',
                              height: 22,
                              minWidth: 'auto',
                              px: 1,
                              textTransform: 'none',
                              ml: 1,
                              flexShrink: 0,
                              whiteSpace: 'nowrap',
                              opacity: 0.7,
                              '&:hover': {
                                opacity: 1,
                                bgcolor: theme.palette.mode === 'dark' 
                                  ? alpha(theme.palette.error.main, 0.1) 
                                  : alpha(theme.palette.error.main, 0.08)
                              }
                            }}
                          >
                            <StopIcon sx={{ fontSize: 14, mr: 0.5 }} />
                            Unload
                          </Button>
                        </Tooltip>
                      )}
                    </ListItemButton>
                  </ListItem>
                );
              })}
            </List>
          </>
        )}

        {/* NOT LOADED Section */}
        {!loadingModels && notLoaded.length > 0 && (
          <>
            <Box 
              sx={{ 
                px: 2, 
                py: 1, 
                bgcolor: theme.palette.mode === 'dark' ? 'rgba(158, 158, 158, 0.1)' : 'rgba(158, 158, 158, 0.08)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 1
              }}
            >
              <Typography variant="caption" fontWeight={700} color="text.secondary" sx={{ textTransform: 'uppercase', letterSpacing: 0.5 }}>
                NOT LOADED ({notLoaded.length})
              </Typography>
              {notLoaded.length > 1 && (
                <Tooltip title="Load every model listed below (may take several minutes)">
                  <Button
                    size="small"
                    variant="text"
                    onClick={handleLoadAll}
                    disabled={!!loadingModelId}
                    sx={{
                      fontSize: '0.7rem',
                      minWidth: 'auto',
                      px: 1,
                      py: 0.25,
                      textTransform: 'none',
                      color: 'text.secondary',
                      '&:hover': {
                        bgcolor: theme.palette.mode === 'dark' 
                          ? 'rgba(255, 255, 255, 0.08)' 
                          : 'rgba(0, 0, 0, 0.04)'
                      }
                    }}
                  >
                    Load All
                  </Button>
                </Tooltip>
              )}
            </Box>
            <List dense disablePadding>
              {notLoaded.map(model => {
                const isLoading = loadingModelId === model.id;
                return (
                  <ListItem key={model.id} disablePadding>
                    <ListItemButton
                      disabled={isLoading}
                      sx={{
                        py: 1.5,
                        px: 2,
                        opacity: isLoading ? 0.6 : 0.7, // Dimmed appearance for non-loaded models
                        cursor: isLoading ? 'wait' : 'default',
                        '&:hover': {
                          opacity: isLoading ? 0.6 : 0.85, // Slightly brighter on hover
                          bgcolor: isLoading ? 'transparent' : (theme.palette.mode === 'dark' ? 'rgba(255, 255, 255, 0.05)' : 'rgba(0, 0, 0, 0.03)')
                        }
                      }}
                    >
                      <ListItemIcon sx={{ minWidth: 32 }}>
                        <CheckBoxOutlineBlankIcon sx={{ fontSize: 20, color: 'text.disabled' }} />
                      </ListItemIcon>
                      {/*
                        minWidth 0 is what stops the overlap. A flex child will
                        not shrink below its content by default, so a long model
                        name pushed this text out under the Load button instead
                        of ellipsising - and both were then unreadable.
                      */}
                      <ListItemText
                        sx={{ minWidth: 0, pr: 1, my: 0 }}
                        primary={
                          <Typography noWrap variant="body2" sx={{ fontSize: '0.875rem', color: 'text.secondary' }}>
                            {model.modelName || model.id}
                          </Typography>
                        }
                        secondary={
                          getModelTimestampTooltip(model) ? (
                            <Tooltip title={getModelTimestampTooltip(model)} arrow placement="top">
                              <Typography noWrap component="span" variant="caption" color="text.secondary" sx={{ display: 'block', fontSize: '0.75rem', opacity: 0.8 }}>
                                {getModelSecondaryLine(model)}
                              </Typography>
                            </Tooltip>
                          ) : (
                            <Typography noWrap component="span" variant="caption" color="text.secondary" sx={{ display: 'block', fontSize: '0.75rem', opacity: 0.8 }}>
                              {getModelSecondaryLine(model)}
                            </Typography>
                          )
                        }
                      />
                      {isLoading ? (
                        <Tooltip title="Loading model...">
                          <CircularProgress size={16} sx={{ ml: 1 }} />
                        </Tooltip>
                      ) : (
                        <Tooltip 
                          title="Load this model so it can be used in the chat. Uses Ollama when it is running, otherwise the built-in Local HF runtime."
                          arrow
                          placement="left"
                        >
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
                              textTransform: 'none',
                              ml: 1,
                              flexShrink: 0,
                              whiteSpace: 'nowrap'
                            }}
                          >
                            Load
                          </Button>
                        </Tooltip>
                      )}
                    </ListItemButton>
                  </ListItem>
                );
              })}
            </List>
          </>
        )}

        {/* NVIDIA PAIR Section: models served by paired machines (e.g. alphaweb) */}
        {!loadingModels && pairModels.length > 0 && (
          <>
            <Box sx={{ px: 2, py: 1, bgcolor: alpha(theme.palette.info.main, theme.palette.mode === 'dark' ? 0.12 : 0.08) }}>
              <Typography variant="caption" fontWeight={700} color="info.main" sx={{ textTransform: 'uppercase', letterSpacing: 0.5 }}>
                NVIDIA PAIR ({pairModels.length})
              </Typography>
            </Box>
            <List dense disablePadding>
              {pairModels.map(model => {
                const selected = isSelected(model.id);
                const where = model.machine ? `on ${model.machine}` : 'via PAIR router';
                return (
                  <ListItem key={model.id} disablePadding>
                    <ListItemButton
                      onClick={() => handleSelectModel(model.id)}
                      sx={{
                        py: 1.5,
                        px: 2,
                        bgcolor: selected ? alpha(theme.palette.primary.main, theme.palette.mode === 'dark' ? 0.2 : 0.1) : 'transparent',
                        borderLeft: selected ? `3px solid ${theme.palette.primary.main}` : '3px solid transparent',
                        '&:hover': { bgcolor: selected ? alpha(theme.palette.primary.main, 0.15) : 'action.hover' }
                      }}>
                      <ListItemIcon sx={{ minWidth: 32 }}>
                        {selected ? (
                          <CheckBoxIcon color="primary" sx={{ fontSize: 20 }} />
                        ) : (
                          <CheckBoxOutlineBlankIcon sx={{ fontSize: 20, color: 'text.secondary' }} />
                        )}
                      </ListItemIcon>
                      <ListItemText
                        sx={{ minWidth: 0, pr: 1, my: 0 }}
                        primary={
                          <Typography
                            noWrap
                            variant="body2"
                            sx={{ fontWeight: selected ? 600 : 400, fontSize: '0.875rem', color: selected ? 'primary.main' : 'text.primary' }}>
                            {model.modelName || model.modelId}
                          </Typography>
                        }
                        secondary={
                          <Typography noWrap component="span" variant="caption" color="text.secondary" sx={{ display: 'block', fontSize: '0.75rem' }}>
                            {model.providerId === 'pair-relay' ? `${where} (other network)` : where}
                          </Typography>
                        }
                      />
                      <Tooltip title="Served by a paired machine through NVIDIA PAIR" arrow placement="left">
                        <HubOutlinedIcon sx={{ fontSize: 16, color: 'info.main', ml: 1, flexShrink: 0 }} />
                      </Tooltip>
                    </ListItemButton>
                  </ListItem>
                );
              })}
            </List>
          </>
        )}

        {/* Empty State */}
        {!loadingModels && filteredModels.length === 0 && (
          <Box sx={{ p: 4, textAlign: 'center' }}>
            {searchValue.trim() ? (
              <Typography variant="body2" color="text.secondary">
                No models found. Try a different search.
              </Typography>
            ) : (
              <>
                <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
                  No trained models yet. Train a model, then convert it to GGUF to see it here.
                </Typography>
                <Link
                  href="/train"
                  style={{
                    fontSize: '0.875rem',
                    color: theme.palette.primary.main,
                    textDecoration: 'none',
                    fontWeight: 500,
                  }}
                >
                  Go to Train page
                </Link>
              </>
            )}
          </Box>
        )}
      </Box>
    </>
  );

  if (isDrawer) {
    return (
      <>
        <Tooltip title="Open model list" arrow placement="right">
          <IconButton
            onClick={() => setDrawerOpen(true)}
            aria-label="Open model list"
            sx={{
              position: 'fixed',
              left: 16,
              top: 80,
              zIndex: 1200,
              bgcolor: theme.palette.background.paper,
              boxShadow: theme.shadows[2],
              '&:hover': { bgcolor: theme.palette.action.hover },
            }}
          >
            <MenuIcon />
          </IconButton>
        </Tooltip>
        <Drawer
          anchor="left"
          open={drawerOpen}
          onClose={() => setDrawerOpen(false)}
          PaperProps={{
            sx: {
              width: 320,
              maxWidth: '85vw',
              ...sidebarPaperSx,
            },
          }}
        >
          {sidebarContent}
        </Drawer>
      </>
    );
  }

  return (
    <Paper
      elevation={0}
      sx={{
        width: collapsed ? 56 : 320,
        flexShrink: 0,
        ...sidebarPaperSx,
      }}
    >
      {collapsed ? (
        <Box sx={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', py: 2, height: '100%' }}>
          <Tooltip title="Expand sidebar" arrow placement="right">
            <IconButton
              onClick={() => setCollapsed(false)}
              aria-label="Expand model sidebar"
              sx={{ color: 'text.secondary' }}
            >
              <ChevronRightIcon sx={{ fontSize: 24 }} />
            </IconButton>
          </Tooltip>
        </Box>
      ) : (
        sidebarContent
      )}
    </Paper>
  );
}

