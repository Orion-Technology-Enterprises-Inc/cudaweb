'use client';

import { useMemo } from 'react';
import {
  Box,
  Card,
  CardContent,
  LinearProgress,
  CircularProgress,
  Typography,
  Chip,
  Stack,
  useTheme
} from '@mui/material';
import PsychologyIcon from '@mui/icons-material/Psychology';
import TimerIcon from '@mui/icons-material/Timer';
import CheckCircleIcon from '@mui/icons-material/CheckCircle';

/**
 * Enhanced Training Progress Card Component
 * Displays comprehensive training progress with time estimates
 */
export default function TrainingProgressCard({ 
  job,
  metrics = [],
  onViewDetails
}) {
  const theme = useTheme();

  const parsedData = useMemo(() => {
    try {
      const note = job.note ? JSON.parse(job.note) : {};
      let detail = {};
      if (job.detail) {
        if (typeof job.detail === 'string' && job.detail.trim() && job.detail !== 'null') {
          try {
            detail = JSON.parse(job.detail);
          } catch (e) {
            detail = {};
          }
        } else if (typeof job.detail === 'object') {
          detail = job.detail;
        }
      }
      const modelInfo = job.modelInfo ? JSON.parse(job.modelInfo) : {};
      
      // Calculate total epochs - use training config, never use job.totalCount (which might be steps)
      const totalEpochs = note.trainingConfig?.epochs || 3;
      const currentEpoch = job.completedCount || 0;
      
      // Use step-based percentage if available, otherwise fallback to epoch-based
      const progressPercentage = detail.progressPercentage;
      const progress = progressPercentage !== undefined && progressPercentage !== null
        ? Math.round(progressPercentage)
        : (totalEpochs > 0 ? Math.round((currentEpoch / totalEpochs) * 100) : 0);
      
      return { note, detail, modelInfo, progress, totalEpochs, currentEpoch, progressPercentage };
    } catch (e) {
      return { note: {}, detail: {}, modelInfo: {}, progress: 0, totalEpochs: 3, currentEpoch: 0 };
    }
  }, [job]);

  const { note, detail, modelInfo, progress, totalEpochs, currentEpoch, progressPercentage } = parsedData;

  // Calculate time estimate - use ETA from metrics if available, otherwise calculate
  const timeEstimate = useMemo(() => {
    // First, try to get ETA from latest metric
    if (metrics.length > 0) {
      const lastMetric = metrics[metrics.length - 1];
      if (lastMetric?.metrics?.eta && lastMetric.metrics.eta !== 'unknown' && lastMetric.metrics.eta !== 'calculating...') {
        return lastMetric.metrics.eta;
      }
    }
    
    // Fallback to calculated ETA
    if (metrics.length < 2 || detail.phase !== 'training') return null;
    
    // Get timestamps of first and last metric
    const firstMetric = metrics[0];
    const lastMetric = metrics[metrics.length - 1];
    
    if (!firstMetric?.timestamp || !lastMetric?.timestamp) return null;
    
    const elapsed = (lastMetric.timestamp - firstMetric.timestamp) / 1000; // seconds
    const stepsCompleted = (lastMetric.step ?? 0) - (firstMetric.step ?? 0);
    
    if (stepsCompleted <= 0) return null;
    
    const stepsPerSecond = stepsCompleted / elapsed;
    
    // Use step-based calculation if totalSteps available
    if (detail.totalSteps && detail.currentStep !== undefined) {
      const remainingSteps = detail.totalSteps - detail.currentStep;
      const remainingSeconds = remainingSteps / stepsPerSecond;
      
      if (remainingSeconds < 60) {
        return `${Math.round(remainingSeconds)}s`;
      } else if (remainingSeconds < 3600) {
        return `${Math.round(remainingSeconds / 60)}m`;
      } else {
        const hours = Math.floor(remainingSeconds / 3600);
        const minutes = Math.round((remainingSeconds % 3600) / 60);
        return `${hours}h ${minutes}m`;
      }
    }
    
    // Fallback to epoch-based calculation
    const remainingEpochs = totalEpochs - currentEpoch;
    const stepsPerEpoch = detail.steps_per_epoch || 100; // Estimate if not available
    const remainingSteps = remainingEpochs * stepsPerEpoch;
    const remainingSeconds = remainingSteps / stepsPerSecond;
    
    if (remainingSeconds < 60) {
      return `${Math.round(remainingSeconds)}s`;
    } else if (remainingSeconds < 3600) {
      return `${Math.round(remainingSeconds / 60)}m`;
    } else {
      const hours = Math.floor(remainingSeconds / 3600);
      const minutes = Math.round((remainingSeconds % 3600) / 60);
      return `${hours}h ${minutes}m`;
    }
  }, [metrics, detail, totalEpochs, currentEpoch]);

  // Get loss trend indicator
  const lossTrend = useMemo(() => {
    if (metrics.length < 2) return null;
    const losses = metrics.map(m => m.loss).filter(l => l !== null && l !== undefined);
    if (losses.length < 2) return null;
    
    const recent = losses.slice(-5);
    const older = losses.slice(0, 5);
    if (older.length === 0) return null;
    
    const recentAvg = recent.reduce((a, b) => a + b, 0) / recent.length;
    const olderAvg = older.reduce((a, b) => a + b, 0) / older.length;
    const change = ((recentAvg - olderAvg) / olderAvg) * 100;
    
    if (change < -2) return { type: 'decreasing', color: theme.palette.success.main };
    if (change > 2) return { type: 'increasing', color: theme.palette.error.main };
    return { type: 'stable', color: theme.palette.text.secondary };
  }, [metrics, theme]);

  const getPhaseLabel = (phase) => {
    const phaseLabels = {
      'initializing': 'Initializing...',
      'loading_datasets': 'Loading datasets...',
      'loading_model': 'Loading model...',
      'preparing_dataset': 'Preparing dataset...',
      'dataset_ready': 'Dataset ready',
      'model_loaded': 'Model loaded',
      'training': 'Training',
      'saving_model': 'Saving model...',
      'completed': 'Completed'
    };
    return phaseLabels[phase] || phase || 'Preparing...';
  };

  return (
    <Card variant="outlined" sx={{ height: '100%' }}>
      <CardContent>
        <Stack spacing={2}>
          {/* Header */}
          <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
            <Box>
              <Typography variant="subtitle1" fontWeight={600} sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                <PsychologyIcon fontSize="small" />
                {note.taskName || 'Model Training'}
              </Typography>
              <Typography variant="caption" color="text.secondary" sx={{ mt: 0.5, display: 'block' }}>
                {modelInfo.modelName || modelInfo.modelId || 'Unknown Model'}
              </Typography>
            </Box>
            <Chip 
              label={detail.phase === 'training' ? 'Training' : getPhaseLabel(detail.phase)} 
              size="small" 
              color="primary"
              variant="outlined"
            />
          </Box>

          {/* Overall Progress */}
          <Box>
            <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 0.5 }}>
              <Typography variant="caption" color="text.secondary">
                Overall Progress
              </Typography>
              <Typography variant="caption" fontWeight={600}>
                {progress}%
              </Typography>
            </Box>
            <LinearProgress 
              variant="determinate" 
              value={detail.progressStep !== undefined ? detail.progressStep : progress} 
              sx={{ height: 8, borderRadius: 1 }} 
            />
          </Box>

          {/* Epoch Progress */}
          {detail.phase === 'training' && (
            <Box>
              <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 0.5 }}>
                <Typography variant="caption" color="text.secondary">
                  Epoch Progress
                </Typography>
                <Typography variant="caption" fontWeight={600}>
                  {Number(currentEpoch || 0).toFixed(2)} / {totalEpochs}
                </Typography>
              </Box>
              <Box sx={{ position: 'relative', display: 'inline-flex', width: '100%' }}>
                <CircularProgress
                  variant="determinate"
                  value={(currentEpoch / totalEpochs) * 100}
                  size={60}
                  thickness={4}
                  sx={{ color: theme.palette.primary.main }}
                />
                <Box
                  sx={{
                    top: 0,
                    left: 0,
                    bottom: 0,
                    right: 0,
                    position: 'absolute',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  <Typography variant="caption" component="div" color="text.secondary">
                    {Math.round((currentEpoch / totalEpochs) * 100)}%
                  </Typography>
                </Box>
              </Box>
            </Box>
          )}

          {/* Status Message */}
          {detail.statusMessage && (
            <Box>
              <Typography variant="caption" color="primary.main" sx={{ fontWeight: 500 }}>
                {detail.statusMessage}
              </Typography>
            </Box>
          )}

          {/* Metrics */}
          {detail.phase === 'training' && (
            <Stack spacing={1}>
              {detail.loss !== undefined && (
                <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <Typography variant="caption" color="text.secondary">
                    Loss:
                  </Typography>
                  <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
                    <Typography 
                      variant="caption" 
                      fontWeight={600}
                      sx={{ color: lossTrend?.color }}
                    >
                      {typeof detail.loss === 'number' ? detail.loss.toFixed(4) : detail.loss}
                    </Typography>
                    {lossTrend && (
                      <Chip 
                        label={lossTrend.type === 'decreasing' ? '↓' : lossTrend.type === 'increasing' ? '↑' : '→'}
                        size="small"
                        sx={{ 
                          height: 16, 
                          minWidth: 20,
                          bgcolor: lossTrend.color,
                          color: 'white',
                          fontSize: '0.6rem'
                        }}
                      />
                    )}
                  </Box>
                </Box>
              )}
              {detail.step !== undefined && (
                <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <Typography variant="caption" color="text.secondary">
                    Step:
                  </Typography>
                  <Typography variant="caption" fontWeight={600}>
                    {detail.step}
                  </Typography>
                </Box>
              )}
            </Stack>
          )}

          {/* Time Estimate */}
          {timeEstimate && (
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
              <TimerIcon sx={{ fontSize: 16, color: theme.palette.text.secondary }} />
              <Typography variant="caption" color="text.secondary">
                Est. remaining: {timeEstimate}
              </Typography>
            </Box>
          )}

          {/* Phase Indicator with Spinner */}
          {detail.phase && detail.phase !== 'training' && (
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
              <CircularProgress size={16} sx={{ color: theme.palette.primary.main }} />
              <Typography variant="caption" color="text.secondary">
                {getPhaseLabel(detail.phase)}
              </Typography>
            </Box>
          )}

          {/* Completed Indicator */}
          {job.status === 1 && (
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, color: theme.palette.success.main }}>
              <CheckCircleIcon sx={{ fontSize: 16 }} />
              <Typography variant="caption">
                Completed {job.endTime && `at ${new Date(job.endTime).toLocaleString()}`}
              </Typography>
            </Box>
          )}
        </Stack>
      </CardContent>
    </Card>
  );
}



