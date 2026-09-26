'use client';

import { Box, CircularProgress, LinearProgress, Typography } from '@mui/material';

import TrainingMetricsChart from './TrainingMetricsChart';

// Constants
const PHASES = {
  LOADING_DATASETS: 'loading_datasets',
  DATASETS_LOADED: 'datasets_loaded',
  LOADING_MODEL: 'loading_model',
  MODEL_LOADED: 'model_loaded',
  PREPARING_DATASET: 'preparing_dataset',
  DATASET_READY: 'dataset_ready',
  LR_FINDER: 'lr_finder',
  LR_FINDER_COMPLETE: 'lr_finder_complete',
  SAVING_MODEL: 'saving_model',
  CONVERTING_TO_GGUF: 'converting_to_gguf',
  INITIALIZING: 'initializing',
  TRAINING: 'training',
  COMPLETED: 'completed',
};

const JOB_STATUS = {
  RUNNING: 0,
  COMPLETED: 1,
};

const CONSTANTS = {
  MAX_PROGRESS_PERCENTAGE: 100,
  MAX_PROGRESS_WHILE_RUNNING: 99,
  MAX_REASONABLE_EPOCHS: 10,
  MAX_ALLOWED_EPOCHS: 100,
  DEFAULT_EPOCHS: 3,
  CHART_HEIGHT: 60,
  CIRCULAR_PROGRESS_SIZE: 12,
  PROGRESS_BAR_HEIGHT: 8,
  LOSS_DECIMAL_PLACES: 4,
  EPOCH_DECIMAL_PLACES: 2,
};

// Phase message mappings
const PHASE_MESSAGES = {
  [PHASES.LOADING_DATASETS]: 'Fetching datasets...',
  [PHASES.LOADING_MODEL]: 'Loading base model...',
  [PHASES.PREPARING_DATASET]: 'Preparing dataset...',
  [PHASES.DATASET_READY]: 'Dataset ready',
  [PHASES.MODEL_LOADED]: 'Model loaded',
  [PHASES.LR_FINDER]: 'Finding optimal learning rate...',
  [PHASES.TRAINING]: 'Training...',
  [PHASES.SAVING_MODEL]: 'Saving model...',
  [PHASES.CONVERTING_TO_GGUF]: 'Converting to GGUF format...',
  [PHASES.INITIALIZING]: 'Initializing...',
  default: 'Preparing...',
};

const PHASE_INDICATOR_MESSAGES = {
  [PHASES.LOADING_DATASETS]: 'Loading datasets...',
  [PHASES.DATASETS_LOADED]: 'Datasets loaded ✓',
  [PHASES.LOADING_MODEL]: 'Loading model...',
  [PHASES.MODEL_LOADED]: 'Model loaded ✓',
  [PHASES.PREPARING_DATASET]: 'Preparing dataset...',
  [PHASES.DATASET_READY]: 'Dataset ready ✓',
  [PHASES.LR_FINDER_COMPLETE]: 'Learning rate optimization complete ✓',
  [PHASES.SAVING_MODEL]: 'Saving model...',
  [PHASES.COMPLETED]: 'Training completed ✓',
  [PHASES.INITIALIZING]: 'Initializing...',
};

/**
 * Helper function to get safe total epochs value
 * Prefers totalEpochs from detail (saved in DB), then falls back to prop
 */
const getSafeTotalEpochs = (totalEpochs) => {
  return totalEpochs ?? CONSTANTS.DEFAULT_EPOCHS;
};

/**
 * Calculate progress percentage with priority-based fallback
 * Caps at 99% if training is still in progress
 */
const calculateProgressValue = (detail, progress, job) => {
  let calculatedProgress = 0;

  // Priority 1: progressPercentage from detail
  if (detail.progressPercentage != null) {
    calculatedProgress = detail.progressPercentage;
  }
  // Priority 2: Calculate from currentStep and totalSteps
  else if (detail.currentStep != null && detail.totalSteps > 0) {
    calculatedProgress = Math.round(
      (detail.currentStep / detail.totalSteps) *
        CONSTANTS.MAX_PROGRESS_PERCENTAGE
    );
  }
  // Priority 3: progressStep from detail
  else if (detail.progressStep != null) {
    calculatedProgress = detail.progressStep;
  }
  // Priority 4: Fallback from prop
  else {
    calculatedProgress = progress || 0;
  }

  // Cap at 99% if training is still in progress
  const isCompleted =
    detail.phase === PHASES.COMPLETED || job.status === JOB_STATUS.COMPLETED;
  if (calculatedProgress >= CONSTANTS.MAX_PROGRESS_PERCENTAGE && !isCompleted) {
    return CONSTANTS.MAX_PROGRESS_WHILE_RUNNING;
  }

  return Math.min(CONSTANTS.MAX_PROGRESS_PERCENTAGE, calculatedProgress);
};

/**
 * Format learning rate for display
 */
const formatLearningRate = (learningRate) => {
  if (!learningRate) return "N/A";
  if (typeof learningRate === "number") {
    return learningRate.toExponential(1);
  }
  return learningRate;
};

/**
 * Get status message based on phase and detail
 * Only shows simple status messages, not detailed metrics (epoch/step/loss)
 */
const getStatusMessage = (detail, job) => {
  // Only use statusMessage if it exists and doesn't contain epoch/step/loss info
  // During training, statusMessage should be empty and we'll show phase-based message
  if (
    detail.statusMessage &&
    detail.statusMessage.trim() &&
    !detail.statusMessage.includes("Epoch")
  ) {
    return detail.statusMessage;
  }

  if (detail.phase === PHASES.LR_FINDER_COMPLETE) {
    return `Optimal learning rate found: ${formatLearningRate(
      detail.learningRate
    )}`;
  }

  if (detail.phase === PHASES.CONVERTING_TO_GGUF && detail.gguf !== true) {
    return PHASE_MESSAGES[PHASES.CONVERTING_TO_GGUF];
  }

  if (detail.phase && PHASE_MESSAGES[detail.phase]) {
    return PHASE_MESSAGES[detail.phase];
  }

  if (detail.phase) {
    return PHASE_MESSAGES.default;
  }

  if (job.status === JOB_STATUS.RUNNING) {
    return "Starting training...";
  }

  return "";
};

/**
 * Get phase indicator message
 */
const getPhaseIndicatorMessage = (detail) => {
  if (detail.phase === PHASES.LR_FINDER) {
    return `Finding optimal learning rate... (step ${
      detail.progressStep || 0
    }/${detail.totalSteps || CONSTANTS.MAX_PROGRESS_PERCENTAGE})`;
  }

  if (detail.phase === PHASES.CONVERTING_TO_GGUF && detail.gguf !== true) {
    return "Converting to GGUF...";
  }

  return PHASE_INDICATOR_MESSAGES[detail.phase] || "";
};

/**
 * Check if progress data is available
 */
const hasProgressData = (detail, progress) => {
  return (
    detail.progressPercentage != null ||
    detail.progressStep != null ||
    detail.currentStep != null ||
    progress > 0
  );
};

/**
 * Check if status message should be shown
 */
const shouldShowStatusMessage = (detail, job) => {
  return (
    detail.statusMessage ||
    (detail.phase && detail.phase !== PHASES.TRAINING) ||
    (!detail.statusMessage &&
      !detail.phase &&
      job.status === JOB_STATUS.RUNNING)
  );
};

/**
 * Running status component for training job card
 * Displays progress, status messages, training metrics, and phase indicators
 */
const TrainingRunningStatus = ({
  job,
  detail,
  progress,
  timeEstimate,
  chartData,
  totalEpochs,
}) => {
  // Prefer totalEpochs from detail (sent by Local HF (CUDA) training), fall back to prop
  const safeTotalEpochs = getSafeTotalEpochs(detail.totalEpochs ?? totalEpochs);

  const progressValue = calculateProgressValue(detail, progress, job);
  const statusMessage = getStatusMessage(detail, job);
  const phaseIndicatorMessage = getPhaseIndicatorMessage(detail);
  const isRunning = job.status === JOB_STATUS.RUNNING;
  const showStatusMessage = shouldShowStatusMessage(detail, job);
  const showProgress = hasProgressData(detail, progress);

  // Use epoch from detail (sent by Local HF (CUDA) training), not completedCount (which is step number)
  const currentEpoch = Number(detail.epoch ?? 0) || 0;

  return (
    <>
      <LinearProgress
        variant="determinate"
        value={progressValue}
        sx={{ mb: 1, height: CONSTANTS.PROGRESS_BAR_HEIGHT, borderRadius: 1 }}
      />

      {/* Status Message */}
      {showStatusMessage && (
        <Typography
          variant="caption"
          color="primary.main"
          sx={{ display: "block", mb: 0.5, fontWeight: 500 }}
        >
          {statusMessage}
        </Typography>
      )}

      {/* Progress Percentage */}
      {showProgress && (
        <Typography
          variant="caption"
          color="text.secondary"
          sx={{ display: "block", mb: 0.5 }}
        >
          Progress: {Math.round(progressValue)}%
          {detail.elapsedTime && ` • Elapsed: ${detail.elapsedTime}`}
          {(detail.remainingTime || detail.eta || timeEstimate) &&
            ` • Remaining: ${
              detail.remainingTime || detail.eta || timeEstimate
            }`}
          {detail.timePerIteration && ` • Rate: ${detail.timePerIteration}`}
        </Typography>
      )}

      {/* Training Progress - Show when job is running */}
      {isRunning && (
        <>
          {/* Epoch Display */}
          {(detail.epoch != null || job.completedCount != null) && (
            <Typography
              variant="caption"
              color="text.secondary"
              sx={{ display: "block" }}
            >
              Epoch {currentEpoch.toFixed(CONSTANTS.EPOCH_DECIMAL_PLACES)}/
              {Number.isInteger(safeTotalEpochs) ? safeTotalEpochs : safeTotalEpochs.toFixed(1)}
              {detail.epoch_progress != null &&
                detail.steps_per_epoch &&
                ` • ${Math.round(detail.epoch_progress)}% of epoch`}
            </Typography>
          )}

          {/* Loss Display */}
          {detail.loss != null && (
            <Typography
              variant="caption"
              color="text.secondary"
              sx={{ display: "block", mt: 0.5 }}
            >
              Loss:{" "}
              {typeof detail.loss === "number"
                ? detail.loss.toFixed(CONSTANTS.LOSS_DECIMAL_PLACES)
                : detail.loss}
            </Typography>
          )}

          {/* Step Display */}
          {(detail.step != null || detail.currentStep != null) && (
            <Typography
              variant="caption"
              color="text.secondary"
              sx={{ display: "block", mt: 0.5 }}
            >
              Step: {detail.currentStep ?? detail.step}
              {detail.totalSteps && ` / ${detail.totalSteps}`}
            </Typography>
          )}
        </>
      )}

      {/* Mini loss chart */}
      {detail.phase === PHASES.TRAINING && chartData?.length > 1 && (
        <Box sx={{ mt: 1, height: CONSTANTS.CHART_HEIGHT }}>
          <TrainingMetricsChart
            data={chartData}
            height={CONSTANTS.CHART_HEIGHT}
            compact={true}
            showValidation={false}
          />
        </Box>
      )}

      {/* Phase Indicator */}
      {detail.phase &&
        detail.phase !== PHASES.TRAINING &&
        phaseIndicatorMessage && (
          <Box sx={{ display: "flex", alignItems: "center", gap: 1, mt: 0.5 }}>
            <CircularProgress
              size={CONSTANTS.CIRCULAR_PROGRESS_SIZE}
              sx={{ color: "primary.main" }}
            />
            <Typography variant="caption" color="text.secondary">
              {phaseIndicatorMessage}
            </Typography>
          </Box>
        )}
    </>
  );
};

export default TrainingRunningStatus;

