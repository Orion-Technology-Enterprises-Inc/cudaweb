'use client';

import { Box, Card, CardContent, IconButton, Typography } from '@mui/material';
import { compareTrainingJobs, getTimeInfo } from './trainingJobUtils';
import { memo, useMemo, useState } from 'react';

import TrainingActionButtons from './TrainingActionButtons';
import TrainingCompletedStatus from './TrainingCompletedStatus';
import TrainingJobHeader from './TrainingJobHeader';
import TrainingJobInfo from './TrainingJobInfo';
import TrainingRunningStatus from './TrainingRunningStatus';

// Component for expandable error text
const ExpandableErrorText = ({ error, maxLength = 100 }) => {
  const [expanded, setExpanded] = useState(false);
  const errorText = error || 'Training failed';
  const shouldTruncate = errorText.length > maxLength;
  const displayText = expanded || !shouldTruncate ? errorText : `${errorText.substring(0, maxLength)}...`;

  if (!shouldTruncate) {
    return (
      <Typography variant="caption" color="error.main" sx={{ wordBreak: 'break-word' }}>
        {errorText}
      </Typography>
    );
  }

  return (
    <Box>
      <Typography variant="caption" color="error.main" sx={{ wordBreak: 'break-word', display: 'block' }}>
        {displayText}
      </Typography>
      <IconButton
        size="small"
        onClick={() => setExpanded(!expanded)}
        sx={{ mt: 0.5, minWidth: 'auto', p: 0, textTransform: 'none', fontSize: '0.75rem' }}
        color="error">
        {expanded ? 'Show less' : 'See more'}
      </IconButton>
    </Box>
  );
};

/**
 * Training Job Card Component
 * Displays training job information with progress and actions
 */
const TrainingJobCard = memo(
  ({
    job,
    onCancel,
    onDelete,
    onViewDetails,
    onResume,
    onPause,
    onConvertToGGUF,
    onRetry,
    onDuplicate,
    onViewLogs,
    metrics = []
  }) => {
    // Memoize parsed data to avoid re-parsing on every render
    const parsedData = useMemo(() => {
      try {
        const note = job.note ? JSON.parse(job.note) : {};
        // Handle empty string or null detail
        let detail = {};
        if (job.detail) {
          if (typeof job.detail === 'string') {
            if (job.detail.trim() === '' || job.detail === 'null') {
              detail = {};
            } else {
              try {
                detail = JSON.parse(job.detail);
              } catch (e) {
                console.warn('Failed to parse detail JSON:', job.detail, e);
                detail = {};
              }
            }
          } else if (typeof job.detail === 'object') {
            detail = job.detail;
          }
        }
        const modelInfo = job.modelInfo ? JSON.parse(job.modelInfo) : {};

        // Calculate total epochs - use training config, never use job.totalCount (which might be steps)
        const totalEpochs = note.trainingConfig?.epochs || 3;
        // Use detail.epoch as primary source (updated every logging_steps), fallback to job.completedCount
        // This matches TrainingDetailsDialog.js logic
        const currentEpoch = detail.epoch !== undefined ? detail.epoch : job.completedCount || 0;

        // Calculate progress with priority: progressPercentage > step-based > progressStep > epoch-based
        // Cap at 99% if phase is not 'completed' to avoid showing 100% before training actually finishes
        const progress = (() => {
          let calculatedProgress = 0;

          // Priority 1: Use progressPercentage from detail (from IPC or database)
          if (detail.progressPercentage !== undefined && detail.progressPercentage !== null) {
            calculatedProgress = Math.round(detail.progressPercentage);
          }
          // Priority 2: Calculate from currentStep and totalSteps (matches terminal output)
          else if (detail.currentStep !== undefined && detail.totalSteps && detail.totalSteps > 0) {
            calculatedProgress = Math.round((detail.currentStep / detail.totalSteps) * 100);
          }
          // Priority 3: Use progressStep from detail
          else if (detail.progressStep !== undefined && detail.progressStep !== null) {
            calculatedProgress = Math.round(detail.progressStep);
          }
          // Priority 4: Fallback to epoch-based calculation
          else {
            calculatedProgress = totalEpochs > 0 ? Math.round((currentEpoch / totalEpochs) * 100) : 0;
          }

          // Cap at 99% if training is still in progress (not completed)
          // Only show 100% when phase is 'completed' or job status is 1 (completed)
          if (calculatedProgress >= 100 && detail.phase !== 'completed' && job.status !== 1) {
            calculatedProgress = 99;
          }

          return Math.min(100, calculatedProgress);
        })();

        return {
          note,
          detail,
          modelInfo,
          progress
        };
      } catch (e) {
        console.error('Failed to parse job data:', e, job);
        return {
          note: {},
          detail: {},
          modelInfo: {},
          progress: 0
        };
      }
    }, [job.note, job.detail, job.modelInfo, job.completedCount, job.totalCount, job.status]);

    const { note, detail, modelInfo, progress } = parsedData;

    // Debug: Log GGUF info if available
    if (job.status === 1 && note.ggufPath) {
      console.log('[TrainingJobCard] GGUF info found:', {
        ggufPath: note.ggufPath,
        ggufQuantization: note.ggufQuantization
      });
    } else if (job.status === 1 && !note.ggufPath) {
      const hasModelPath = !!(note.modelPath || detail.modelPath);
      // Only warn if both model path and GGUF are missing (e.g. note never updated)
      if (detail.phase !== 'converting_to_gguf' && detail.phase !== 'training' && !hasModelPath) {
        const debugInfo = {
          taskId: job.id,
          hasNote: !!job.note,
          parsedNoteKeys: Object.keys(note),
          modelPathInNote: note.modelPath || 'not found',
          modelPathInDetail: detail.modelPath || 'not found',
        };
        console.warn('[TrainingJobCard] No model path or GGUF in note for completed task:', JSON.stringify(debugInfo, null, 2));
      }
    }

    // Get model path from note or detail (fallback)
    const modelPath = note.modelPath || detail.modelPath;

    // Calculate total epochs - use training config, never use job.totalCount (which might be steps)
    const totalEpochs = note.trainingConfig?.epochs || 3;
    // Use detail.epoch as primary source (updated every logging_steps), fallback to job.completedCount
    // This matches TrainingDetailsDialog.js logic
    const currentEpoch = detail.epoch !== undefined ? detail.epoch : job.completedCount || 0;

    // Calculate estimated time remaining
    const timeEstimate = useMemo(() => {
      if (job.status !== 0) return null;

      // First, try to get ETA from latest metric
      if (metrics.length > 0) {
        const lastMetric = metrics[metrics.length - 1];
        if (
          lastMetric?.metrics?.eta &&
          lastMetric.metrics.eta !== 'unknown' &&
          lastMetric.metrics.eta !== 'calculating...'
        ) {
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

      // Calculate epochs info
      const totalEpochsCalc = note.trainingConfig?.epochs || 3;
      // Use detail.epoch as primary source (updated every logging_steps), fallback to job.completedCount
      // This matches TrainingDetailsDialog.js logic
      const currentEpochCalc = detail.epoch !== undefined ? detail.epoch : job.completedCount || 0;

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
      const remainingEpochs = totalEpochsCalc - currentEpochCalc;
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
    }, [metrics, detail, job.status, job.totalCount, job.completedCount, note.trainingConfig?.epochs]);

    // Get chart data for mini chart
    const chartData = useMemo(() => {
      if (metrics.length === 0 || job.status !== 0) return [];
      return metrics.map(m => ({
        step: m.step,
        epoch: m.epoch,
        loss: m.loss,
        xValue: m.step ?? (m.epoch !== null ? m.epoch : 0)
      }));
    }, [metrics, job.status]);

    // Calculate dataset count text
    const dbCount = note.datasetIds?.length || 0;
    const localCount = note.localDatasetFiles?.length || 0;
    const total = dbCount + localCount;
    const datasetCountText =
      dbCount > 0 && localCount > 0
        ? `${total} (${dbCount} database + ${localCount} local)`
        : localCount > 0
        ? `${total} (${localCount} local)`
        : total;

    // Calculate completed status content
    const timeInfo = job.status === 1 ? getTimeInfo(job) : null;
    const finalLoss =
      job.status === 1
        ? detail.loss || detail.metrics?.final_loss || detail.metrics?.train_loss || detail.metrics?.loss
        : undefined;
    const validationLoss =
      job.status === 1
        ? detail.metrics?.eval_loss || detail.metrics?.validation_loss || detail.metrics?.val_loss
        : undefined;

    return (
      <Card variant="outlined">
        <CardContent>
          <TrainingJobHeader taskName={note.taskName} status={job.status} />
          <TrainingJobInfo
            modelInfo={modelInfo}
            note={note}
            job={job}
            detail={detail}
            datasetCountText={datasetCountText}
          />
          {job.status === 0 && (
            <TrainingRunningStatus
              job={job}
              detail={detail}
              progress={progress}
              timeEstimate={timeEstimate}
              chartData={chartData}
              totalEpochs={totalEpochs}
            />
          )}
          {job.status === 1 && (
            <TrainingCompletedStatus
              job={job}
              note={note}
              detail={detail}
              timeInfo={timeInfo}
              finalLoss={finalLoss}
              validationLoss={validationLoss}
              modelPath={modelPath}
              onConvertToGGUF={onConvertToGGUF}
            />
          )}
          {job.status === 2 && (
            <ExpandableErrorText error={detail.error || "Training failed"} />
          )}
          <TrainingActionButtons
            job={job}
            onCancel={onCancel}
            onDelete={onDelete}
            onViewDetails={onViewDetails}
            onRetry={onRetry}
            onDuplicate={onDuplicate}
            onViewLogs={onViewLogs}
          />
        </CardContent>
      </Card>
    );
  },
  compareTrainingJobs
);

TrainingJobCard.displayName = 'TrainingJobCard';

export default TrainingJobCard;
export { getStatusLabel, getStatusColor } from './trainingJobUtils';
