'use client';

import {
  Accordion,
  AccordionDetails,
  AccordionSummary,
  Alert,
  Box,
  Button,
  Checkbox,
  Chip,
  CircularProgress,
  Container,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  FormControl,
  FormControlLabel,
  FormHelperText,
  FormLabel,
  Grid,
  IconButton,
  InputLabel,
  LinearProgress,
  MenuItem,
  Paper,
  Radio,
  RadioGroup,
  Select,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  TextField,
  Tooltip,
  Typography,
  alpha,
  useTheme
} from '@mui/material';
import TrainingJobCard, { getStatusColor, getStatusLabel } from '@/components/training/TrainingJobCard';
import { checkIpcConnection, isTrainingIpcAvailable } from '@/lib/util/checkIpcConnection';
import { useEffect, useMemo, useState } from 'react';

import DatasetIcon from '@mui/icons-material/Dataset';
import DeleteIcon from '@mui/icons-material/Delete';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import InfoIcon from '@mui/icons-material/Info';
import Navbar from '@/components/Navbar/index';
import PlayArrowIcon from '@mui/icons-material/PlayArrow';
import PsychologyIcon from '@mui/icons-material/Psychology';
import SettingsIcon from '@mui/icons-material/Settings';
import SystemInfoModal from '@/components/common/SystemInfoModal';
import SystemResourcesMonitor from '@/components/training/SystemResourcesMonitor';
import TrainingDatasetMappingDialog from '@/components/training/TrainingDatasetMappingDialog';
import TrainingDetailsDialog from '@/components/training/TrainingDetailsDialog';
import { toast } from 'sonner';
import { useGlobalModels } from './hooks/useGlobalModels';
import { useTrainingJobs } from './hooks/useTrainingJobs';
import { useTranslation } from 'react-i18next';

export default function TrainPage() {
  const theme = useTheme();
  const { t } = useTranslation();
  const { models, totalDiscovered, loading: modelsLoading, error: modelsError, refresh: refetchModels } = useGlobalModels();
  const {
    trainingJobs,
    loading: jobsLoading,
    error: jobsError,
    refetch: refetchTrainingJobs,
    pauseTraining,
    cancelTraining,
    deleteTraining,
    resumeTraining,
    metricsHistory,
    getMetricsForTask
  } = useTrainingJobs();
  const [projects, setProjects] = useState([]);
  const [datasets, setDatasets] = useState([]);
  const [loadingProjects, setLoadingProjects] = useState(true);
  const [loadingDatasets, setLoadingDatasets] = useState(true);
  const [selectedProjects, setSelectedProjects] = useState([]);
  const [selectedDatasets, setSelectedDatasets] = useState([]);
  const [selectedModel, setSelectedModel] = useState('');
  const [startingTraining, setStartingTraining] = useState(false);
  // What this run's model will be called. Every trained model was named
  // `Training <base model>`, so a second run against the same base was
  // indistinguishable from the first in the Trained Models list.
  const [trainedModelName, setTrainedModelName] = useState('');
  const [addingLocalModel, setAddingLocalModel] = useState(false);
  const [refreshingModels, setRefreshingModels] = useState(false);
  const [localDatasetFiles, setLocalDatasetFiles] = useState([]);
  const [selectingLocalFiles, setSelectingLocalFiles] = useState(false);
  const [showMappingDialog, setShowMappingDialog] = useState(false);
  const [fieldMappings, setFieldMappings] = useState({});
  const [configPresets, setConfigPresets] = useState(() => {
    // Load presets from localStorage
    if (typeof window !== 'undefined') {
      try {
        const saved = localStorage.getItem('trainingConfigPresets');
        return saved ? JSON.parse(saved) : [];
      } catch (e) {
        return [];
      }
    }
    return [];
  });
  const [showSavePresetDialog, setShowSavePresetDialog] = useState(false);
  const [presetName, setPresetName] = useState('');
  // Only one trainer remains (CUDA/PyTorch). Kept as state so saved task rows
  // that still carry a trainingBackend field round-trip without a migration.
  const [trainingBackend] = useState('pytorch');
  const [trainingConfig, setTrainingConfig] = useState({
    epochs: 3, // Standard for fine-tuning
    batchSize: 4, // Safe default for a 6-8 GB laptop GPU; raise on bigger cards
    learningRate: 0.00002, // 2e-5 - recommended for Alpaca dataset fine-tuning
    validationSplit: 0.2,
    maxLength: 512, // Better quality (was 256)
    // Optimized settings
    useQuantization: true, // QLoRA by default: most consumer cards cannot hold bf16 weights
    quantizationBits: 4, // 4-bit quantization
    quantizationType: 'nf4', // NormalFloat 4-bit
    autoOptimizeBatchSize: true, // Enable auto-optimization by default
    gradientAccumulationSteps: 1, // Will be adjusted by auto-optimization
    vramBudgetRatio: 0.85, // fraction of VRAM the trainer may allocate; rest stays for the desktop
    autoConvertToGGUF: false // Optional; only needed for Ollama. Can convert later from this page or Trained Models.
  });

  // Fetch projects
  useEffect(() => {
    const fetchProjects = async () => {
      try {
        setLoadingProjects(true);
        const response = await fetch('/api/projects');
        if (!response.ok) throw new Error('Failed to fetch projects');
        const data = await response.json();
        setProjects(data);
      } catch (error) {
        console.error('Failed to fetch projects:', error);
        toast.error(t('train.fetchProjectsError', 'Failed to fetch projects'));
      } finally {
        setLoadingProjects(false);
      }
    };

    fetchProjects();
  }, [t]);

  // Fetch datasets from all projects
  useEffect(() => {
    const fetchDatasets = async () => {
      try {
        setLoadingDatasets(true);
        const allDatasets = [];

        // Fetch datasets from all projects in parallel
        const datasetPromises = projects.map(async project => {
          try {
            // Fetch datasets with a large page size to get all of them
            const datasetsResponse = await fetch(`/api/projects/${project.id}/datasets?page=1&size=10000`);
            if (datasetsResponse.ok) {
              const datasetsData = await datasetsResponse.json();
              const projectDatasets = (datasetsData.data || []).map(dataset => ({
                id: dataset.id,
                projectId: project.id,
                projectName: project.name,
                question: dataset.question || '',
                confirmed: dataset.confirmed || false
              }));
              return projectDatasets;
            }
            return [];
          } catch (error) {
            console.error(`Failed to fetch datasets for project ${project.id}:`, error);
            return [];
          }
        });

        const results = await Promise.all(datasetPromises);
        results.forEach(projectDatasets => {
          allDatasets.push(...projectDatasets);
        });

        setDatasets(allDatasets);
      } catch (error) {
        console.error('Failed to fetch datasets:', error);
        toast.error(t('train.fetchDatasetsError', 'Failed to fetch datasets'));
      } finally {
        setLoadingDatasets(false);
      }
    };

    if (projects.length > 0) {
      fetchDatasets();
    } else {
      setLoadingDatasets(false);
    }
  }, [projects, t]);

  // getStatusColor and getStatusLabel are now imported from TrainingJobCard component

  const [selectedJob, setSelectedJob] = useState(null);
  const [detailsDialogOpen, setDetailsDialogOpen] = useState(false);
  const [systemInfoModalOpen, setSystemInfoModalOpen] = useState(false);

  const handleViewDetails = job => {
    setSelectedJob(job);
    setDetailsDialogOpen(true);
  };

  const handleCloseDetails = () => {
    setDetailsDialogOpen(false);
    setSelectedJob(null);
  };

  const handleConvertToGGUF = async taskId => {
    console.log('[TrainPage] handleConvertToGGUF called', {
      taskId,
      hasWindow: typeof window !== 'undefined',
      hasElectron: !!window?.electron,
      hasTraining: !!window?.electron?.training,
      hasConvertToGGUF: !!window?.electron?.training?.convertToGGUF
    });
    
    if (typeof window === 'undefined' || !window.electron?.training?.convertToGGUF) {
      console.error('[TrainPage] GGUF conversion not available', {
        windowUndefined: typeof window === 'undefined',
        electronMissing: !window?.electron,
        trainingMissing: !window?.electron?.training,
        convertToGGUFMissing: !window?.electron?.training?.convertToGGUF
      });
      toast.error('GGUF conversion is only available in Electron desktop app');
      return;
    }

    try {
      console.log('[TrainPage] Calling window.electron.training.convertToGGUF');
      const result = await window.electron.training.convertToGGUF(taskId, 'f16');
      console.log('[TrainPage] Conversion result:', result);
      
      if (result.success) {
        toast.success('GGUF conversion started');
        // Refresh training jobs to show updated status
        await refetchTrainingJobs();
      } else {
        console.error('[TrainPage] Conversion failed:', result.error);
        toast.error(`Failed to start GGUF conversion: ${result.error || 'Unknown error'}`);
      }
    } catch (error) {
      console.error('[TrainPage] Error starting GGUF conversion:', error);
      console.error('[TrainPage] Error stack:', error.stack);
      toast.error(`Error: ${error.message || 'Unknown error'}`);
    }
  };

  const handleRetryTraining = async taskId => {
    const job = trainingJobs.find(j => j.id === taskId);
    if (!job) {
      toast.error('Training job not found');
      return;
    }

    try {
      setStartingTraining(true);

      // Parse job config
      const note = job.note ? JSON.parse(job.note) : {};
      const modelInfo = job.modelInfo ? JSON.parse(job.modelInfo) : {};

      // Get datasets from note
      const datasetIds = note.datasetIds || [];
      const localDatasetFiles = note.localDatasetFiles || [];
      const fieldMappings = note.fieldMappings || {};
      const configToUse = note.trainingConfig || trainingConfig;

      // Get project ID
      let projectId = null;
      if (datasetIds && datasetIds.length > 0) {
        const firstDataset = datasets.find(d => datasetIds.includes(d.id));
        if (firstDataset) {
          projectId = firstDataset.projectId;
        }
      }

      // Start new training with same config
      await handleStartTrainingWithConfig({
        modelInfo,
        datasetIds,
        localDatasetFiles,
        fieldMappings,
        trainingConfig: configToUse,
        taskName: `Retry: ${note.taskName || 'Model Training'}`,
        projectId
      });

      toast.success('Training restarted with same configuration');
    } catch (error) {
      console.error('Error retrying training:', error);
      toast.error(`Failed to retry training: ${error.message || 'Unknown error'}`);
    } finally {
      setStartingTraining(false);
    }
  };

  const handleDuplicateTraining = taskId => {
    const job = trainingJobs.find(j => j.id === taskId);
    if (!job) {
      toast.error('Training job not found');
      return;
    }

    try {
      // Parse job config
      const note = job.note ? JSON.parse(job.note) : {};
      const modelInfo = job.modelInfo ? JSON.parse(job.modelInfo) : {};

      // Pre-fill form with job's config
      if (modelInfo.id) {
        setSelectedModel(modelInfo.id);
      }

      // Set datasets
      if (note.datasetIds && note.datasetIds.length > 0) {
        // Clear local files when loading datasets (mutually exclusive)
        setLocalDatasetFiles([]);
        setSelectedDatasets(note.datasetIds);
      }

      if (note.localDatasetFiles && note.localDatasetFiles.length > 0) {
        // Clear datasets when loading local files (mutually exclusive)
        setSelectedDatasets([]);
        // Only take the first file (single file support)
        const firstFile = note.localDatasetFiles[0];
        setLocalDatasetFiles([
          {
            path: typeof firstFile === 'string' ? firstFile : firstFile.path,
            name: (typeof firstFile === 'string' ? firstFile : firstFile.path).split(/[/\\]/).pop()
          }
        ]);
      }

      // Set field mappings
      if (note.fieldMappings) {
        setFieldMappings(note.fieldMappings);
      }

      // Set training config
      if (note.trainingConfig) {
        setTrainingConfig(note.trainingConfig);
      }

      // Scroll to top to show the form
      window.scrollTo({ top: 0, behavior: 'smooth' });

      toast.success('Training configuration loaded. Review and click "Start Training" to begin.');
    } catch (error) {
      console.error('Error duplicating training:', error);
      toast.error(`Failed to load training configuration: ${error.message || 'Unknown error'}`);
    }
  };

  const handleSavePreset = () => {
    if (presetName && presetName.trim()) {
      const trimmedName = presetName.trim();
      // Check if preset name already exists
      const existingPreset = configPresets.find(p => p.name === trimmedName);
      if (existingPreset) {
        toast.warning(`Preset "${trimmedName}" already exists. Please choose a different name.`);
        return;
      }

      const newPresets = [...configPresets, { name: trimmedName, config: { ...trainingConfig } }];
      setConfigPresets(newPresets);
      localStorage.setItem('trainingConfigPresets', JSON.stringify(newPresets));
      toast.success(`Preset "${trimmedName}" saved`);
      setShowSavePresetDialog(false);
      setPresetName('');
    }
  };

  const handleViewLogs = job => {
    try {
      const note = job.note ? JSON.parse(job.note) : {};
      const logPath =
        note.artifactPaths?.log || note.modelPath
          ? `${note.modelPath || note.artifactPaths?.log}/training_log.txt`
          : null;

      if (!logPath && typeof window !== 'undefined' && window.electron?.shell) {
        toast.error('Log file path not available');
        return;
      }

      // Try to open log file
      if (typeof window !== 'undefined' && window.electron?.shell?.openPath) {
        window.electron.shell.openPath(logPath).catch(err => {
          console.error('Failed to open log file:', err);
          toast.error('Failed to open log file. Path may not exist.');
        });
      } else {
        // Fallback: show log path in dialog
        setSelectedJob({ ...job, logPath });
        setDetailsDialogOpen(true);
      }
    } catch (error) {
      console.error('Error viewing logs:', error);
      toast.error(`Failed to access logs: ${error.message || 'Unknown error'}`);
    }
  };

  const handleStartTrainingWithConfig = async config => {
    const {
      modelInfo,
      datasetIds,
      localDatasetFiles,
      fieldMappings,
      trainingConfig: configToUse,
      taskName,
      projectId: providedProjectId
    } = config;

    if (
      ((!datasetIds || datasetIds.length === 0) && (!localDatasetFiles || localDatasetFiles.length === 0)) ||
      !modelInfo
    ) {
      toast.error(t('train.selectDatasetsAndModel', 'Please select datasets and a model'));
      return;
    }

    try {
      // Get project ID from datasets or use provided one
      let projectId = providedProjectId || null;
      if (!projectId && datasetIds && datasetIds.length > 0) {
        const firstDataset = datasets.find(d => datasetIds.includes(d.id));
        if (firstDataset) {
          projectId = firstDataset.projectId;
        }
      }

      // Create training task
      const response = await fetch('/api/training', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
          projectId,
          modelInfo,
          datasetIds: datasetIds && datasetIds.length > 0 ? datasetIds : undefined,
          localDatasetFiles:
            localDatasetFiles && localDatasetFiles.length > 0
              ? localDatasetFiles.map(f => (typeof f === 'string' ? f : f.path))
              : undefined,
          fieldMappings: fieldMappings && Object.keys(fieldMappings).length > 0 ? fieldMappings : undefined,
          trainingConfig: configToUse,
          trainingBackend: config.trainingBackend || trainingBackend,
          taskName: taskName || `Training ${modelInfo.modelName || modelInfo.modelId}`
        })
      });

      const data = await response.json();

      if (!data.success) {
        throw new Error(data.error || 'Failed to start training');
      }

      // Start training via Electron IPC if available
      if (typeof window !== 'undefined' && window.electron?.training) {
        try {
          const ipcCheck = await checkIpcConnection();
          if (!ipcCheck.available || !ipcCheck.training) {
            throw new Error('IPC connection is not available. Please restart the application.');
          }

          const ipcConfig = {
            modelInfo,
            datasetIds: datasetIds && datasetIds.length > 0 ? datasetIds : undefined,
            localDatasetFiles:
              localDatasetFiles && localDatasetFiles.length > 0
                ? localDatasetFiles.map(f => (typeof f === 'string' ? f : f.path))
                : undefined,
            fieldMappings: fieldMappings && Object.keys(fieldMappings).length > 0 ? fieldMappings : undefined,
            trainingConfig: configToUse,
            trainingBackend: config.trainingBackend ?? trainingBackend
          };

          const result = await window.electron.training.startTraining(data.task.id, ipcConfig);

          if (!result.success) {
            await fetch(`/api/training/${data.task.id}`, { method: 'DELETE' });
            throw new Error(result.error || 'Failed to start training process');
          }
        } catch (error) {
          console.error('Failed to start training via Electron:', error);
          toast.error(t('train.startError', { error: error.message || 'Failed to start training process' }));
          return;
        }
      } else {
        toast.warning(t('train.electronRequired', 'Training can only run in Electron desktop app'));
      }

      toast.success(t('train.trainingStarted', 'Training started successfully'));

      // Reset selections only if not duplicating
      if (!config.skipReset) {
        setSelectedDatasets([]);
        setSelectedProjects([]);
        setLocalDatasetFiles([]);
      }
    } catch (error) {
      console.error('Failed to start training:', error);
      toast.error(t('train.startError', { error: error.message || 'Failed to start training' }));
    } finally {
      setStartingTraining(false);
    }
  };

  // Check if there are active trainings for system monitor
  const hasActiveTrainings = useMemo(() => {
    return trainingJobs.some(job => job.status === 0);
  }, [trainingJobs]);

  // Filter and sort training jobs
  const [statusFilter, setStatusFilter] = useState('all');
  const [sortBy, setSortBy] = useState('date'); // 'date', 'status', 'model'
  const [sortOrder, setSortOrder] = useState('desc'); // 'asc', 'desc'

  const filteredAndSortedJobs = useMemo(() => {
    let filtered = trainingJobs;

    // Filter by status
    if (statusFilter !== 'all') {
      const statusMap = { running: 0, completed: 1, failed: 2, cancelled: 3, terminated: 4 };
      filtered = filtered.filter(job => job.status === statusMap[statusFilter]);
    }

    // Sort
    filtered = [...filtered].sort((a, b) => {
      let comparison = 0;

      if (sortBy === 'date') {
        // Handle both createTime (legacy) and createAt (database field)
        const dateA = new Date(a.createTime || a.createAt || 0);
        const dateB = new Date(b.createTime || b.createAt || 0);
        comparison = dateA - dateB;
      } else if (sortBy === 'status') {
        comparison = a.status - b.status;
      } else if (sortBy === 'model') {
        try {
          const modelA = a.modelInfo ? JSON.parse(a.modelInfo) : {};
          const modelB = b.modelInfo ? JSON.parse(b.modelInfo) : {};
          const nameA = modelA.modelName || modelA.modelId || '';
          const nameB = modelB.modelName || modelB.modelId || '';
          comparison = nameA.localeCompare(nameB);
        } catch (e) {
          comparison = 0;
        }
      }

      return sortOrder === 'asc' ? comparison : -comparison;
    });

    return filtered;
  }, [trainingJobs, statusFilter, sortBy, sortOrder]);

  // TrainingJobCard component is now imported from components/training/TrainingJobCard

  const addLocalModelByPath = async path => {
    const trimmed = (path || '').trim();
    if (!trimmed) return;

    const response = await fetch('/api/models/local-huggingface', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: trimmed })
    });
    const data = await response.json();

    if (data.success && data.valid) {
      toast.success(`Model validated: ${data.model.modelName}`);
      await refetchModels();
      if (data.model) setSelectedModel(data.model.id);
      return true;
    }
    let errorMsg = data.error || 'Invalid model path';
    if (data.suggestions?.length) {
      errorMsg += `\n\nSuggested paths:\n${data.suggestions.slice(0, 2).map((p, i) => `${i + 1}. ${p}`).join('\n')}`;
    }
    if (data.attemptedPath) errorMsg += `\n\nAttempted path: ${data.attemptedPath}`;
    toast.error(errorMsg, { duration: 8000 });
    return false;
  };

  const handleRefreshModels = async () => {
    try {
      setRefreshingModels(true);
      await refetchModels();
      toast.success('Model list updated');
    } catch (e) {
      toast.error(e?.message || 'Failed to refresh');
    } finally {
      setRefreshingModels(false);
    }
  };

  const handleBrowseLocalModel = async () => {
    if (typeof window === 'undefined' || !window.electron?.dialog?.showModelFolderDialog) {
      toast.error('Browse is only available in the desktop app');
      return;
    }
    try {
      setAddingLocalModel(true);
      const result = await window.electron.dialog.showModelFolderDialog();
      if (result.success && result.folderPath) {
        await addLocalModelByPath(result.folderPath);
      }
    } catch (error) {
      console.error('Failed to add local model:', error);
      toast.error(`Failed to validate model path: ${error.message}`);
    } finally {
      setAddingLocalModel(false);
    }
  };

  const handleSelectLocalDatasetFiles = async () => {
    if (typeof window === 'undefined' || !window.electron?.dialog) {
      toast.error('File selection is only available in Electron desktop app');
      return;
    }

    try {
      setSelectingLocalFiles(true);
      const result = await window.electron.dialog.showDatasetFileDialog();

      if (result.success && result.filePaths && result.filePaths.length > 0) {
        // Only allow single file - take the first one
        const selectedPath = result.filePaths[0];
        const selectedFile = {
          path: selectedPath,
          name: selectedPath.split(/[/\\]/).pop(),
          size: 0 // Will be updated if needed
        };

        // Replace existing file (single file only)
        setLocalDatasetFiles([selectedFile]);

        // Clear selected datasets when file is selected (mutually exclusive)
        setSelectedDatasets([]);

        toast.success(`Selected file: ${selectedFile.name}`);
      } else if (!result.canceled) {
        toast.error(result.error || 'Failed to select file');
      }
    } catch (error) {
      console.error('Failed to select local dataset file:', error);
      toast.error(`Failed to select file: ${error.message}`);
    } finally {
      setSelectingLocalFiles(false);
    }
  };

  const handleRemoveLocalDatasetFile = () => {
    setLocalDatasetFiles([]);
  };

  const handleStartTraining = async () => {
    // Ensure only one source is selected (mutually exclusive)
    if (selectedDatasets.length > 0 && localDatasetFiles.length > 0) {
      toast.error('Please select either datasets from projects OR a local file, not both');
      return;
    }

    if ((selectedDatasets.length === 0 && localDatasetFiles.length === 0) || !selectedModel) {
      toast.error(t('train.selectDatasetsAndModel', 'Please select datasets or a local file, and a model'));
      return;
    }

    try {
      setStartingTraining(true);

      // Get selected model info
      const model = models.find(m => m.id === selectedModel);
      if (!model) {
        throw new Error('Selected model not found');
      }

      // Get project ID from selected datasets or selected projects
      // Priority: 1) First selected project, 2) Project from first selected dataset
      // If only local files are used, projectId will be set by the API (default project)
      let projectId = null;

      if (selectedProjects.length > 0) {
        projectId = selectedProjects[0];
      } else if (selectedDatasets.length > 0) {
        // Find the project ID from the first selected dataset
        const firstDataset = datasets.find(d => selectedDatasets.includes(d.id));
        if (firstDataset) {
          projectId = firstDataset.projectId;
        }
      }

      // If still no projectId but we have local files, that's OK - API will use default project
      // Only require projectId if we have neither datasets nor local files
      if (!projectId && selectedDatasets.length === 0 && localDatasetFiles.length === 0) {
        throw new Error('Please select at least one project, dataset, or local file');
      }

      // Use the shared function
      await handleStartTrainingWithConfig({
        modelInfo: model,
        datasetIds: selectedDatasets.length > 0 ? selectedDatasets : undefined,
        localDatasetFiles: localDatasetFiles.length > 0 ? localDatasetFiles : undefined,
        fieldMappings: Object.keys(fieldMappings).length > 0 ? fieldMappings : undefined,
        trainingConfig,
        trainingBackend,
        // The typed name wins; the old generated one is the fallback so a
        // run started without touching the field behaves as it always did.
        taskName:
          trainedModelName.trim() || `Training ${model.modelName || model.modelId}`
      });
    } catch (error) {
      console.error('Failed to start training:', error);
      toast.error(t('train.startError', { error: error.message || 'Failed to start training' }));
    } finally {
      setStartingTraining(false);
    }
  };

  const handleProjectToggle = projectId => {
    setSelectedProjects(prev =>
      prev.includes(projectId) ? prev.filter(id => id !== projectId) : [...prev, projectId]
    );
  };

  const handleDatasetToggle = datasetId => {
    setSelectedDatasets(prev => {
      const newSelection = prev.includes(datasetId) ? prev.filter(id => id !== datasetId) : [...prev, datasetId];

      // Clear local files when datasets are selected (mutually exclusive)
      if (newSelection.length > 0 && localDatasetFiles.length > 0) {
        setLocalDatasetFiles([]);
        toast.info('Local file cleared. Using selected datasets from projects.');
      }

      return newSelection;
    });
  };

  const filteredDatasets =
    selectedProjects.length > 0 ? datasets.filter(d => selectedProjects.includes(d.projectId)) : [];

  return (
    <Box sx={{ bgcolor: theme.palette.background.default, height: '100%' }}>
      <Navbar projects={projects} currentProject={null} />
      <Container maxWidth="xl" sx={{ py: 4 }}>
        <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 1 }}>
          <Typography variant="h4" sx={{ fontWeight: 600, display: 'flex', alignItems: 'center', gap: 1 }}>
            <PsychologyIcon /> Model Training
          </Typography>
          <IconButton
            onClick={() => setSystemInfoModalOpen(true)}
            title="View System Information"
            color="primary"
            sx={{ ml: 'auto' }}>
            <InfoIcon />
          </IconButton>
        </Box>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 2, display: 'flex', alignItems: 'center', gap: 0.5 }}>
          Select datasets from a project or one local file (JSON/JSONL), then train.
          <Tooltip
            title="Data = instruction–output pairs; base model formats at training. Result is an adapter; convert to GGUF later for Ollama."
            placement="top">
            <InfoIcon sx={{ fontSize: 18, opacity: 0.7 }} />
          </Tooltip>
        </Typography>

        <Grid container spacing={3}>
          {/* Left Column - Configuration */}
          <Grid item xs={12} md={8}>
            <Stack spacing={3}>
              {/* Project Selection */}
              <Paper sx={{ p: 3 }}>
                <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 2 }}>
                  <Typography variant="h6" sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                    <DatasetIcon /> Select Projects
                  </Typography>
                  {localDatasetFiles.length > 0 && (
                    <Chip label="Using local file" size="small" color="info" variant="outlined" />
                  )}
                </Box>
                {loadingProjects ? (
                  <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, py: 2 }}>
                    <CircularProgress size={20} />
                    <Typography variant="body2" color="text.secondary">
                      Loading projects...
                    </Typography>
                  </Box>
                ) : projects.length === 0 ? (
                  <Typography variant="body2" color="text.secondary" sx={{ py: 2 }}>
                    {localDatasetFiles.length > 0
                      ? 'No projects available. You can train with local files without selecting a project.'
                      : 'No projects available'}
                  </Typography>
                ) : (
                  <>
                    <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, mb: 2 }}>
                      {projects.map(project => {
                        const datasetCount = datasets.filter(d => d.projectId === project.id).length;
                        return (
                          <Chip
                            key={project.id}
                            label={`${project.name} (${datasetCount} datasets)`}
                            onClick={() => handleProjectToggle(project.id)}
                            color={selectedProjects.includes(project.id) ? 'primary' : 'default'}
                            variant={selectedProjects.includes(project.id) ? 'filled' : 'outlined'}
                            sx={{ cursor: 'pointer' }}
                          />
                        );
                      })}
                    </Box>
                    <Typography variant="caption" color="text.secondary">
                      {selectedProjects.length === 0
                        ? localDatasetFiles.length > 0
                          ? 'Using local file. Remove file to use project data.'
                          : 'Select projects, then check datasets below.'
                        : `${selectedProjects.length} project(s) selected`}
                    </Typography>
                  </>
                )}
              </Paper>

              {/* Dataset Selection */}
              <Paper sx={{ p: 3 }}>
                <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 2 }}>
                  <Typography variant="h6" sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                    <DatasetIcon /> Select Datasets
                    <Tooltip title="Project data (question/answer) = instruction–output for training. No extra step." placement="top">
                      <InfoIcon sx={{ fontSize: 18, opacity: 0.7 }} />
                    </Tooltip>
                  </Typography>
                  {typeof window !== 'undefined' && window.electron?.dialog && (
                    <Button
                      size="small"
                      variant="outlined"
                      onClick={handleSelectLocalDatasetFiles}
                      disabled={selectingLocalFiles || selectedDatasets.length > 0}
                      startIcon={selectingLocalFiles ? <CircularProgress size={16} /> : <DatasetIcon />}
                      title={
                        selectedDatasets.length > 0
                          ? 'Clear selected datasets first to use local file'
                          : 'Select a local dataset file'
                      }>
                      {selectingLocalFiles ? 'Selecting...' : 'Select Local File'}
                    </Button>
                  )}
                </Box>

                {/* Local Dataset Files */}
                {localDatasetFiles.length > 0 && (
                  <Box sx={{ mb: 3, p: 2, bgcolor: alpha(theme.palette.primary.main, 0.05), borderRadius: 1 }}>
                    <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 1 }}>
                      <Typography variant="subtitle2">Local Dataset File</Typography>
                      <Box sx={{ display: 'flex', gap: 1 }}>
                        <Button
                          size="small"
                          variant="outlined"
                          onClick={() => setShowMappingDialog(true)}
                          startIcon={<SettingsIcon />}>
                          Map Fields
                        </Button>
                        <IconButton
                          size="small"
                          onClick={handleRemoveLocalDatasetFile}
                          color="error"
                          title="Remove file">
                          <DeleteIcon fontSize="small" />
                        </IconButton>
                      </Box>
                    </Box>
                    <Box
                      sx={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        p: 1.5,
                        bgcolor: 'background.paper',
                        borderRadius: 1
                      }}>
                      <Typography variant="body2" sx={{ flex: 1, mr: 1 }}>
                        {localDatasetFiles[0].name}
                      </Typography>
                    </Box>
                    <Typography variant="caption" color="text.secondary" sx={{ mt: 1, display: 'block' }}>
                      JSON/JSONL with instruction+output or question+answer.
                    </Typography>
                  </Box>
                )}
                {loadingDatasets ? (
                  <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, py: 2 }}>
                    <CircularProgress size={20} />
                    <Typography variant="body2" color="text.secondary">
                      Loading datasets...
                    </Typography>
                  </Box>
                ) : filteredDatasets.length === 0 ? (
                  <Typography variant="body2" color="text.secondary" sx={{ py: 2 }}>
                    {selectedProjects.length > 0
                      ? 'No datasets found in selected projects'
                      : 'Please select at least one project above to view and select datasets'}
                  </Typography>
                ) : (
                  <>
                    <TableContainer sx={{ maxHeight: 400 }}>
                      <Table size="small">
                        <TableHead>
                          <TableRow>
                            <TableCell padding="checkbox">Select</TableCell>
                            <TableCell>Project</TableCell>
                            <TableCell>Question</TableCell>
                            <TableCell>Status</TableCell>
                          </TableRow>
                        </TableHead>
                        <TableBody>
                          {filteredDatasets.map(dataset => (
                            <TableRow key={dataset.id} hover>
                              <TableCell padding="checkbox">
                                <Checkbox
                                  checked={selectedDatasets.includes(dataset.id)}
                                  onChange={() => handleDatasetToggle(dataset.id)}
                                  disabled={localDatasetFiles.length > 0}
                                />
                              </TableCell>
                              <TableCell>
                                <Chip label={dataset.projectName} size="small" variant="outlined" />
                              </TableCell>
                              <TableCell>{dataset.question}</TableCell>
                              <TableCell>
                                <Chip
                                  label={dataset.confirmed ? 'Confirmed' : 'Unconfirmed'}
                                  size="small"
                                  color={dataset.confirmed ? 'success' : 'default'}
                                />
                              </TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </TableContainer>
                    <Box sx={{ mt: 2, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <Typography variant="body2" color="text.secondary">
                        {selectedDatasets.length} dataset(s) selected
                      </Typography>
                      <Button size="small" onClick={() => setSelectedDatasets(filteredDatasets.map(d => d.id))}>
                        Select All
                      </Button>
                    </Box>
                  </>
                )}
              </Paper>

              {/* Model Selection */}
              <Paper sx={{ p: 3 }}>
                <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 2 }}>
                  <Typography variant="h6" sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                    <SettingsIcon /> Select Model
                  </Typography>
                  <Button
                    size="small"
                    variant="outlined"
                    href="/huggingface"
                    LinkComponent="a"
                    target="_blank"
                    rel="noopener noreferrer">
                    Browse Hugging Face Hub
                  </Button>
                </Box>
                {modelsLoading ? (
                  <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, py: 2 }}>
                    <CircularProgress size={20} />
                    <Typography variant="body2" color="text.secondary">
                      Loading models...
                    </Typography>
                  </Box>
                ) : modelsError ? (
                  <Box sx={{ py: 2 }}>
                    <Typography variant="body2" color="error">
                      {modelsError}
                    </Typography>
                  </Box>
                ) : (
                  <FormControl fullWidth>
                    <InputLabel>Base Model</InputLabel>
                    <Select
                      value={selectedModel}
                      onChange={e => setSelectedModel(e.target.value)}
                      label="Base Model"
                      disabled={models.length === 0}
                      displayEmpty
                      renderValue={v => {
                        if (!v) return 'Select a model';
                        const m = models.find(x => x.id === v);
                        if (!m) return 'Select a model';
                        if (m.providerName === 'Hugging Face (Local)') {
                          let t = m.modelName || m.modelId || 'Local Model';
                          if (m.size && m.size !== 'Unknown') t += ` (${m.size})`;
                          return t;
                        }
                        let t = `${m.providerName}: ${m.modelName || m.modelId}`;
                        if (m.size && m.size !== 'Unknown') t += ` (${m.size})`;
                        return t;
                      }}>
                      {models.length === 0 ? (
                        <MenuItem disabled>No models available</MenuItem>
                      ) : (
                        models.map(model => {
                          let displayText;
                          if (model.providerName === 'Hugging Face (Local)') {
                            displayText = model.modelName || model.modelId || 'Local Model';
                            if (model.size && model.size !== 'Unknown') displayText += ` (${model.size})`;
                          } else {
                            displayText = `${model.providerName}: ${model.modelName || model.modelId}`;
                            if (model.size && model.size !== 'Unknown') displayText += ` (${model.size})`;
                          }
                          const tooltip = model.path
                            ? `Path: ${model.path}${model.relativePath ? `\nRelative: ${model.relativePath}` : ''}${model.size ? `\nSize: ${model.size}` : ''}`
                            : model.size ? `Size: ${model.size}` : undefined;
                          return (
                            <MenuItem key={model.id} value={model.id} title={tooltip}>
                              <Box
                                sx={{
                                  display: 'flex',
                                  alignItems: 'center',
                                  justifyContent: 'space-between',
                                  width: '100%',
                                  gap: 1
                                }}>
                                <span>{displayText}</span>
                                {/* Language vs vision, so a VLM is never picked
                                    for a text-only dataset by accident. */}
                                <Chip
                                  size="small"
                                  label={model.modality === 'vision' ? 'vision' : 'language'}
                                  color={model.modality === 'vision' ? 'secondary' : 'default'}
                                  variant="outlined"
                                />
                              </Box>
                            </MenuItem>
                          );
                        })
                      )}
                    </Select>
                  </FormControl>
                )}
                {models.length > 0 && (
                  <Box sx={{ mt: 1 }}>
                    <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
                      {models.length} trainable
                      {totalDiscovered != null && totalDiscovered > models.length && (
                        <Tooltip
                          title={`${totalDiscovered - models.length} model folder(s) on disk are incomplete or not trainable (missing weights, or not a supported architecture).`}
                          placement="top">
                          <span> (of {totalDiscovered} model folders on disk)</span>
                        </Tooltip>
                      )}
                    </Typography>
                    <Typography variant="caption" color="text.secondary" sx={{ display: 'flex', alignItems: 'center', gap: 0.5, mt: 0.5 }}>
                      Models in the 1B–7B range work well for most setups.
                      <Tooltip
                        title="1B–7B = parameter count; good balance of quality and resource use. Prefer chat/instruction-tuned models (e.g. TinyLlama-Chat) for best results."
                        placement="top">
                        <InfoIcon sx={{ fontSize: 16, opacity: 0.7 }} />
                      </Tooltip>
                    </Typography>
                  </Box>
                )}
                <Box sx={{ mt: 2, display: 'flex', gap: 1, alignItems: 'center' }}>
                  <Button
                    size="small"
                    variant="outlined"
                    onClick={handleBrowseLocalModel}
                    disabled={addingLocalModel}
                    sx={{ mt: 1 }}>
                    {addingLocalModel ? 'Adding…' : 'Browse'}
                  </Button>
                  <Button
                    size="small"
                    variant="text"
                    onClick={handleRefreshModels}
                    disabled={refreshingModels}
                    sx={{ mt: 1 }}>
                    {refreshingModels ? 'Refreshing…' : 'Refresh Models'}
                  </Button>
                </Box>
              </Paper>

              {/* Training Configuration */}
              <Paper sx={{ p: 0 }}>
                <Accordion defaultExpanded={false}>
                  <AccordionSummary
                    expandIcon={<ExpandMoreIcon />}
                    sx={{
                      px: 3,
                      py: 2,
                      '&:hover': {
                        backgroundColor: alpha(theme.palette.primary.main, 0.04)
                      }
                    }}>
                    <Box
                      sx={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 1,
                        width: '100%',
                        justifyContent: 'space-between'
                      }}>
                      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                        <SettingsIcon />
                        <Typography variant="h6">Training Configuration</Typography>
                      </Box>
                      <Box sx={{ display: 'flex', gap: 0.5, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                        <Chip
                          label={trainingConfig.autoOptimizeBatchSize ? 'Auto-Optimize' : 'Manual'}
                          size="small"
                          color={trainingConfig.autoOptimizeBatchSize ? 'primary' : 'default'}
                          variant="outlined"
                        />
                        <Chip label={`${trainingConfig.epochs} Epochs`} size="small" variant="outlined" />
                        <Chip
                          label={`LR: ${trainingConfig.learningRate.toExponential(1)}`}
                          size="small"
                          variant="outlined"
                        />
                        {trainingConfig.useQuantization && (
                          <Chip
                            label={`${trainingConfig.quantizationBits}-bit`}
                            size="small"
                            color="info"
                            variant="outlined"
                          />
                        )}
                      </Box>
                    </Box>
                  </AccordionSummary>
                    <AccordionDetails sx={{ px: 3, pb: 3 }}>
                    {/* Config Presets */}
                    <Box sx={{ mb: 3, display: 'flex', gap: 1, alignItems: 'center', flexWrap: 'wrap' }}>
                      <FormControl size="small" sx={{ minWidth: 200 }}>
                        <InputLabel>Load Preset</InputLabel>
                        <Select
                          value=""
                          label="Load Preset"
                          onChange={e => {
                            const presetName = e.target.value;
                            if (presetName) {
                              const preset = configPresets.find(p => p.name === presetName);
                              if (preset) {
                                setTrainingConfig(preset.config);
                                toast.success(`Loaded preset: ${presetName}`);
                              }
                            }
                          }}>
                          <MenuItem value="">-- Select Preset --</MenuItem>
                          {configPresets.map(preset => (
                            <MenuItem key={preset.name} value={preset.name}>
                              {preset.name}
                            </MenuItem>
                          ))}
                        </Select>
                      </FormControl>
                      <Button
                        size="small"
                        variant="outlined"
                        onClick={() => {
                          setPresetName('');
                          setShowSavePresetDialog(true);
                        }}>
                        Save as Preset
                      </Button>
                    </Box>
                    <Grid container spacing={2}>
                      <Grid item xs={6}>
                        <TextField
                          fullWidth
                          label="Epochs"
                          type="number"
                          value={trainingConfig.epochs}
                          onChange={e => setTrainingConfig({ ...trainingConfig, epochs: parseInt(e.target.value) })}
                          helperText="Recommended: 1-3 epochs for Alpaca dataset (Stanford used 3)"
                          InputProps={{
                            inputProps: { min: 1, max: 50 }
                          }}
                        />
                      </Grid>
                      <Grid item xs={6}>
                        <TextField
                          fullWidth
                          label="Batch Size"
                          type="number"
                          value={trainingConfig.batchSize}
                          onChange={e => setTrainingConfig({ ...trainingConfig, batchSize: parseInt(e.target.value) })}
                          helperText={
                            trainingConfig.autoOptimizeBatchSize
                              ? 'Auto-optimized based on memory'
                              : 'Manual batch size (use 1 with gradient accumulation)'
                          }
                          InputProps={{
                            inputProps: { min: 1, max: 64 }
                          }}
                        />
                      </Grid>
                      <Grid item xs={6}>
                        <TextField
                          fullWidth
                          label="Learning Rate"
                          type="number"
                          step="0.00001"
                          value={trainingConfig.learningRate}
                          onChange={e =>
                            setTrainingConfig({ ...trainingConfig, learningRate: parseFloat(e.target.value) })
                          }
                          helperText="Recommended: 1e-5 to 2e-5 (0.00001-0.00002) for Alpaca dataset"
                          InputProps={{
                            inputProps: { min: 0.000001, max: 0.01 }
                          }}
                        />
                      </Grid>
                      <Grid item xs={6}>
                        <TextField
                          fullWidth
                          label="Validation Split"
                          type="number"
                          step="0.1"
                          value={trainingConfig.validationSplit}
                          onChange={e =>
                            setTrainingConfig({ ...trainingConfig, validationSplit: parseFloat(e.target.value) })
                          }
                        />
                      </Grid>
                      <Grid item xs={6}>
                        <TextField
                          fullWidth
                          label="Max Sequence Length"
                          type="number"
                          value={trainingConfig.maxLength || 512}
                          onChange={e => setTrainingConfig({ ...trainingConfig, maxLength: parseInt(e.target.value) })}
                          helperText="Reduce to 256 for memory efficiency (512 recommended for quality)"
                          InputProps={{
                            inputProps: { min: 128, max: 2048 }
                          }}
                        />
                      </Grid>
                      <Grid item xs={6}>
                        <TextField
                          fullWidth
                          label="Gradient Accumulation Steps"
                          type="number"
                          value={trainingConfig.gradientAccumulationSteps || 1}
                          onChange={e =>
                            setTrainingConfig({
                              ...trainingConfig,
                              gradientAccumulationSteps: parseInt(e.target.value)
                            })
                          }
                          helperText="Accumulate gradients over multiple steps (effective batch size = batchSize × accumulation)"
                          InputProps={{
                            inputProps: { min: 1, max: 128 }
                          }}
                        />
                      </Grid>

                      {/* Quantization Settings */}
                      <Grid item xs={12}>
                        <Typography variant="subtitle1" sx={{ mt: 2, mb: 1, fontWeight: 600 }}>
                          🚀 Memory Optimization (Recommended for consumer GPUs)
                        </Typography>
                      </Grid>

                      <Grid item xs={6}>
                        <FormControl fullWidth>
                          <InputLabel>Use Quantization</InputLabel>
                          <Select
                            value={trainingConfig.useQuantization ? 'enabled' : 'disabled'}
                            label="Use Quantization"
                            onChange={e =>
                              setTrainingConfig({ ...trainingConfig, useQuantization: e.target.value === 'enabled' })
                            }>
                            <MenuItem value="enabled">✅ Enabled (70% less memory)</MenuItem>
                            <MenuItem value="disabled">❌ Disabled (full precision)</MenuItem>
                          </Select>
                          <FormHelperText>
                            Enables 4-bit NF4 quantization, cutting weight memory by ~70%. Required on cards under 12 GB.
                          </FormHelperText>
                        </FormControl>
                      </Grid>

                      <Grid item xs={6}>
                        <FormControl fullWidth disabled={!trainingConfig.useQuantization}>
                          <InputLabel>Quantization Bits</InputLabel>
                          <Select
                            value={trainingConfig.quantizationBits}
                            label="Quantization Bits"
                            onChange={e =>
                              setTrainingConfig({ ...trainingConfig, quantizationBits: parseInt(e.target.value) })
                            }>
                            <MenuItem value={4}>4-bit (Best memory savings)</MenuItem>
                            <MenuItem value={8}>8-bit (Better quality)</MenuItem>
                          </Select>
                          <FormHelperText>4-bit recommended for maximum memory efficiency</FormHelperText>
                        </FormControl>
                      </Grid>

                      <Grid item xs={12}>
                        <FormControl fullWidth>
                          <InputLabel>Batch Size Optimization</InputLabel>
                          <Select
                            value={trainingConfig.autoOptimizeBatchSize ? 'auto' : 'manual'}
                            label="Batch Size Optimization"
                            onChange={e => {
                              const isAuto = e.target.value === 'auto';
                              setTrainingConfig({
                                ...trainingConfig,
                                autoOptimizeBatchSize: isAuto,
                                // Set defaults based on selection
                                ...(isAuto
                                  ? {}
                                  : {
                                      batchSize: 1,
                                      gradientAccumulationSteps: 32
                                    })
                              });
                            }}>
                            <MenuItem value="auto">🚀 Auto-Optimize (Recommended - may be slower to start)</MenuItem>
                            <MenuItem value="manual">🔧 Manual Control (Guaranteed to work - current setting)</MenuItem>
                          </Select>
                          <FormHelperText>
                            Auto: System finds optimal batch size automatically (learning rate finder is separate and
                            disabled by default). Manual: You control batch size + gradient accumulation for guaranteed
                            memory efficiency.
                          </FormHelperText>
                        </FormControl>
                      </Grid>

                      <Grid item xs={12}>
                        <FormControlLabel
                          control={
                            <Checkbox
                              checked={!!trainingConfig.autoConvertToGGUF}
                              onChange={e =>
                                setTrainingConfig({ ...trainingConfig, autoConvertToGGUF: e.target.checked })
                              }
                            />
                          }
                          label="Convert to GGUF after training"
                        />
                        <FormHelperText>
                          Optional. Only for Ollama chat. Convert later from this page or Trained Models.
                        </FormHelperText>
                      </Grid>

                      {/* VRAM budget - consumer GPUs are shared with the desktop */}
                      <Grid item xs={12}>
                        <FormControl fullWidth>
                          <InputLabel>VRAM budget</InputLabel>
                          <Select
                            value={trainingConfig.vramBudgetRatio ?? 0.85}
                            label="VRAM budget"
                            onChange={e =>
                              setTrainingConfig({
                                ...trainingConfig,
                                vramBudgetRatio: e.target.value
                              })
                            }>
                            <MenuItem value={0.7}>70% - leave room for other apps</MenuItem>
                            <MenuItem value={0.85}>85% - recommended</MenuItem>
                            <MenuItem value={0.95}>95% - dedicated training box</MenuItem>
                          </Select>
                          <FormHelperText>
                            {(trainingConfig.vramBudgetRatio ?? 0.85) >= 0.95
                              ? 'At 95% the display driver can be starved - only use this on a machine you are not working on.'
                              : 'Caps the fraction of VRAM the trainer may allocate. The rest stays available to your desktop session.'}
                          </FormHelperText>
                        </FormControl>
                      </Grid>

                      {/* Performance Note */}
                      <Grid item xs={12}>
                        <Alert severity={trainingConfig.autoOptimizeBatchSize ? 'info' : 'warning'} sx={{ mt: 1 }}>
                          <strong>Memory Optimization Strategy:</strong>
                          {trainingConfig.autoOptimizeBatchSize ? (
                            <>
                              <br />• Auto-batch optimization enabled (recommended for new setups)
                              <br />• System will automatically find optimal batch size
                              <br />• May take longer to start but maximizes performance
                            </>
                          ) : (
                            <>
                              <br />• Manual memory optimization (Option 2 - current setting)
                              <br />• Batch Size: {trainingConfig.batchSize} × Gradient Accumulation:{' '}
                              {trainingConfig.gradientAccumulationSteps || 1} = Effective batch:{' '}
                              {trainingConfig.batchSize * (trainingConfig.gradientAccumulationSteps || 1)}
                              <br />• Sequence Length: {trainingConfig.maxLength || 512} (lower = less memory)
                              <br />• Expected: 2-3 hours training (slower but guaranteed to work)
                            </>
                          )}
                        </Alert>
                      </Grid>
                    </Grid>
                  </AccordionDetails>
                </Accordion>
              </Paper>

              {/* Summary and Start Training */}
              {((selectedDatasets.length > 0 && localDatasetFiles.length === 0) ||
                (selectedDatasets.length === 0 && localDatasetFiles.length > 0)) &&
                selectedModel &&
                !startingTraining && (
                  <Typography variant="caption" color="text.secondary">
                    {localDatasetFiles.length > 0 ? 'Training with 1 file' : `Training with ${selectedDatasets.length} dataset(s)`}
                  </Typography>
                )}
              {/* Named here, immediately above the button that uses it, so the
                  last thing seen before starting a run is what the result will
                  be called. */}
              <TextField
                label={t('train.modelName', 'Name for the trained model')}
                placeholder={
                  selectedModel
                    ? `Training ${selectedModel.modelName || selectedModel.modelId}`
                    : 'e.g. support-assistant-v2'
                }
                value={trainedModelName}
                onChange={(e) => setTrainedModelName(e.target.value)}
                size="small"
                fullWidth
                disabled={startingTraining}
                helperText={t(
                  'train.modelNameHelp',
                  'How it appears in Trained Models. Leave blank to name it after the base model.'
                )}
              />
              <Button
                variant="contained"
                size="large"
                startIcon={startingTraining ? <CircularProgress size={20} /> : <PlayArrowIcon />}
                disabled={
                  (selectedDatasets.length === 0 && localDatasetFiles.length === 0) ||
                  (selectedDatasets.length > 0 && localDatasetFiles.length > 0) ||
                  !selectedModel ||
                  startingTraining
                }
                onClick={handleStartTraining}
                sx={{ py: 1.5 }}>
                {startingTraining ? t('train.starting', 'Starting...') : t('train.startTraining', 'Start Training')}
              </Button>
            </Stack>
          </Grid>

          {/* Right Column - Training Jobs */}
          <Grid item xs={12} md={4}>
            <Stack spacing={2}>
              {/* System Resources Monitor */}
              {hasActiveTrainings && <SystemResourcesMonitor active={hasActiveTrainings} />}

              <Paper sx={{ p: 3 }}>
                <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 2 }}>
                  <Typography variant="h6">Training Jobs</Typography>
                  {trainingJobs.length > 0 && (
                    <Box sx={{ display: 'flex', gap: 1, alignItems: 'center' }}>
                      <Chip label={`${trainingJobs.length} total`} size="small" color="primary" variant="outlined" />
                      {trainingJobs.filter(j => j.status === 0).length > 0 && (
                        <Chip
                          label={`${trainingJobs.filter(j => j.status === 0).length} running`}
                          size="small"
                          color="info"
                          variant="outlined"
                        />
                      )}
                      {trainingJobs.filter(j => j.status === 2).length > 0 && (
                        <Chip
                          label={`${trainingJobs.filter(j => j.status === 2).length} failed`}
                          size="small"
                          color="error"
                          variant="outlined"
                        />
                      )}
                    </Box>
                  )}
                </Box>

                {/* Filters and Sorting */}
                {trainingJobs.length > 0 && (
                  <Box sx={{ mb: 2, display: 'flex', gap: 1, flexWrap: 'wrap' }}>
                    <FormControl size="small" sx={{ minWidth: 120 }}>
                      <InputLabel>Status</InputLabel>
                      <Select value={statusFilter} label="Status" onChange={e => setStatusFilter(e.target.value)}>
                        <MenuItem value="all">All</MenuItem>
                        <MenuItem value="running">Running</MenuItem>
                        <MenuItem value="terminated">Terminated</MenuItem>
                        <MenuItem value="completed">Completed</MenuItem>
                        <MenuItem value="failed">Failed</MenuItem>
                        <MenuItem value="cancelled">Cancelled</MenuItem>
                      </Select>
                    </FormControl>
                    <FormControl size="small" sx={{ minWidth: 120 }}>
                      <InputLabel>Sort By</InputLabel>
                      <Select value={sortBy} label="Sort By" onChange={e => setSortBy(e.target.value)}>
                        <MenuItem value="date">Date</MenuItem>
                        <MenuItem value="status">Status</MenuItem>
                        <MenuItem value="model">Model</MenuItem>
                      </Select>
                    </FormControl>
                    <FormControl size="small" sx={{ minWidth: 100 }}>
                      <InputLabel>Order</InputLabel>
                      <Select value={sortOrder} label="Order" onChange={e => setSortOrder(e.target.value)}>
                        <MenuItem value="desc">Desc</MenuItem>
                        <MenuItem value="asc">Asc</MenuItem>
                      </Select>
                    </FormControl>
                  </Box>
                )}

                {jobsError ? (
                  <Box
                    sx={{
                      p: 2,
                      bgcolor: alpha(theme.palette.error.main, 0.1),
                      border: `1px solid ${alpha(theme.palette.error.main, 0.3)}`,
                      borderRadius: 1,
                      mb: 2
                    }}>
                    <Typography variant="body2" color="error" sx={{ fontWeight: 500, mb: 0.5 }}>
                      Failed to load training jobs
                    </Typography>
                    <Typography variant="caption" color="text.secondary">
                      {jobsError}
                    </Typography>
                    <Button size="small" onClick={() => refetchTrainingJobs(true)} sx={{ mt: 1 }} variant="outlined">
                      Retry
                    </Button>
                  </Box>
                ) : jobsLoading ? (
                  <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, py: 2 }}>
                    <CircularProgress size={20} />
                    <Typography variant="body2" color="text.secondary">
                      Loading jobs...
                    </Typography>
                  </Box>
                ) : filteredAndSortedJobs.length === 0 ? (
                  <Typography variant="body2" color="text.secondary" sx={{ py: 2 }}>
                    {trainingJobs.length === 0 ? 'No training jobs yet' : 'No jobs match the current filters'}
                  </Typography>
                ) : (
                  <Box sx={{ maxHeight: '600px', overflowY: 'auto', pr: 1 }}>
                    <Stack spacing={2}>
                      {filteredAndSortedJobs.map(job => (
                        <TrainingJobCard
                          key={job.id}
                          job={job}
                          onPause={pauseTraining}
                          onCancel={cancelTraining}
                          onDelete={deleteTraining}
                          onViewDetails={handleViewDetails}
                          onResume={resumeTraining}
                          onConvertToGGUF={handleConvertToGGUF}
                          onRetry={handleRetryTraining}
                          onDuplicate={handleDuplicateTraining}
                          onViewLogs={handleViewLogs}
                          metrics={getMetricsForTask(job.id) || []}
                        />
                      ))}
                    </Stack>
                  </Box>
                )}
              </Paper>
            </Stack>
          </Grid>
        </Grid>

        {/* Training Details Dialog */}
        <TrainingDetailsDialog
          open={detailsDialogOpen}
          onClose={handleCloseDetails}
          job={selectedJob}
          metrics={selectedJob ? getMetricsForTask(selectedJob.id) || [] : []}
        />

        {/* System Information Modal */}
        <SystemInfoModal open={systemInfoModalOpen} onClose={() => setSystemInfoModalOpen(false)} />
      </Container>

      {/* Save Preset Dialog */}
      <Dialog
        open={showSavePresetDialog}
        onClose={() => setShowSavePresetDialog(false)}
        aria-labelledby="save-preset-dialog-title">
        <DialogTitle id="save-preset-dialog-title">Save Training Configuration Preset</DialogTitle>
        <DialogContent>
          <TextField
            autoFocus
            margin="dense"
            label="Preset Name"
            fullWidth
            variant="outlined"
            value={presetName}
            onChange={e => setPresetName(e.target.value)}
            onKeyPress={e => {
              if (e.key === 'Enter' && presetName.trim()) {
                handleSavePreset();
              }
            }}
            placeholder="Enter a name for this preset"
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setShowSavePresetDialog(false)} color="primary">
            Cancel
          </Button>
          <Button onClick={handleSavePreset} color="primary" variant="contained" disabled={!presetName.trim()}>
            Save
          </Button>
        </DialogActions>
      </Dialog>

      {/* Field Mapping Dialog */}
      <TrainingDatasetMappingDialog
        open={showMappingDialog}
        onClose={() => setShowMappingDialog(false)}
        localFiles={localDatasetFiles}
        onMappingComplete={mappings => {
          setFieldMappings(mappings);
          toast.success(t('train.fieldMappingsSaved', 'Field mappings saved successfully'));
        }}
        onError={error => {
          toast.error(error);
        }}
      />
    </Box>
  );
}
