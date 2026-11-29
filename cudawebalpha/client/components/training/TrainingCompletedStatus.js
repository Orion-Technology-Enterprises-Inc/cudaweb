'use client';

import { Box, Button, Typography } from '@mui/material';
import { toast } from 'sonner';

/**
 * Completed status component for training job card
 * Displays completion info, metrics, GGUF info, artifacts, and conversion buttons
 */
const TrainingCompletedStatus = ({
  job,
  note,
  detail,
  timeInfo,
  finalLoss,
  validationLoss,
  modelPath,
  onConvertToGGUF
}) => {
  return (
    <Box sx={{ mb: 1 }}>
      <Typography
        variant="caption"
        color="success.main"
        sx={{ display: "block", fontWeight: 500 }}
      >
        ✓ Completed
        {timeInfo.endTime
          ? ` at ${timeInfo.endTime.toLocaleString()}`
          : job.endTime
          ? ` at ${new Date(job.endTime).toLocaleString()}`
          : ""}
      </Typography>
      {timeInfo.startTime && (
        <Typography
          variant="caption"
          color="text.secondary"
          sx={{ display: "block", mt: 0.5 }}
        >
          Started: {timeInfo.startTime.toLocaleString()}
        </Typography>
      )}
      {timeInfo.duration && (
        <Typography
          variant="caption"
          color="text.secondary"
          sx={{ display: "block" }}
        >
          Duration: {timeInfo.duration}
        </Typography>
      )}
      {finalLoss !== undefined || validationLoss !== undefined ? (
        <Box sx={{ mt: 0.5 }}>
          {finalLoss !== undefined && (
            <Typography
              variant="caption"
              color="text.secondary"
              sx={{ display: "block" }}
            >
              Final Loss:{" "}
              {typeof finalLoss === "number" ? finalLoss.toFixed(4) : finalLoss}
            </Typography>
          )}
          {validationLoss !== undefined && (
            <Typography
              variant="caption"
              color="text.secondary"
              sx={{ display: "block" }}
            >
              Val Loss:{" "}
              {typeof validationLoss === "number"
                ? validationLoss.toFixed(4)
                : validationLoss}
            </Typography>
          )}
        </Box>
      ) : (
        // Show that metrics are not available yet
        <Typography
          variant="caption"
          color="text.secondary"
          sx={{ display: "block", mt: 0.5, fontStyle: "italic" }}
        >
          Metrics: Not available
        </Typography>
      )}
      {/* Show Open File Location button if GGUF is available */}
      {note.ggufPath && (
        <Box sx={{ mt: 1 }}>
          <Button
            size="small"
            variant="outlined"
            color="primary"
            onClick={() => {
              // Open file in Finder/Explorer
              if (window.electron?.shell?.showItemInFolder) {
                window.electron.shell.showItemInFolder(note.ggufPath);
              } else {
                // Fallback: copy path to clipboard
                navigator.clipboard.writeText(note.ggufPath);
                toast.success("GGUF path copied to clipboard");
              }
            }}
          >
            Open File Location
          </Button>
        </Box>
      )}
      {/* Show Convert to GGUF button if model exists but GGUF doesn't - check gguf flag */}
      {!note.ggufPath &&
        !detail.ggufPath &&
        modelPath &&
        detail.phase !== "converting_to_gguf" &&
        detail.gguf !== true && (
          <Box sx={{ mt: 1 }}>
            <Button
              size="small"
              variant="outlined"
              color="primary"
              onClick={() => {
                console.log("[TrainingCompletedStatus] Convert to GGUF button clicked", {
                  jobId: job.id,
                  hasOnConvertToGGUF: !!onConvertToGGUF,
                  hasElectronAPI: !!window.electron?.training?.convertToGGUF,
                  electronTraining: window.electron?.training
                });
                
                if (onConvertToGGUF) {
                  console.log("[TrainingCompletedStatus] Using onConvertToGGUF prop");
                  onConvertToGGUF(job.id);
                } else if (window.electron?.training?.convertToGGUF) {
                  console.log("[TrainingCompletedStatus] Calling window.electron.training.convertToGGUF");
                  window.electron.training
                    .convertToGGUF(job.id, "f16")
                    .then((result) => {
                      console.log("[TrainingCompletedStatus] Conversion result:", result);
                      if (result.success) {
                        console.log("GGUF conversion started");
                      } else {
                        console.error("[TrainingCompletedStatus] Conversion failed:", result.error);
                        toast.error(
                          `Failed to start GGUF conversion: ${
                            result.error || "Unknown error"
                          }`
                        );
                      }
                    })
                    .catch((err) => {
                      console.error("[TrainingCompletedStatus] Error starting GGUF conversion:", err);
                      toast.error(`Error: ${err.message || "Unknown error"}`);
                    });
                } else {
                  console.error("[TrainingCompletedStatus] GGUF conversion not available - no handler found");
                  toast.error("GGUF conversion not available");
                }
              }}
            >
              Convert to GGUF
            </Button>
          </Box>
        )}
      {/* Show button even if modelPath is not found - let the conversion script try to find it from database - check gguf flag */}
      {!note.ggufPath &&
        !detail.ggufPath &&
        !modelPath &&
        detail.phase !== "converting_to_gguf" &&
        detail.gguf !== true && (
          <Box sx={{ mt: 1 }}>
            <Button
              size="small"
              variant="outlined"
              color="primary"
              onClick={() => {
                console.log(
                  "[TrainingJobCard] Convert to GGUF clicked, modelPath not found in note/detail. Conversion script will try to find it from database.",
                  {
                    note,
                    detail,
                    jobId: job.id,
                  }
                );
                if (onConvertToGGUF) {
                  onConvertToGGUF(job.id);
                } else if (window.electron?.training?.convertToGGUF) {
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
                      console.error("Error starting GGUF conversion:", err);
                      toast.error(`Error: ${err.message || "Unknown error"}`);
                    });
                } else {
                  toast.error("GGUF conversion not available");
                }
              }}
            >
              Convert to GGUF
            </Button>
          </Box>
        )}
      {/* Show conversion in progress - use gguf flag as single source of truth */}
      {detail.phase === "converting_to_gguf" && detail.gguf !== true && (
        <Box sx={{ mt: 1 }}>
          <Typography
            variant="caption"
            color="primary.main"
            sx={{ display: "block", fontWeight: 500 }}
          >
            Converting to GGUF format...
          </Typography>
          {detail.statusMessage && (
            <Typography
              variant="caption"
              color="text.secondary"
              sx={{ display: "block", mt: 0.5 }}
            >
              {detail.statusMessage}
            </Typography>
          )}
        </Box>
      )}
    </Box>
  );
};

export default TrainingCompletedStatus;

