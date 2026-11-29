import React from 'react';
import {
  FormControl,
  InputLabel,
  Select,
  MenuItem,
  OutlinedInput,
  Box,
  Chip,
  Checkbox,
  ListItemText,
  CircularProgress,
  Typography,
  Divider
} from '@mui/material';
import { useTranslation } from 'react-i18next';
import { useAtomValue } from 'jotai';
import { modelLoadingStatesAtom, loadedOllamaModelsAtom } from '@/lib/store';
import FiberManualRecordIcon from '@mui/icons-material/FiberManualRecord';

const ITEM_HEIGHT = 48;
const ITEM_PADDING_TOP = 8;
const MenuProps = {
  PaperProps: {
    style: {
      maxHeight: ITEM_HEIGHT * 6.5 + ITEM_PADDING_TOP,
      width: 350
    }
  }
};

/**
 * Enhanced model selector component with status indicators
 * @param {Object} props
 * @param {Array} props.models - 可用模型列表
 * @param {Array} props.selectedModels - 已选择的模型ID列表
 * @param {Function} props.onChange - 选择改变时的回调函数
 * @param {Array} props.trainedModels - 训练的模型列表（用于显示元数据）
 * @param {boolean} props.showStatusIndicators - 是否显示状态指示器
 */
export default function ModelSelector({ 
  models, 
  selectedModels, 
  onChange, 
  trainedModels = [],
  showStatusIndicators = false 
}) {
  const { t } = useTranslation();
  const loadingStates = useAtomValue(modelLoadingStatesAtom);
  const loadedOllamaModels = useAtomValue(loadedOllamaModelsAtom);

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

  // Check if a model is loading
  const isModelLoading = (modelId) => {
    return loadingStates[modelId] === true;
  };

  // Get model status
  const getModelStatus = (model) => {
    const modelId = model.id || model.modelId;
    const isSelected = selectedModels.includes(modelId);
    const isLoading = isModelLoading(modelId);
    const isLoaded = isModelLoaded(modelId);

    if (isLoading) return 'loading';
    if (isSelected) return 'selected';
    if (isLoaded) return 'loaded';
    return 'notLoaded';
  };

  // Get status indicator
  const getStatusIndicator = (status) => {
    switch (status) {
      case 'selected':
        return <FiberManualRecordIcon sx={{ fontSize: 10, color: 'info.main' }} />;
      case 'loading':
        return <CircularProgress size={10} />;
      case 'loaded':
        return <FiberManualRecordIcon sx={{ fontSize: 10, color: 'success.main' }} />;
      case 'notLoaded':
        return <FiberManualRecordIcon sx={{ fontSize: 10, color: 'error.main' }} />;
      default:
        return null;
    }
  };

  // Get status label
  const getStatusLabel = (status) => {
    switch (status) {
      case 'selected':
        return 'Selected';
      case 'loading':
        return 'Loading...';
      case 'loaded':
        return 'Ready';
      case 'notLoaded':
        return 'Not Loaded';
      default:
        return '';
    }
  };

  // Get trained model metadata
  const getTrainedModelMetadata = (modelId) => {
    const trainedModel = trainedModels.find(m => {
      const mId = m.model_id || m.id;
      return mId === modelId || mId.replace(/:latest$/, '') === modelId.replace(/:latest$/, '');
    });
    return trainedModel;
  };

  // Get model name with status
  const getModelName = (modelId) => {
    const model = models.find(m => m.id === modelId);
    if (!model) return modelId;
    
    const status = getModelStatus(model);
    const statusLabel = getStatusLabel(status);
    
    return `${model.providerName}: ${model.modelName}${showStatusIndicators ? ` (${statusLabel})` : ''}`;
  };

  // Group and sort models by status
  const groupedModels = React.useMemo(() => {
    const filtered = models.filter(m => {
      if (m.providerId.toLowerCase() === 'ollama') {
        return m.modelName && m.endpoint;
      } else {
        return m.modelName && m.endpoint && m.apiKey;
      }
    });

    if (!showStatusIndicators) {
      return { all: filtered };
    }

    const groups = {
      selected: [],
      loaded: [],
      notLoaded: []
    };

    filtered.forEach(model => {
      const status = getModelStatus(model);
      if (status === 'selected' || status === 'loading') {
        groups.selected.push(model);
      } else if (status === 'loaded') {
        groups.loaded.push(model);
      } else {
        groups.notLoaded.push(model);
      }
    });

    return groups;
  }, [models, selectedModels, loadingStates, loadedOllamaModels, showStatusIndicators]);

  // Render model menu item
  const renderMenuItem = (model) => {
    const status = getModelStatus(model);
    const metadata = getTrainedModelMetadata(model.id);

    return (
      <MenuItem
        key={model.id}
        value={model.id}
        disabled={selectedModels.length >= 3 && !selectedModels.includes(model.id)}
      >
        <Checkbox checked={selectedModels.indexOf(model.id) > -1} />
        <Box sx={{ flex: 1, minWidth: 0 }}>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
            {showStatusIndicators && getStatusIndicator(status)}
            <ListItemText 
              primary={`${model.providerName}: ${model.modelName}`}
              secondary={metadata ? `${metadata.quantization || 'Q8_0'} • ${formatFileSize(metadata.file_size)}` : null}
              primaryTypographyProps={{
                sx: { fontSize: '0.875rem' }
              }}
              secondaryTypographyProps={{
                sx: { fontSize: '0.75rem' }
              }}
            />
          </Box>
        </Box>
        {showStatusIndicators && (
          <Typography variant="caption" color="text.secondary" sx={{ ml: 1, fontSize: '0.7rem' }}>
            {getStatusLabel(status)}
          </Typography>
        )}
      </MenuItem>
    );
  };

  return (
    <FormControl fullWidth size="small">
      <InputLabel id="model-select-label">{t('playground.selectModelMax3', 'Select Model')}</InputLabel>
      <Select
        labelId="model-select-label"
        id="model-select"
        multiple
        value={selectedModels}
        onChange={onChange}
        input={<OutlinedInput label={t('playground.selectModelMax3', 'Select Model')} />}
        renderValue={selected => (
          <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5 }}>
            {selected.map(modelId => (
              <Chip 
                key={modelId} 
                label={getModelName(modelId)} 
                color="primary" 
                variant="outlined" 
                size="small" 
                sx={{ height: 20, fontSize: '0.75rem' }} 
              />
            ))}
          </Box>
        )}
        MenuProps={MenuProps}
        sx={{
          minWidth: showStatusIndicators ? 300 : 200,
          maxWidth: showStatusIndicators ? 500 : 300,
          transition: 'all 0.2s ease',
          '& .MuiSelect-select': {
            py: 0.75,
            fontSize: '0.875rem'
          },
          '&:hover': {
            '& .MuiOutlinedInput-notchedOutline': {
              borderColor: 'primary.main'
            }
          }
        }}
      >
        {showStatusIndicators && (groupedModels.selected?.length > 0 || groupedModels.loaded?.length > 0 || groupedModels.notLoaded?.length > 0) ? (
          <>
            {groupedModels.selected?.length > 0 && (
              <>
                <MenuItem disabled sx={{ opacity: 1, py: 0.5 }}>
                  <Typography variant="caption" fontWeight={600} color="text.secondary">
                    SELECTED
                  </Typography>
                </MenuItem>
                {groupedModels.selected.map(renderMenuItem)}
                {(groupedModels.loaded?.length > 0 || groupedModels.notLoaded?.length > 0) && <Divider sx={{ my: 1 }} />}
              </>
            )}
            {groupedModels.loaded?.length > 0 && (
              <>
                <MenuItem disabled sx={{ opacity: 1, py: 0.5 }}>
                  <Typography variant="caption" fontWeight={600} color="text.secondary">
                    LOADED & READY
                  </Typography>
                </MenuItem>
                {groupedModels.loaded.map(renderMenuItem)}
                {groupedModels.notLoaded?.length > 0 && <Divider sx={{ my: 1 }} />}
              </>
            )}
            {groupedModels.notLoaded?.length > 0 && (
              <>
                <MenuItem disabled sx={{ opacity: 1, py: 0.5 }}>
                  <Typography variant="caption" fontWeight={600} color="text.secondary">
                    NOT LOADED
                  </Typography>
                </MenuItem>
                {groupedModels.notLoaded.map(renderMenuItem)}
              </>
            )}
          </>
        ) : (
          groupedModels.all?.map(renderMenuItem)
        )}
      </Select>
    </FormControl>
  );
}

// Helper function to format file size
function formatFileSize(bytes) {
  if (!bytes || bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(1))} ${sizes[i]}`;
}
