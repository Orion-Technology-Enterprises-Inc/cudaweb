/**
 * Get human-readable status label for training job status
 * @param {number} status - Job status code
 * @returns {string} Status label
 */
export const getStatusLabel = status => {
  switch (status) {
    case 0:
      return 'Running';
    case 1:
      return 'Completed';
    case 2:
      return 'Failed';
    case 3:
      return 'Cancelled';
    case 4:
      return 'Terminated';
    default:
      return 'Unknown';
  }
};

/**
 * Get Material-UI color for training job status
 * @param {number} status - Job status code
 * @returns {string} Color name
 */
export const getStatusColor = status => {
  switch (status) {
    case 0:
      return 'primary';
    case 1:
      return 'success';
    case 2:
      return 'error';
    case 3:
      return 'default';
    case 4:
      return 'warning';
    default:
      return 'default';
  }
};

/**
 * Format duration in milliseconds to human-readable string
 * @param {number} ms - Duration in milliseconds
 * @returns {string} Formatted duration (e.g., "1h 15m", "45m", "2h 30m 15s")
 */
export const formatDuration = ms => {
  if (!ms || ms < 0) return '0s';

  const seconds = Math.floor(ms / 1000);
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);

  if (days > 0) {
    const remainingHours = hours % 24;
    const remainingMinutes = minutes % 60;
    if (remainingHours > 0) {
      return `${days}d ${remainingHours}h`;
    }
    return `${days}d ${remainingMinutes}m`;
  }

  if (hours > 0) {
    const remainingMinutes = minutes % 60;
    if (remainingMinutes > 0) {
      return `${hours}h ${remainingMinutes}m`;
    }
    return `${hours}h`;
  }

  if (minutes > 0) {
    const remainingSeconds = seconds % 60;
    if (remainingSeconds > 0 && minutes < 10) {
      return `${minutes}m ${remainingSeconds}s`;
    }
    return `${minutes}m`;
  }

  return `${seconds}s`;
};

/**
 * Extract and format timing information from job object
 * @param {Object} job - Job object
 * @returns {Object} Timing information with formatted strings
 */
export const getTimeInfo = job => {
  // Handle both camelCase and database field names
  const createTime = job.createTime || job.createAt;
  const startTime = job.startTime || job.startAt;
  const endTime = job.endTime || job.endAt;

  let duration = null;
  if (startTime && endTime) {
    const start = new Date(startTime);
    const end = new Date(endTime);
    if (!isNaN(start.getTime()) && !isNaN(end.getTime())) {
      duration = formatDuration(end - start);
    }
  } else if (startTime && job.status === 0) {
    // For running jobs, calculate elapsed time
    const start = new Date(startTime);
    if (!isNaN(start.getTime())) {
      duration = formatDuration(Date.now() - start);
    }
  }

  return {
    createTime: createTime && !isNaN(new Date(createTime).getTime()) ? new Date(createTime) : null,
    startTime: startTime && !isNaN(new Date(startTime).getTime()) ? new Date(startTime) : null,
    endTime: endTime && !isNaN(new Date(endTime).getTime()) ? new Date(endTime) : null,
    duration
  };
};

/**
 * Get display training config that merges original config with runtime values
 * Runtime values (from detail) take precedence over original config values
 * @param {Object} originalConfig - Original training config from note.trainingConfig
 * @param {Object} detail - Runtime detail object containing actual values used during training
 * @returns {Object} Display config with runtime values and metadata about what was optimized
 */
export const getDisplayTrainingConfig = (originalConfig = {}, detail = {}) => {
  // Get runtime values from detail, fallback to original config
  const effectiveBatchSize = detail.effectiveBatchSize ?? originalConfig?.batchSize;
  const actualLearningRate = detail.learningRate ?? originalConfig?.learningRate;
  const originalBatchSize = detail.originalBatchSize ?? originalConfig?.batchSize;
  const originalLearningRate = detail.originalLearningRate ?? originalConfig?.learningRate;
  
  // Determine if values were optimized
  const isAutoOptimized = detail.effectiveBatchSize && detail.effectiveBatchSize !== originalBatchSize;
  const isLROptimized = detail.learningRate && detail.originalLearningRate && detail.learningRate !== detail.originalLearningRate;
  
  return {
    // Display values (runtime values take precedence)
    batchSize: effectiveBatchSize,
    learningRate: actualLearningRate,
    epochs: originalConfig?.epochs,
    validationSplit: originalConfig?.validationSplit,
    maxLength: originalConfig?.maxLength,
    
    // Original values for reference
    originalBatchSize,
    originalLearningRate,
    
    // Metadata about optimizations
    isAutoOptimized,
    isLROptimized,
    gradientAccumulationSteps: detail.gradientAccumulationSteps,
    
    // All other original config values
    ...originalConfig
  };
};

/**
 * Comparison function for React.memo to prevent unnecessary re-renders
 * Ensures detail changes trigger re-renders by comparing actual content
 * @param {Object} prevProps - Previous props
 * @param {Object} nextProps - Next props
 * @returns {boolean} True if props are equal (skip re-render), false otherwise
 */
export const compareTrainingJobs = (prevProps, nextProps) => {
  // Custom comparison function to prevent unnecessary re-renders
  // Fix 6: Ensure detail changes trigger re-renders
  const prev = prevProps.job;
  const next = nextProps.job;

  // Parse details to compare actual content, not just string reference
  let prevDetail = {};
  let nextDetail = {};
  try {
    prevDetail = typeof prev.detail === 'string' ? JSON.parse(prev.detail || '{}') : prev.detail || {};
    nextDetail = typeof next.detail === 'string' ? JSON.parse(next.detail || '{}') : next.detail || {};
  } catch (e) {
    // If parsing fails, fall back to string comparison
  }

  // Compare key fields that should trigger re-render
  const detailChanged =
    prevDetail.statusMessage !== nextDetail.statusMessage ||
    prevDetail.phase !== nextDetail.phase ||
    prevDetail.loss !== nextDetail.loss ||
    prevDetail.step !== nextDetail.step ||
    prevDetail.progressStep !== nextDetail.progressStep ||
    prevDetail.progressPercentage !== nextDetail.progressPercentage;

  // Only skip re-render if nothing relevant changed
  return (
    prev.id === next.id &&
    prev.status === next.status &&
    prev.completedCount === next.completedCount &&
    prev.totalCount === next.totalCount &&
    prev.note === next.note &&
    !detailChanged && // Re-render if detail changed
    prevProps.onResume === nextProps.onResume &&
    prev.modelInfo === next.modelInfo &&
    prev.endTime === next.endTime
  );
};

