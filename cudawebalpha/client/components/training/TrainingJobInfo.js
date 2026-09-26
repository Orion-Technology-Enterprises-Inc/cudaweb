'use client';

import { Box, Typography } from '@mui/material';
import { getDisplayTrainingConfig, getTimeInfo } from './trainingJobUtils';

/**
 * Information display component for training job
 * Shows model info, datasets, training config, and timing
 */
const TrainingJobInfo = ({ modelInfo, note, job, detail = {}, datasetCountText }) => {
  const timeInfo = getTimeInfo(job);

  // Get display config that merges original config with runtime values
  const displayConfig = getDisplayTrainingConfig(note.trainingConfig, detail);

  return (
    <>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
        Model: {modelInfo.modelName || modelInfo.modelId || "Unknown"}
        {modelInfo.providerName && ` (${modelInfo.providerName})`}
      </Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
        Datasets: {datasetCountText}
        {note.localDatasetFiles && note.localDatasetFiles.length > 0 && (
          <Box
            component="span"
            sx={{ display: "block", mt: 0.5, fontSize: "0.75rem" }}
          >
            {note.localDatasetFiles.slice(0, 2).map((file, idx) => {
              const fileName =
                typeof file === "string"
                  ? file.split(/[/\\]/).pop()
                  : file.name || file.path?.split(/[/\\]/).pop() || "Unknown";
              return (
                <span
                  key={idx}
                  title={typeof file === "string" ? file : file.path}
                >
                  {fileName}
                  {idx < Math.min(note.localDatasetFiles.length, 2) - 1
                    ? ", "
                    : ""}
                </span>
              );
            })}
            {note.localDatasetFiles.length > 2 &&
              ` +${note.localDatasetFiles.length - 2} more`}
          </Box>
        )}
      </Typography>
      {/* Training Configuration Summary */}
      {note.trainingConfig && (
        <Box sx={{ mb: 1 }}>
          <Typography
            variant="caption"
            color="text.secondary"
            sx={{ display: "flex", flexWrap: "wrap", gap: 1 }}
          >
            {/* Hide static epochs when training is running - it's shown dynamically in TrainingRunningStatus */}
            {note.trainingConfig.epochs && job.status !== 0 && (
              <span>
                Epochs:{" "}
                {job.status === 1
                  ? `${Number(job.completedCount || 0).toFixed(2)} / ${Number(
                      note.trainingConfig?.epochs || 3
                    ).toFixed(2)}`
                  : `${Number(note.trainingConfig?.epochs || 3).toFixed(2)}`}
              </span>
            )}
            {displayConfig.batchSize && (
              <span>
                Batch: {displayConfig.batchSize}
                {displayConfig.isAutoOptimized && (
                  <Box
                    component="span"
                    sx={{ ml: 0.5, fontSize: "0.7rem", opacity: 0.8 }}
                  >
                    (auto-optimized)
                  </Box>
                )}
              </span>
            )}
            {displayConfig.learningRate && (
              <span>
                LR:{" "}
                {typeof displayConfig.learningRate === "number"
                  ? displayConfig.learningRate.toExponential(1)
                  : displayConfig.learningRate}
                {displayConfig.isLROptimized && (
                  <Box
                    component="span"
                    sx={{ ml: 0.5, fontSize: "0.7rem", opacity: 0.8 }}
                  >
                    (optimized)
                  </Box>
                )}
              </span>
            )}
            {note.trainingConfig.validationSplit && (
              <span>
                Val Split:{" "}
                {Math.round(note.trainingConfig.validationSplit * 100)}%
              </span>
            )}
          </Typography>
        </Box>
      )}
      {/* Timing Information */}
      {timeInfo.createTime || timeInfo.startTime || timeInfo.duration ? (
        <Box sx={{ mb: 1 }}>
          {/* Only show Created if it differs from Started to avoid redundancy, or if there's no startTime */}
          {timeInfo.createTime &&
            job.status !== 1 &&
            (() => {
              // If no startTime, show Created
              if (!timeInfo.startTime) {
                return (
                  <Typography
                    variant="caption"
                    color="text.secondary"
                    sx={{ display: "block" }}
                  >
                    Created: {timeInfo.createTime.toLocaleString()}
                  </Typography>
                );
              }
              // If startTime exists, only show Created if it's different (more than 1 second difference)
              const createTimeMs = timeInfo.createTime.getTime();
              const startTimeMs = timeInfo.startTime.getTime();
              if (Math.abs(createTimeMs - startTimeMs) > 1000) {
                return (
                  <Typography
                    variant="caption"
                    color="text.secondary"
                    sx={{ display: "block" }}
                  >
                    Created: {timeInfo.createTime.toLocaleString()}
                  </Typography>
                );
              }
              return null;
            })()}
          {timeInfo.startTime && job.status === 0 && (
            <Typography
              variant="caption"
              color="text.secondary"
              sx={{ display: "block" }}
            >
              Started: {timeInfo.startTime.toLocaleString()}
              {timeInfo.duration && ` • Running: ${timeInfo.duration}`}
            </Typography>
          )}
          {timeInfo.startTime && (job.status === 2 || job.status === 3) && (
            <Typography
              variant="caption"
              color="text.secondary"
              sx={{ display: "block" }}
            >
              Started: {timeInfo.startTime.toLocaleString()}
              {timeInfo.duration && ` • Duration: ${timeInfo.duration}`}
            </Typography>
          )}
        </Box>
      ) : null}
    </>
  );
};

export default TrainingJobInfo;

