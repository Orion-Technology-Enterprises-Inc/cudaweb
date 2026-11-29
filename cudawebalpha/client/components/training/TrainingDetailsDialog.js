'use client';

import {
  Box,
  Button,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  Paper,
  Tab,
  Tabs,
  Typography
} from '@mui/material';
import { getStatusColor, getStatusLabel } from './TrainingJobCard';
import { useMemo, useState } from 'react';

import TrainingMetricsChart from './TrainingMetricsChart';
import { toast } from 'sonner';

/**
 * Training Details Dialog Component
 * Displays comprehensive training job details with tabs
 */
export default function TrainingDetailsDialog({ open, onClose, job, metrics = [] }) {
  const [activeTab, setActiveTab] = useState(0);

  const parsedData = useMemo(() => {
    if (!job) return { note: {}, detail: {}, modelInfo: {} };

    try {
      return {
        note: job.note ? JSON.parse(job.note) : {},
        detail: job.detail ? (typeof job.detail === 'string' ? JSON.parse(job.detail) : job.detail) : {},
        modelInfo: job.modelInfo ? JSON.parse(job.modelInfo) : {}
      };
    } catch (e) {
      return { note: {}, detail: {}, modelInfo: {} };
    }
  }, [job]);

  const { note, detail, modelInfo } = parsedData;

  // Calculate total epochs - use training config, never use job.totalCount (which might be steps)
  const totalEpochs = note.trainingConfig?.epochs || 3;

  // Get chart data
  const chartData = useMemo(() => {
    if (metrics.length === 0) return [];
    return metrics.map(m => ({
      step: m.step,
      epoch: m.epoch,
      loss: m.loss,
      validationLoss: m.validationLoss,
      xValue: m.step ?? (m.epoch !== null ? m.epoch : 0)
    }));
  }, [metrics]);

  if (!job) return null;

  return (
    <Dialog open={open} onClose={onClose} maxWidth="md" fullWidth>
      <DialogTitle>Training Job Details</DialogTitle>
      <DialogContent dividers sx={{ p: 0 }}>
        <Tabs
          value={activeTab}
          onChange={(e, v) => setActiveTab(v)}
          sx={{ borderBottom: 1, borderColor: "divider" }}
        >
          <Tab label="Overview" />
          <Tab label="Metrics" />
          <Tab label="Configuration" />
          <Tab label="Logs" />
        </Tabs>

        <Box sx={{ p: 3, maxHeight: "60vh", overflowY: "auto" }}>
          {/* Overview Tab */}
          {activeTab === 0 && (
            <Box sx={{ display: "flex", flexDirection: "column", gap: 2 }}>
              {/* Basic Info */}
              <Box>
                <Typography
                  variant="subtitle2"
                  color="text.secondary"
                  gutterBottom
                >
                  Task Name
                </Typography>
                <Typography variant="body1">
                  {note.taskName || "Model Training"}
                </Typography>
              </Box>

              <Divider />

              {/* Status */}
              <Box>
                <Typography
                  variant="subtitle2"
                  color="text.secondary"
                  gutterBottom
                >
                  Status
                </Typography>
                <Chip
                  label={getStatusLabel(job.status)}
                  size="small"
                  color={getStatusColor(job.status)}
                />
              </Box>

              <Divider />

              {/* Model Info */}
              <Box>
                <Typography
                  variant="subtitle2"
                  color="text.secondary"
                  gutterBottom
                >
                  Model Information
                </Typography>
                <Typography variant="body2">
                  <strong>Name:</strong>{" "}
                  {modelInfo.modelName || modelInfo.modelId || "Unknown"}
                </Typography>
                {modelInfo.providerName && (
                  <Typography variant="body2">
                    <strong>Provider:</strong> {modelInfo.providerName}
                  </Typography>
                )}
              </Box>

              <Divider />

              {/* GGUF Conversion Status */}
              {job.status === 1 && (
                <>
                  <Box>
                    <Typography
                      variant="subtitle2"
                      color="text.secondary"
                      gutterBottom
                    >
                      GGUF Conversion
                    </Typography>
                    {note.ggufPath || detail.ggufPath ? (
                      <Box
                        sx={{
                          display: "flex",
                          flexDirection: "column",
                          gap: 1,
                        }}
                      >
                        <Box
                          sx={{ display: "flex", alignItems: "center", gap: 1 }}
                        >
                          <Chip
                            label="Converted"
                            size="small"
                            color="success"
                          />
                          {note.ggufQuantization && (
                            <Chip
                              label={note.ggufQuantization.toUpperCase()}
                              size="small"
                              variant="outlined"
                            />
                          )}
                        </Box>
                        <Button
                          size="small"
                          variant="outlined"
                          color="primary"
                          onClick={async () => {
                            const ggufPath = note.ggufPath || detail.ggufPath;
                            if (window.electron?.shell?.showItemInFolder) {
                              try {
                                const result =
                                  await window.electron.shell.showItemInFolder(
                                    ggufPath
                                  );
                                if (!result.success) {
                                  // Fallback: copy path to clipboard
                                  navigator.clipboard.writeText(ggufPath);
                                  toast.error(
                                    `Failed to open location. Path copied to clipboard:\n${ggufPath}`
                                  );
                                }
                              } catch (error) {
                                // Fallback: copy path to clipboard
                                navigator.clipboard.writeText(ggufPath);
                                toast.error(
                                  `Failed to open location. Path copied to clipboard:\n${ggufPath}`
                                );
                              }
                            } else {
                              // Fallback: copy path to clipboard
                              navigator.clipboard.writeText(ggufPath);
                              toast.success(`Path copied to clipboard:\n${ggufPath}`);
                            }
                          }}
                          sx={{ alignSelf: "flex-start", mt: 0.5 }}
                        >
                          Open File Location
                        </Button>
                        {(note.ggufPath || detail.ggufPath) && (
                          <Typography
                            variant="caption"
                            color="text.secondary"
                            sx={{ mt: 0.5 }}
                          >
                            {note.ggufPath || detail.ggufPath}
                          </Typography>
                        )}
                      </Box>
                    ) : (
                      <Box
                        sx={{
                          display: "flex",
                          flexDirection: "column",
                          gap: 1,
                        }}
                      >
                        <Chip
                          label="Not Converted"
                          size="small"
                          color="default"
                        />
                        {detail.phase !== "converting_to_gguf" &&
                          detail.gguf !== true && (
                            <Button
                              size="small"
                              variant="outlined"
                              color="primary"
                              onClick={() => {
                                if (window.electron?.training?.convertToGGUF) {
                                  window.electron.training
                                    .convertToGGUF(job.id, "f16")
                                    .then((result) => {
                                      if (result.success) {
                                        console.log("GGUF conversion started");
                                      } else {
                                        toast.error(
                                          `Failed to start GGUF conversion: ${
                                            result.error || "Unknown error"
                                          }`
                                        );
                                      }
                                    })
                                    .catch((err) => {
                                      console.error(
                                        "Error starting GGUF conversion:",
                                        err
                                      );
                                      toast.error(
                                        `Error: ${
                                          err.message || "Unknown error"
                                        }`
                                      );
                                    });
                                } else {
                                  toast.error("GGUF conversion not available");
                                }
                              }}
                              sx={{ alignSelf: "flex-start", mt: 0.5 }}
                            >
                              Convert to GGUF
                            </Button>
                          )}
                        {detail.phase === "converting_to_gguf" &&
                          detail.gguf !== true && (
                            <Typography
                              variant="caption"
                              color="primary.main"
                              sx={{ mt: 0.5 }}
                            >
                              Converting to GGUF format...
                            </Typography>
                          )}
                      </Box>
                    )}
                  </Box>
                  <Divider />
                </>
              )}

              {/* Datasets */}
              <Box>
                <Typography
                  variant="subtitle2"
                  color="text.secondary"
                  gutterBottom
                >
                  Datasets
                </Typography>
                <Typography variant="body2">
                  <strong>Total Count:</strong>{" "}
                  {(note.datasetIds?.length || 0) +
                    (note.localDatasetFiles?.length || 0)}
                </Typography>
                {note.datasetIds && note.datasetIds.length > 0 && (
                  <Typography variant="body2" sx={{ mt: 0.5 }}>
                    <strong>Database Datasets:</strong> {note.datasetIds.length}
                  </Typography>
                )}
                {note.localDatasetFiles &&
                  note.localDatasetFiles.length > 0 && (
                    <Typography variant="body2" sx={{ mt: 0.5 }}>
                      <strong>Local Dataset Files:</strong>{" "}
                      {note.localDatasetFiles.length}
                    </Typography>
                  )}
              </Box>

              <Divider />

              {/* Progress */}
              {job.status === 0 && (
                <>
                  <Box>
                    <Typography
                      variant="subtitle2"
                      color="text.secondary"
                      gutterBottom
                    >
                      Progress
                    </Typography>
                    <Typography variant="body2">
                      <strong>Epoch:</strong>{" "}
                      {(() => {
                        // Use detail.epoch as primary source (updated every logging_steps), fallback to job.completedCount
                        const currentEpoch =
                          Number(
                            detail.epoch !== undefined
                              ? detail.epoch
                              : job.completedCount || 0
                          ) || 0;
                        // Round to 2 decimal places for cleaner display
                        return currentEpoch.toFixed(2);
                      })()}{" "}
                      / {totalEpochs}
                    </Typography>
                    {detail.loss !== undefined && (
                      <Typography variant="body2">
                        <strong>Loss:</strong>{" "}
                        {typeof detail.loss === "number"
                          ? detail.loss.toFixed(4)
                          : detail.loss}
                      </Typography>
                    )}
                  </Box>
                  <Divider />
                </>
              )}

              {/* Timestamps */}
              <Box>
                <Typography
                  variant="subtitle2"
                  color="text.secondary"
                  gutterBottom
                >
                  Timestamps
                </Typography>
                {job.createTime && (
                  <Typography variant="body2">
                    <strong>Created:</strong>{" "}
                    {new Date(job.createTime).toLocaleString()}
                  </Typography>
                )}
                {job.startTime && (
                  <Typography variant="body2">
                    <strong>Started:</strong>{" "}
                    {new Date(job.startTime).toLocaleString()}
                  </Typography>
                )}
                {job.endTime && (
                  <Typography variant="body2">
                    <strong>Ended:</strong>{" "}
                    {new Date(job.endTime).toLocaleString()}
                  </Typography>
                )}
              </Box>
            </Box>
          )}

          {/* Metrics Tab */}
          {activeTab === 1 && (
            <Box>
              {chartData.length > 0 ? (
                <>
                  <Typography
                    variant="subtitle2"
                    color="text.secondary"
                    gutterBottom
                  >
                    Loss Curve
                  </Typography>
                  <Paper sx={{ p: 2, mt: 1 }}>
                    <TrainingMetricsChart data={chartData} height={300} />
                  </Paper>

                  {detail.metrics && Object.keys(detail.metrics).length > 0 && (
                    <>
                      <Typography
                        variant="subtitle2"
                        color="text.secondary"
                        gutterBottom
                        sx={{ mt: 3 }}
                      >
                        Additional Metrics
                      </Typography>
                      <Box
                        component="pre"
                        sx={{
                          p: 2,
                          bgcolor: "background.default",
                          borderRadius: 1,
                          overflow: "auto",
                          fontSize: "0.875rem",
                        }}
                      >
                        {JSON.stringify(detail.metrics, null, 2)}
                      </Box>
                    </>
                  )}
                </>
              ) : (
                <Typography variant="body2" color="text.secondary">
                  No metrics data available yet
                </Typography>
              )}
            </Box>
          )}

          {/* Configuration Tab */}
          {activeTab === 2 && (
            <Box>
              {note.trainingConfig ? (
                <Box
                  component="pre"
                  sx={{
                    p: 2,
                    bgcolor: "background.default",
                    borderRadius: 1,
                    overflow: "auto",
                    fontSize: "0.875rem",
                  }}
                >
                  {JSON.stringify(note.trainingConfig, null, 2)}
                </Box>
              ) : (
                <Typography variant="body2" color="text.secondary">
                  No configuration data available
                </Typography>
              )}
            </Box>
          )}

          {/* Logs Tab */}
          {activeTab === 3 && (
            <Box>
              {job.status === 2 && detail.error ? (
                <>
                  <Typography variant="subtitle2" color="error" gutterBottom>
                    Error Log
                  </Typography>
                  <Box
                    sx={{
                      maxHeight: "400px",
                      overflowY: "auto",
                      p: 2,
                      bgcolor: "error.lighter",
                      borderRadius: 1,
                      border: "1px solid",
                      borderColor: "error.main",
                      mt: 1,
                    }}
                  >
                    <Typography
                      variant="body2"
                      color="error.main"
                      component="pre"
                      sx={{
                        whiteSpace: "pre-wrap",
                        wordBreak: "break-word",
                        fontFamily: "monospace",
                        fontSize: "0.875rem",
                        m: 0,
                      }}
                    >
                      {detail.error}
                    </Typography>
                  </Box>
                </>
              ) : (
                <Typography variant="body2" color="text.secondary">
                  No error logs available
                </Typography>
              )}
            </Box>
          )}
        </Box>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Close</Button>
      </DialogActions>
    </Dialog>
  );
}



