'use client';

import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  Chip,
  CircularProgress,
  List,
  ListItem,
  ListItemText,
  Collapse,
  Container,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  FormControl,
  Grid,
  IconButton,
  InputLabel,
  LinearProgress,
  MenuItem,
  Link as MuiLink,
  Paper,
  Select,
  Stack,
  TextField,
  Tooltip,
  Typography,
  alpha,
  useTheme
} from '@mui/material';
import { DownloadStatus, useDownloadManager } from '@/hooks/useDownloadManager';
import { useCallback, useEffect, useRef, useState } from 'react';

import StorageIcon from '@mui/icons-material/Storage';
import CancelIcon from '@mui/icons-material/Cancel';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutline';
import CheckCircleIcon from '@mui/icons-material/CheckCircle';
import ContentCopyIcon from '@mui/icons-material/ContentCopy';
import DoneIcon from '@mui/icons-material/Done';
import DownloadIcon from '@mui/icons-material/Download';
import ExpandLessIcon from '@mui/icons-material/ExpandLess';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import FavoriteIcon from '@mui/icons-material/Favorite';
import FilterListIcon from '@mui/icons-material/FilterList';
import InfoIcon from '@mui/icons-material/Info';
import KeyIcon from '@mui/icons-material/Key';
import MemoryIcon from '@mui/icons-material/Memory';
import Navbar from '@/components/Navbar/index';
import OpenInNewIcon from '@mui/icons-material/OpenInNew';
import PlayArrowIcon from '@mui/icons-material/PlayArrow';
import PsychologyIcon from '@mui/icons-material/Psychology';
import SearchIcon from '@mui/icons-material/Search';
import TrendingUpIcon from '@mui/icons-material/TrendingUp';
import { toast } from 'sonner';

export default function HuggingFacePage() {
  const theme = useTheme();
  const [models, setModels] = useState([]);
  const [loading, setLoading] = useState(false);
  const [downloadedModels, setDownloadedModels] = useState(new Set());
  // 'search' browses the Hub; 'downloaded' lists what is actually on disk.
  const [view, setView] = useState('search');
  const [localModels, setLocalModels] = useState([]);
  const [deletingModel, setDeletingModel] = useState(null);
  const [loadingLocal, setLoadingLocal] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  // No size restriction by default. A model too big for THIS machine is still
  // a valid download - it can be fine-tuned or served across a cudawebDC
  // cluster, or simply pulled now and used on a bigger node later.
  const [minSize, setMinSize] = useState('');
  const [maxSize, setMaxSize] = useState('');
  const [sortBy, setSortBy] = useState('downloads');
  const [searchError, setSearchError] = useState(null);
  const [instructionsExpanded, setInstructionsExpanded] = useState(false);

  // Token dialog state
  const [tokenDialogOpen, setTokenDialogOpen] = useState(false);
  const [tokenInput, setTokenInput] = useState('');
  const [tokenSaving, setTokenSaving] = useState(false);
  // Track which downloads are currently being cancelled (button loading/disabled until done)
  const [cancellingIds, setCancellingIds] = useState(() => new Set());
  
  // Use the new Download Manager hook
  const {
    isAvailable: dmAvailable,
    downloads,
    activeDownloads,
    hasToken,
    maskedToken,
    addDownload,
    cancelDownload,
    resumeDownload,
    removeDownload,
    setToken,
    checkDiskSpace,
    isModelDownloading,
    getDownloadByModelId,
    getErrorMessage,
    formatBytes,
    formatTime,
    formatSpeed
  } = useDownloadManager();

  const sizeOptions = [
    { value: '', label: 'Any' },
    { value: '1B', label: '1B' },
    { value: '2B', label: '2B' },
    { value: '3B', label: '3B' },
    { value: '4B', label: '4B' },
    { value: '5B', label: '5B' },
    { value: '7B', label: '7B' },
    { value: '13B', label: '13B' },
    { value: '30B', label: '30B' },
    { value: '70B', label: '70B' },
    { value: '200B', label: '200B+' }
  ];

  // Parse size string to billions for validation (e.g. "2B" -> 2, "5B" -> 5)
  const parseSizeToB = s => {
    if (!s) return null;
    const m = s.toString().match(/(\d+\.?\d*)/);
    return m ? parseFloat(m[1]) : null;
  };

  const searchModels = async (overrides = {}) => {
    const q = overrides.searchQuery !== undefined ? overrides.searchQuery : searchQuery;
    const min = overrides.minSize !== undefined ? overrides.minSize : minSize;
    const max = overrides.maxSize !== undefined ? overrides.maxSize : maxSize;
    const sort = overrides.sortBy !== undefined ? overrides.sortBy : sortBy;

    // Validate Min ≤ Max size before searching
    const minB = parseSizeToB(min);
    const maxB = parseSizeToB(max);
    if (minB != null && maxB != null && minB > maxB) {
      toast.error('Min size must be less than or equal to Max size');
      return;
    }

    if (Object.keys(overrides).length > 0) {
      if (overrides.searchQuery !== undefined) setSearchQuery(overrides.searchQuery);
      if (overrides.minSize !== undefined) setMinSize(overrides.minSize);
      if (overrides.maxSize !== undefined) setMaxSize(overrides.maxSize);
      if (overrides.sortBy !== undefined) setSortBy(overrides.sortBy);
    }

    try {
      setLoading(true);
      const params = new URLSearchParams({
        query: q,
        task: 'text-generation',
        limit: '20',
        sort
      });

      if (min) params.append('minSize', min);
      if (max) params.append('maxSize', max);

      const response = await fetch(`/api/models/huggingface-hub?${params.toString()}`);
      const data = await response.json();

      if (data.success) {
        setSearchError(null);
        setModels(data.models || []);
        if (data.models.length === 0) {
          toast.info('No models found. Try adjusting your filters.');
        }
      } else {
        const errMsg = data.error || 'Failed to search models';
        setSearchError(errMsg);
        setModels([]);
        toast.error(errMsg);
      }
    } catch (error) {
      console.error('Error searching models:', error);
      setSearchError(error.message || 'Failed to search models');
      toast.error('Failed to search models');
      setModels([]);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    // Auto-search on mount with no size filter - show everything
    searchModels();
  }, []);

  // Scan what is on disk. Same endpoint the Training tab, Projects settings
  // and cudawebDC use, so all four views agree on what "downloaded" means.
  /**
   * Delete a downloaded model from disk.
   *
   * Confirmed first, because it is several gigabytes and not recoverable
   * without downloading again. Incomplete downloads are the other reason this
   * exists: a directory with a config and no weights shows up in every model
   * list and only reveals itself at load time, and there was no way to clear
   * one from inside the app.
   */
  const deleteLocalModel = async (model) => {
    const id = model.modelName || model.modelId || model.path;
    const incomplete = model.isComplete === false;
    const confirmed = window.confirm(
      incomplete
        ? `Remove the incomplete download "${id}"?\n\nIts files are unusable until it is downloaded again.`
        : `Delete "${id}" from this machine?\n\nThe files are removed from disk. You can download it again later.`
    );
    if (!confirmed) return;

    setDeletingModel(id);
    try {
      const res = await fetch('/api/models/local-huggingface/delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ modelId: id, modelPath: model.path })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      toast.success(
        data.freedGb > 0.01 ? `Deleted ${id} — freed ${data.freedGb} GB` : `Deleted ${id}`
      );
      loadDownloaded();
    } catch (err) {
      toast.error(`Could not delete: ${err.message}`);
    } finally {
      setDeletingModel(null);
    }
  };

  const loadDownloaded = async () => {
    setLoadingLocal(true);
    try {
      const res = await fetch('/api/models/local-huggingface?trainableOnly=false&includeIncomplete=true');
      const data = await res.json();
      const list = Array.isArray(data) ? data : data.models || [];
      setLocalModels(list);
      // Keep the badge on Hub results in sync with reality.
      setDownloadedModels(new Set(list.filter(m => m.isComplete !== false).map(m => m.modelName || m.modelId)));
    } catch (err) {
      toast.error(`Could not read local models: ${err.message}`);
      setLocalModels([]);
    } finally {
      setLoadingLocal(false);
    }
  };

  useEffect(() => {
    loadDownloaded();
  }, []);

  const handleSearch = () => {
    searchModels();
  };

  const handleKeyPress = e => {
    if (e.key === 'Enter') {
      handleSearch();
    }
  };

  const handleClearFilters = () => {
    setSearchError(null);
    searchModels({ searchQuery: '', minSize: '', maxSize: '', sortBy: 'downloads' });
  };

  const copyModelId = modelId => {
    navigator.clipboard.writeText(modelId);
    toast.success('Model ID copied to clipboard');
  };

  const getDownloadCommand = modelId => {
    return `huggingface-cli download ${modelId} --local-dir ./models/${modelId.split('/').pop()}`;
  };

  const copyDownloadCommand = modelId => {
    const command = getDownloadCommand(modelId);
    navigator.clipboard.writeText(command);
    toast.success('Download command copied to clipboard!');
  };

  // Helper function to normalize model ID (handles both id and modelId)
  const getModelId = model => model?.modelId || model?.id || null;

  // Handle token dialog
  const handleOpenTokenDialog = () => {
    setTokenInput('');
    setTokenDialogOpen(true);
  };

  const handleSaveToken = async () => {
    if (!tokenInput.trim()) {
      toast.error('Please enter a valid token');
      return;
    }

    setTokenSaving(true);
    try {
      const result = await setToken(tokenInput.trim());
      if (result.success) {
        toast.success('Hugging Face token saved successfully');
        setTokenDialogOpen(false);
        setTokenInput('');
      } else {
        toast.error(`Failed to save token: ${result.error}`);
      }
    } finally {
      setTokenSaving(false);
    }
  };

  // Handle download with new Download Manager
  const handleDirectDownload = async modelId => {
    if (!dmAvailable) {
      toast.error('Download Manager is only available in the desktop app');
      return;
    }

    // Check disk space before starting (when available)
    if (checkDiskSpace) {
      try {
        const space = await checkDiskSpace(modelId);
        if (space && (space.success === false || space.sufficient === false)) {
          const msg = space.error || 'Not enough disk space for this model';
          toast.error(msg);
          return;
        }
      } catch (e) {
        console.warn('Disk space check failed, proceeding:', e);
      }
    }

    try {
      toast.info(`Adding ${modelId} to download queue...`);
      const result = await addDownload(modelId);

      if (result.success) {
        toast.success(`Download started for ${modelId}`);
      } else {
        // Check if it's an error that needs token
        if (result.error?.includes('queue') || result.item) {
          toast.info('Model is already in the download queue');
        } else {
          toast.error(`Failed to start download: ${result.error || 'Unknown error'}`);
        }
      }
    } catch (error) {
      console.error('Error starting download:', error);
      toast.error(`Failed to start download: ${error.message}`);
    }
  };

  // Handle cancel download - button stays loading/disabled until cancel completes
  const handleCancelDownload = (downloadId, modelId) => {
    setCancellingIds(prev => new Set(prev).add(downloadId));
    toast.info(`Cancelling ${modelId}...`);
    cancelDownload(downloadId)
      .then(result => {
        if (result.success) {
          toast.success(`Download cancelled: ${modelId}`);
        } else {
          toast.error(`Failed to cancel: ${result.error}`);
        }
      })
      .catch(error => {
        toast.error(`Failed to cancel: ${error.message}`);
      })
      .finally(() => {
        setCancellingIds(prev => {
          const next = new Set(prev);
          next.delete(downloadId);
          return next;
        });
      });
  };

  // Handle resume download
  const handleResumeDownload = async (downloadId, modelId) => {
    try {
      const result = await resumeDownload(downloadId);
      if (result.success) {
        toast.info(`Download resumed: ${modelId}`);
      } else {
        toast.error(`Failed to resume: ${result.error}`);
      }
    } catch (error) {
      toast.error(`Failed to resume: ${error.message}`);
    }
  };

  // Check if a model is downloaded
  const checkModelDownloaded = async modelId => {
    if (typeof window === 'undefined' || !window.electron?.hf?.checkModelDownloaded) {
      return;
    }

    try {
      const result = await window.electron.hf.checkModelDownloaded(modelId);
      if (result.success && result.downloaded) {
        setDownloadedModels(prev => new Set([...prev, modelId]));
      } else {
        setDownloadedModels(prev => {
          const next = new Set(prev);
          next.delete(modelId);
          return next;
        });
      }
    } catch (error) {
      console.error('Failed to check if model is downloaded:', error);
    }
  };

  // Check downloaded status for all models when they're loaded
  useEffect(() => {
    if (models.length > 0 && typeof window !== 'undefined' && window.electron?.hf?.checkModelDownloaded) {
      models.forEach(model => {
        const modelId = getModelId(model);
        if (modelId) {
          checkModelDownloaded(modelId);
        }
      });
    }
  }, [models]);

  return (
    <Box sx={{ bgcolor: theme.palette.background.default, minHeight: '100vh' }}>
      <Navbar projects={[]} currentProject={null} />
      <Container maxWidth="xl" sx={{ py: 4 }}>
        {/* Web-only: direct download not available */}
        {!dmAvailable && (
          <Alert severity="info" sx={{ mb: 2 }} icon={<InfoIcon />}>
            Direct download is only available in the desktop app. You can still search models and copy the download
            command to use in your terminal.
          </Alert>
        )}

        {searchError && (
          <Alert
            severity="error"
            sx={{ mb: 2 }}
            action={
              <Button color="inherit" size="small" onClick={() => { setSearchError(null); handleSearch(); }}>
                Retry
              </Button>
            }
          >
            {searchError}
          </Alert>
        )}

        <Box sx={{ mb: 4 }}>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, mb: 1 }}>
            <Box
              sx={{
                p: 1.5,
                borderRadius: 2,
                background: `linear-gradient(135deg, ${alpha(theme.palette.primary.main, 0.1)} 0%, ${alpha(
                  theme.palette.primary.main,
                  0.05
                )} 100%)`
              }}>
              <PsychologyIcon sx={{ fontSize: 32, color: theme.palette.primary.main }} />
            </Box>
            <Box>
              <Typography variant="h4" sx={{ fontWeight: 700, mb: 0.5 }}>
                Hugging Face Model Browser
              </Typography>
              <Typography variant="body2" color="text.secondary">
                Browse and discover models for training. Recommended: 2B-5B models for mid-range machines.
              </Typography>
            </Box>
          </Box>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, mt: 1, ml: 1 }}>
            {models.length > 0 && (
              <Typography variant="body2" color="text.secondary">
                Found {models.length} model{models.length !== 1 ? 's' : ''}
              </Typography>
            )}
            
            {/* HF Token indicator */}
            {dmAvailable && (
              <Tooltip title={hasToken ? `Token configured: ${maskedToken}` : 'Add HF token for gated models'}>
                <Chip
                  icon={<KeyIcon sx={{ fontSize: 16 }} />}
                  label={hasToken ? 'Token Set' : 'Add Token'}
                  size="small"
                  color={hasToken ? 'success' : 'default'}
                  variant={hasToken ? 'filled' : 'outlined'}
                  onClick={handleOpenTokenDialog}
                  sx={{ cursor: 'pointer' }}
                />
              </Tooltip>
            )}
            
            {/* Active downloads indicator */}
            {activeDownloads.length > 0 && (
              <Chip
                icon={<DownloadIcon sx={{ fontSize: 16 }} />}
                label={`${activeDownloads.length} downloading`}
                size="small"
                color="primary"
                variant="outlined"
              />
            )}
          </Box>
        </Box>

        {/* Search and Filters */}
        <Paper
          sx={{
            p: 3,
            mb: 3,
            background: `linear-gradient(135deg, ${alpha(theme.palette.background.paper, 1)} 0%, ${alpha(
              theme.palette.primary.main,
              0.02
            )} 100%)`,
            border: `1px solid ${alpha(theme.palette.divider, 0.5)}`
          }}>
          {/* Browse the Hub, or list what is already on disk. */}
          <Stack direction="row" spacing={1} sx={{ mb: 2 }} alignItems="center">
            <Button
              variant={view === 'search' ? 'contained' : 'outlined'}
              startIcon={<SearchIcon />}
              onClick={() => setView('search')}>
              Search Hugging Face
            </Button>
            <Button
              variant={view === 'downloaded' ? 'contained' : 'outlined'}
              startIcon={<StorageIcon />}
              onClick={() => { setView('downloaded'); loadDownloaded(); }}>
              Downloaded Models
              {localModels.length > 0 && (
                <Chip size="small" label={localModels.length} sx={{ ml: 1 }} />
              )}
            </Button>
            {view === 'downloaded' && (
              <Button size="small" onClick={loadDownloaded} disabled={loadingLocal}>
                Rescan
              </Button>
            )}
          </Stack>

          <Stack spacing={3} sx={{ display: view === 'search' ? 'flex' : 'none' }}>
            <Box sx={{ display: 'flex', gap: 2, alignItems: 'center' }}>
              <TextField
                fullWidth
                label="Search Models"
                placeholder="e.g., llama, mistral, phi, qwen"
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
                onKeyPress={handleKeyPress}
                InputProps={{
                  startAdornment: <SearchIcon sx={{ mr: 1, color: 'text.secondary' }} />
                }}
                sx={{
                  '& .MuiOutlinedInput-root': {
                    bgcolor: theme.palette.background.default
                  }
                }}
              />
              <Button
                variant="contained"
                onClick={handleSearch}
                disabled={loading}
                startIcon={loading ? <CircularProgress size={20} /> : <SearchIcon />}
                sx={{
                  minWidth: 120,
                  fontWeight: 600,
                  textTransform: 'none',
                  background: `linear-gradient(135deg, ${theme.palette.primary.main} 0%, ${theme.palette.primary.dark} 100%)`,
                  '&:hover': {
                    background: `linear-gradient(135deg, ${theme.palette.primary.dark} 0%, ${theme.palette.primary.main} 100%)`
                  }
                }}>
                Search
              </Button>
            </Box>

            <Box sx={{ display: 'flex', gap: 2, flexWrap: 'wrap', alignItems: 'center' }}>
              <FilterListIcon sx={{ color: 'text.secondary' }} />
              <FormControl size="small" sx={{ minWidth: 120 }}>
                <InputLabel>Min Size</InputLabel>
                <Select value={minSize} label="Min Size" onChange={e => setMinSize(e.target.value)}>
                  {sizeOptions.map(opt => (
                    <MenuItem key={opt.value} value={opt.value}>
                      {opt.label}
                    </MenuItem>
                  ))}
                </Select>
              </FormControl>
              <FormControl size="small" sx={{ minWidth: 120 }}>
                <InputLabel>Max Size</InputLabel>
                <Select value={maxSize} label="Max Size" onChange={e => setMaxSize(e.target.value)}>
                  {sizeOptions.map(opt => (
                    <MenuItem key={opt.value} value={opt.value}>
                      {opt.label}
                    </MenuItem>
                  ))}
                </Select>
              </FormControl>
              <FormControl size="small" sx={{ minWidth: 150 }}>
                <InputLabel>Sort By</InputLabel>
                <Select value={sortBy} label="Sort By" onChange={e => setSortBy(e.target.value)}>
                  <MenuItem value="downloads">Most Downloads</MenuItem>
                  <MenuItem value="likes">Most Likes</MenuItem>
                  <MenuItem value="updated">Recently Updated</MenuItem>
                </Select>
              </FormControl>
              <Button variant="outlined" size="small" onClick={handleSearch} disabled={loading}>
                Apply Filters
              </Button>
              <Button variant="text" size="small" onClick={handleClearFilters} disabled={loading} sx={{ textTransform: 'none' }}>
                Clear filters
              </Button>
            </Box>

            <Alert severity="info" icon={<InfoIcon />}>
              <Typography variant="body2">
                <strong>No size limit.</strong> Any model on the Hub can be downloaded, regardless of this
                machine's VRAM - large models can be served or fine-tuned across a cudawebDC cluster, or moved to
                a bigger node. For local single-GPU work, 2B-8B is the comfortable range on a 6-12 GB card.
              </Typography>
            </Alert>
          </Stack>
        </Paper>

        {/* Downloaded models — what is actually on disk. */}
        {view === 'downloaded' && (
          <Paper sx={{ p: 2 }}>
            {loadingLocal ? (
              <Box sx={{ display: 'flex', justifyContent: 'center', py: 6 }}>
                <CircularProgress />
              </Box>
            ) : localModels.length === 0 ? (
              <Box sx={{ textAlign: 'center', py: 6 }}>
                <StorageIcon sx={{ fontSize: 48, color: 'text.disabled', mb: 1 }} />
                <Typography color="text.secondary" gutterBottom>
                  No models downloaded yet.
                </Typography>
                <Button variant="outlined" onClick={() => setView('search')} startIcon={<SearchIcon />}>
                  Search Hugging Face
                </Button>
              </Box>
            ) : (
              <List dense>
                {localModels.map((m) => {
                  const id = m.modelName || m.modelId || m.path;
                  const incomplete = m.isComplete === false;
                  const vision = /(^|[-_/])(vl|vision|llava|pixtral|internvl|moondream|idefics)([-_/]|$)/i.test(id);
                  return (
                    <ListItem
                      key={m.path || id}
                      divider
                      secondaryAction={
                        <Stack direction="row" spacing={1} alignItems="center">
                          <Chip
                            size="small"
                            label={vision ? 'vision' : 'language'}
                            color={vision ? 'secondary' : 'default'}
                            variant="outlined"
                          />
                          {m.size && m.size !== 'Unknown' && (
                            <Chip size="small" label={m.size} variant="outlined" />
                          )}
                          {incomplete ? (
                            <Chip size="small" label="incomplete" color="warning" />
                          ) : (
                            <Chip size="small" label="ready" color="success" />
                          )}
                          <Tooltip title={incomplete ? 'Remove incomplete download' : 'Delete from disk'}>
                            <span>
                              <IconButton
                                size="small"
                                color="error"
                                disabled={deletingModel === id}
                                onClick={() => deleteLocalModel(m)}
                                aria-label={`Delete ${id}`}
                              >
                                <DeleteOutlineIcon fontSize="small" />
                              </IconButton>
                            </span>
                          </Tooltip>
                        </Stack>
                      }>
                      <ListItemText
                        primary={id}
                        secondary={
                          incomplete
                            ? 'Download did not finish — re-download before using this model'
                            : m.path
                        }
                        primaryTypographyProps={{ fontWeight: 500 }}
                        secondaryTypographyProps={{
                          sx: { fontFamily: incomplete ? 'inherit' : 'monospace', fontSize: 12 }
                        }}
                      />
                    </ListItem>
                  );
                })}
              </List>
            )}
            <Alert severity="info" sx={{ mt: 2 }}>
              These are the models available to the Training tab, Projects settings and cudawebDC.
              Only models marked <strong>ready</strong> can be loaded — an incomplete download fails
              part-way through loading.
            </Alert>
          </Paper>
        )}

        {/* Results */}
        {view === 'search' && (loading && models.length === 0 ? (
          <Box
            sx={{
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              py: 8,
              gap: 2
            }}>
            <CircularProgress size={48} />
            <Typography variant="body1" color="text.secondary">
              Searching models...
            </Typography>
          </Box>
        ) : models.length === 0 ? (
          <Paper
            sx={{
              p: 6,
              textAlign: 'center',
              background: `linear-gradient(135deg, ${alpha(theme.palette.primary.main, 0.02)} 0%, ${alpha(
                theme.palette.background.paper,
                1
              )} 100%)`,
              border: `1px dashed ${alpha(theme.palette.divider, 0.5)}`
            }}>
            <PsychologyIcon sx={{ fontSize: 64, color: theme.palette.text.disabled, mb: 2 }} />
            <Typography variant="h6" color="text.secondary" gutterBottom>
              No models found
            </Typography>
            <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
              {searchQuery.trim()
                ? `No models found for "${searchQuery.trim()}". Try different keywords or a wider size range.`
                : 'Try adjusting your search query or filters.'}
            </Typography>
            <Stack direction="row" spacing={1} justifyContent="center" flexWrap="wrap">
              <Button variant="outlined" onClick={handleSearch} startIcon={<SearchIcon />}>
                Search Again
              </Button>
              <Button variant="text" onClick={handleClearFilters}>
                Clear filters
              </Button>
            </Stack>
          </Paper>
        ) : (
          <Grid container spacing={3}>
            {models.map(model => {
              const formatNumber = num => {
                if (num >= 1000000) return `${(num / 1000000).toFixed(1)}M`;
                if (num >= 1000) return `${(num / 1000).toFixed(1)}k`;
                return num.toString();
              };

              const getSizeColor = size => {
                if (!size || size === 'Unknown') return 'default';
                const sizeNum = parseFloat(size);
                if (sizeNum <= 2) return 'success';
                if (sizeNum <= 5) return 'info';
                if (sizeNum <= 7) return 'warning';
                return 'error';
              };

              return (
                <Grid item xs={12} sm={6} md={4} lg={3} key={model.id}>
                  <Card
                    sx={{
                      height: '100%',
                      display: 'flex',
                      flexDirection: 'column',
                      position: 'relative',
                      overflow: 'visible',
                      background: `linear-gradient(135deg, ${alpha(theme.palette.primary.main, 0.02)} 0%, ${alpha(
                        theme.palette.background.paper,
                        1
                      )} 100%)`,
                      border: `1px solid ${alpha(theme.palette.divider, 0.5)}`,
                      transition: 'all 0.3s cubic-bezier(0.4, 0, 0.2, 1)',
                      '&:hover': {
                        transform: 'translateY(-8px) scale(1.02)',
                        boxShadow: `0 12px 24px ${alpha(theme.palette.primary.main, 0.15)}`,
                        borderColor: alpha(theme.palette.primary.main, 0.3)
                      }
                    }}>
                    {/* Downloaded Badge - Top Left */}
                    {(() => {
                      const modelId = getModelId(model);
                      const isDownloaded = downloadedModels.has(modelId);
                      if (isDownloaded) {
                        return (
                          <Chip
                            icon={<CheckCircleIcon sx={{ fontSize: 14 }} />}
                            label="Downloaded"
                            size="small"
                            color="success"
                            sx={{
                              position: 'absolute',
                              top: 12,
                              left: 12,
                              fontWeight: 600,
                              fontSize: '0.75rem',
                              height: 24,
                              zIndex: 2,
                              boxShadow: theme.shadows[3],
                              bgcolor: theme.palette.success.main,
                              color: theme.palette.success.contrastText,
                              '& .MuiChip-icon': {
                                color: theme.palette.success.contrastText
                              }
                            }}
                          />
                        );
                      }
                      return null;
                    })()}
                    
                    {/* Size Badge - Top Right */}
                    {model.size && model.size !== 'Unknown' && (
                      <Chip
                        icon={<MemoryIcon sx={{ fontSize: 14 }} />}
                        label={model.size}
                        size="small"
                        color={getSizeColor(model.size)}
                        sx={{
                          position: 'absolute',
                          top: 12,
                          right: 12,
                          fontWeight: 600,
                          fontSize: '0.75rem',
                          height: 24,
                          zIndex: 1,
                          boxShadow: theme.shadows[2]
                        }}
                      />
                    )}

                    <CardContent sx={{ flexGrow: 1, display: 'flex', flexDirection: 'column', p: 2.5 }}>
                      {/* Model Name & Author */}
                      <Box sx={{ 
                        mb: 2, 
                        pr: model.size && model.size !== 'Unknown' ? 6 : 0,
                        pl: downloadedModels.has(getModelId(model)) ? 6 : 0
                      }}>
                        <Typography
                          variant="h6"
                          sx={{
                            fontWeight: 700,
                            fontSize: '1.1rem',
                            mb: 0.5,
                            lineHeight: 1.3,
                            background: `linear-gradient(135deg, ${theme.palette.text.primary} 0%, ${alpha(
                              theme.palette.text.primary,
                              0.7
                            )} 100%)`,
                            backgroundClip: 'text',
                            WebkitBackgroundClip: 'text',
                            WebkitTextFillColor: 'transparent'
                          }}>
                          {model.modelName}
                        </Typography>
                        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
                          <Typography
                            variant="caption"
                            sx={{
                              color: theme.palette.text.secondary,
                              fontWeight: 500,
                              fontSize: '0.75rem'
                            }}>
                            by {model.author}
                          </Typography>
                        </Box>
                      </Box>

                      {/* Stats Row */}
                      <Box
                        sx={{
                          display: 'flex',
                          gap: 1.5,
                          mb: 2,
                          flexWrap: 'wrap',
                          alignItems: 'center'
                        }}>
                        <Box
                          sx={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 0.5,
                            px: 1,
                            py: 0.5,
                            borderRadius: 1,
                            bgcolor: alpha(theme.palette.primary.main, 0.08)
                          }}>
                          <TrendingUpIcon sx={{ fontSize: 14, color: theme.palette.primary.main }} />
                          <Typography variant="caption" sx={{ fontWeight: 600, fontSize: '0.7rem' }}>
                            {formatNumber(model.downloads)}
                          </Typography>
                        </Box>
                        {model.likes > 0 && (
                          <Box
                            sx={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: 0.5,
                              px: 1,
                              py: 0.5,
                              borderRadius: 1,
                              bgcolor: alpha(theme.palette.error.main, 0.08)
                            }}>
                            <FavoriteIcon sx={{ fontSize: 14, color: theme.palette.error.main }} />
                            <Typography variant="caption" sx={{ fontWeight: 600, fontSize: '0.7rem' }}>
                              {formatNumber(model.likes)}
                            </Typography>
                          </Box>
                        )}
                        {model.tags && model.tags.includes('causal-lm') && (
                          <Chip
                            label="Causal LM"
                            size="small"
                            sx={{
                              height: 20,
                              fontSize: '0.65rem',
                              bgcolor: alpha(theme.palette.success.main, 0.1),
                              color: theme.palette.success.main,
                              fontWeight: 600
                            }}
                          />
                        )}
                      </Box>

                      {/* Model ID (truncated) + copy */}
                      <Box
                        sx={{
                          mb: 2,
                          p: 1,
                          pl: 1.5,
                          pr: 0.5,
                          borderRadius: 1,
                          bgcolor: alpha(theme.palette.background.default, 0.5),
                          border: `1px solid ${alpha(theme.palette.divider, 0.3)}`,
                          display: 'flex',
                          alignItems: 'flex-start',
                          gap: 0.5
                        }}>
                        <Typography
                          variant="caption"
                          sx={{
                            fontFamily: 'monospace',
                            fontSize: '0.7rem',
                            color: theme.palette.text.secondary,
                            wordBreak: 'break-all',
                            flex: 1
                          }}>
                          {model.modelId}
                        </Typography>
                        <Tooltip title="Copy model ID">
                          <IconButton
                            size="small"
                            onClick={() => copyModelId(getModelId(model))}
                            sx={{ p: 0.25 }}
                            aria-label="Copy model ID"
                          >
                            <ContentCopyIcon sx={{ fontSize: 14 }} />
                          </IconButton>
                        </Tooltip>
                      </Box>

                      {/* Action Buttons */}
                      <Box sx={{ mt: 'auto', pt: 1.5 }}>
                        <Stack spacing={1}>
                          {(() => {
                            // Normalize model ID using helper function
                            const modelId = getModelId(model);
                            const download = getDownloadByModelId(modelId);
                            const isDownloading = download?.status === DownloadStatus.DOWNLOADING;
                            const isQueued = download?.status === DownloadStatus.QUEUED;
                            const isFailed = download?.status === DownloadStatus.FAILED;
                            const isCancelled = download?.status === DownloadStatus.CANCELLED;
                            const isDownloaded = downloadedModels.has(modelId) || download?.status === DownloadStatus.COMPLETED;
                            const isActive = isDownloading || isQueued;
                            const progress = download?.progress;
                            
                            // Get error info for failed downloads
                            const errorInfo = isFailed ? getErrorMessage(download?.error) : null;
                            const errorCode = download?.error?.code || download?.error?.error_code;
                            const isAuthError = ['GATED_MODEL', 'AUTH_REQUIRED', 'INVALID_TOKEN'].includes(errorCode);

                            return (
                              <>
                                {/* Main download button or status */}
                                {!isActive && !isFailed && !isCancelled && (
                                  <Button
                                    fullWidth
                                    variant={isDownloaded ? 'outlined' : 'contained'}
                                    size="medium"
                                    color={isDownloaded ? 'success' : 'primary'}
                                    startIcon={isDownloaded ? <DoneIcon /> : <DownloadIcon />}
                                    onClick={() => handleDirectDownload(modelId)}
                                    disabled={!dmAvailable}
                                    sx={{
                                      fontWeight: 600,
                                      textTransform: 'none',
                                      py: 1,
                                      ...(isDownloaded ? {} : {
                                        background: `linear-gradient(135deg, ${theme.palette.primary.main} 0%, ${theme.palette.primary.dark} 100%)`,
                                        '&:hover': {
                                          background: `linear-gradient(135deg, ${theme.palette.primary.dark} 0%, ${theme.palette.primary.main} 100%)`,
                                          transform: 'scale(1.02)'
                                        }
                                      }),
                                      '&:disabled': { opacity: 0.6 }
                                    }}
                                    title={!dmAvailable ? 'Download is only available in the desktop app' : undefined}
                                  >
                                    {isDownloaded ? 'Downloaded' : 'Download Model'}
                                  </Button>
                                )}
                                
                                {/* Downloading/Queued state with controls */}
                                {isActive && (
                                  <Box>
                                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 1 }}>
                                      <Box sx={{ flexGrow: 1 }}>
                                        <Typography variant="caption" sx={{ fontWeight: 600 }}>
                                          {isQueued ? 'Queued...' : `Downloading ${progress?.percentage?.toFixed(0) || 0}%`}
                                        </Typography>
                                        {progress && isDownloading && (
                                          <Typography variant="caption" color="text.secondary" sx={{ display: 'block', fontSize: '0.65rem' }}>
                                            {formatBytes(progress.downloadedBytes)} / {formatBytes(progress.totalBytes)}
                                            {progress.speed > 0 && ` · ${formatSpeed(progress.speed)}`}
                                            {progress.eta > 0 && ` · ${formatTime(progress.eta)} left`}
                                          </Typography>
                                        )}
                                      </Box>
                                      <Tooltip title={cancellingIds.has(download.id) ? 'Cancelling...' : 'Cancel'}>
                                        <span>
                                          <IconButton 
                                            size="small" 
                                            color="error"
                                            onClick={() => handleCancelDownload(download.id, modelId)}
                                            disabled={cancellingIds.has(download.id)}
                                            aria-label="Cancel download"
                                          >
                                            {cancellingIds.has(download.id) ? (
                                              <CircularProgress size={18} color="inherit" />
                                            ) : (
                                              <CancelIcon fontSize="small" />
                                            )}
                                          </IconButton>
                                        </span>
                                      </Tooltip>
                                    </Box>
                                    <LinearProgress
                                      variant={isQueued ? 'indeterminate' : 'determinate'}
                                      value={progress?.percentage || 0}
                                      role="progressbar"
                                      aria-valuenow={isQueued ? undefined : (progress?.percentage ?? 0)}
                                      aria-valuemin={0}
                                      aria-valuemax={100}
                                      aria-label={isQueued ? 'Download queued' : `Download progress ${Math.round(progress?.percentage || 0)}%`}
                                      sx={{ 
                                        height: 6, 
                                        borderRadius: 3,
                                        ...(progress?.isStuck && {
                                          '& .MuiLinearProgress-bar': {
                                            backgroundColor: theme.palette.warning.main
                                          }
                                        })
                                      }}
                                    />
                                    {progress?.isStuck && (
                                      <Typography variant="caption" color="warning.main" sx={{ mt: 0.5, display: 'block', fontSize: '0.65rem' }}>
                                        Download may be stuck - check network
                                      </Typography>
                                    )}
                                  </Box>
                                )}
                                
                                {/* Cancelled state — completed files are skipped on retry; last file may restart */}
                                {isCancelled && (
                                  <Box>
                                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 1 }}>
                                      <Typography variant="caption" sx={{ fontWeight: 600, flexGrow: 1 }}>
                                        {progress?.filesCompleted != null && progress?.filesTotal != null
                                          ? `${progress.filesCompleted}/${progress.filesTotal} files complete`
                                          : `Cancelled at ${progress?.percentage?.toFixed(0) || 0}%`}
                                      </Typography>
                                    </Box>
                                    <LinearProgress
                                      variant="determinate"
                                      value={progress?.percentage || 0}
                                      sx={{ height: 6, borderRadius: 3, opacity: 0.5, mb: 1 }}
                                    />
                                    <Button
                                      fullWidth
                                      variant="contained"
                                      size="medium"
                                      color="primary"
                                      startIcon={<PlayArrowIcon />}
                                      onClick={() => handleDirectDownload(modelId)}
                                      disabled={!dmAvailable}
                                      sx={{ fontWeight: 600, textTransform: 'none', py: 1 }}
                                      title="Completed files are skipped; remaining files may resume where supported."
                                    >
                                      Download again
                                    </Button>
                                  </Box>
                                )}
                                
                                {/* Failed state */}
                                {isFailed && (
                                  <Box>
                                    <Alert 
                                      severity="error" 
                                      sx={{ mb: 1, py: 0.5, '& .MuiAlert-message': { fontSize: '0.75rem' } }}
                                      action={
                                        <Tooltip title="Retry">
                                          <IconButton 
                                            size="small" 
                                            onClick={() => handleResumeDownload(download.id, modelId)}
                                          >
                                            <PlayArrowIcon fontSize="small" />
                                          </IconButton>
                                        </Tooltip>
                                      }
                                    >
                                      {errorInfo?.message || 'Download failed'}
                                    </Alert>
                                    {errorInfo?.action && (
                                      <Typography variant="caption" color="text.secondary" sx={{ display: 'block', fontSize: '0.65rem' }}>
                                        {errorInfo.action}
                                      </Typography>
                                    )}
                                    {isAuthError && (
                                      <Button
                                        fullWidth
                                        variant="outlined"
                                        size="small"
                                        startIcon={<KeyIcon />}
                                        onClick={handleOpenTokenDialog}
                                        sx={{ mt: 1, textTransform: 'none' }}
                                      >
                                        Add token
                                      </Button>
                                    )}
                                  </Box>
                                )}
                              </>
                            );
                          })()}
                          <Button
                            fullWidth
                            variant="outlined"
                            size="small"
                            startIcon={<ContentCopyIcon />}
                            onClick={() => copyDownloadCommand(getModelId(model))}
                            sx={{
                              textTransform: 'none',
                              fontWeight: 500
                            }}>
                            Copy Command
                          </Button>
                          <MuiLink
                            href={`https://huggingface.co/${getModelId(model)}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            underline="none">
                            <Button
                              fullWidth
                              variant="text"
                              size="small"
                              startIcon={<OpenInNewIcon />}
                              sx={{
                                textTransform: 'none',
                                fontWeight: 500,
                                color: theme.palette.text.secondary,
                                '&:hover': {
                                  bgcolor: alpha(theme.palette.primary.main, 0.08),
                                  color: theme.palette.primary.main
                                }
                              }}>
                              View on HF Hub
                            </Button>
                          </MuiLink>
                        </Stack>
                      </Box>
                    </CardContent>
                  </Card>
                </Grid>
              );
            })}
          </Grid>
        ))}

        {/* Download Instructions (collapsible) - search view only */}
        {view === 'search' && models.length > 0 && (
          <Paper sx={{ mt: 4, bgcolor: alpha(theme.palette.info.main, 0.1), overflow: 'hidden' }}>
            <Button
              fullWidth
              onClick={() => setInstructionsExpanded(prev => !prev)}
              endIcon={instructionsExpanded ? <ExpandLessIcon /> : <ExpandMoreIcon />}
              sx={{
                justifyContent: 'space-between',
                py: 1.5,
                px: 3,
                textTransform: 'none',
                fontWeight: 600
              }}
              aria-expanded={instructionsExpanded}
            >
              How to Download Models
            </Button>
            <Collapse in={instructionsExpanded}>
              <Box sx={{ px: 3, pb: 3 }}>
                {typeof window !== 'undefined' && window.electron?.hf?.downloadModel ? (
              <>
                <Typography variant="body2" paragraph>
                  <strong>Method 1: Direct Download (Recommended)</strong>
                </Typography>
                <Typography variant="body2" paragraph sx={{ pl: 2 }}>
                  1. Click the "Download Model" button on any model card above
                </Typography>
                <Typography variant="body2" paragraph sx={{ pl: 2 }}>
                  2. The model will be downloaded automatically using Python
                </Typography>
                <Typography variant="body2" paragraph sx={{ pl: 2 }}>
                  3. The model will be saved to the application data directory:
                </Typography>
                <Typography variant="body2" paragraph sx={{ pl: 4, fontFamily: 'monospace', fontSize: '0.875rem' }}>
                  • macOS: <code>~/Library/Application Support/cudaweb/models/downloaded/</code>
                  <br />• Linux: <code>~/.local/share/cudaweb/models/downloaded/</code>
                  <br />• Windows: <code>%APPDATA%\cudaweb\models\downloaded\</code>
                </Typography>
                <Typography variant="body2" paragraph sx={{ pl: 2 }}>
                  4. Go to the Training page and click "Refresh Models" to see your downloaded model
                </Typography>
                <Divider sx={{ my: 2 }} />
                <Typography variant="body2" paragraph>
                  <strong>Method 2: Command Line</strong>
                </Typography>
                <Typography variant="body2" paragraph sx={{ pl: 2 }}>
                  1. Copy the download command from any model card above
                </Typography>
                <Typography variant="body2" paragraph sx={{ pl: 2 }}>
                  2. Run it in your terminal to download the model locally
                </Typography>
                <Typography variant="body2" paragraph sx={{ pl: 2 }}>
                  3. The model will be saved to <code>./models/</code> directory
                </Typography>
              </>
            ) : (
              <>
                <Typography variant="body2" paragraph>
                  1. Copy the download command from any model card above
                </Typography>
                <Typography variant="body2" paragraph>
                  2. Run it in your terminal to download the model locally
                </Typography>
                <Typography variant="body2" paragraph>
                  3. The model will be saved to <code>./models/</code> directory
                </Typography>
                <Typography variant="body2" paragraph>
                  4. Go to the Training page and click "Refresh Models" to see your downloaded model
                </Typography>
              </>
            )}
                <Typography variant="body2" color="text.secondary" sx={{ mt: 2 }}>
                  <strong>Note:</strong> For command-line downloads, make sure you have{' '}
                  <MuiLink href="https://huggingface.co/docs/huggingface_hub/installation" target="_blank">
                    huggingface-cli
                  </MuiLink>{' '}
                  installed. Some models may require authentication. Direct download requires Python with the{' '}
                  <code>huggingface_hub</code> library installed.
                </Typography>

                {/* Token info */}
                {dmAvailable && (
                  <Box sx={{ mt: 2, p: 2, bgcolor: alpha(theme.palette.warning.main, 0.1), borderRadius: 1 }}>
                    <Typography variant="body2" sx={{ fontWeight: 600, mb: 1 }}>
                      <KeyIcon sx={{ fontSize: 16, mr: 0.5, verticalAlign: 'text-bottom' }} />
                      Gated Models (Llama, Mistral, etc.)
                    </Typography>
                    <Typography variant="body2" color="text.secondary">
                      Some models require you to accept a license on Hugging Face and use an access token.
                      {hasToken ? (
                        <> Your token is configured ({maskedToken}).</>
                      ) : (
                        <> Click the "Add Token" button above to configure your Hugging Face token.</>
                      )}
                    </Typography>
                  </Box>
                )}
              </Box>
            </Collapse>
          </Paper>
        )}
      </Container>
      
      {/* HF Token Dialog */}
      <Dialog open={tokenDialogOpen} onClose={() => setTokenDialogOpen(false)} maxWidth="sm" fullWidth>
        <DialogTitle>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
            <KeyIcon color="primary" />
            Hugging Face Token
          </Box>
        </DialogTitle>
        <DialogContent>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
            Some models on Hugging Face (like Llama, Mistral, etc.) require authentication.
            You need to:
          </Typography>
          <Typography variant="body2" component="ol" sx={{ mb: 2, pl: 2 }}>
            <li>Create an account on <MuiLink href="https://huggingface.co" target="_blank">huggingface.co</MuiLink></li>
            <li>Accept the license for gated models you want to use</li>
            <li>Generate an access token at <MuiLink href="https://huggingface.co/settings/tokens" target="_blank">huggingface.co/settings/tokens</MuiLink></li>
            <li>Paste the token below</li>
          </Typography>
          <TextField
            fullWidth
            label="Access Token"
            placeholder="hf_..."
            type="password"
            value={tokenInput}
            onChange={e => setTokenInput(e.target.value)}
            helperText={hasToken ? `Current token: ${maskedToken}` : 'No token configured'}
            sx={{ mt: 1 }}
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setTokenDialogOpen(false)} disabled={tokenSaving}>
            Cancel
          </Button>
          <Button
            onClick={handleSaveToken}
            variant="contained"
            disabled={!tokenInput.trim() || tokenSaving}
            startIcon={tokenSaving ? <CircularProgress size={18} color="inherit" /> : null}
          >
            {tokenSaving ? 'Saving...' : 'Save Token'}
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
}

