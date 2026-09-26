'use client';

import {
  Box,
  Chip,
  CircularProgress,
  Dialog,
  DialogContent,
  DialogTitle,
  LinearProgress,
  Step,
  StepLabel,
  Stepper,
  Typography,
} from "@mui/material";
import { useEffect, useRef, useState } from "react";

import { CheckCircle } from "@mui/icons-material";

// Define installation phases
const INSTALLATION_PHASES = [
  { id: 'checking', label: 'Checking Python', description: 'Verifying Python installation...' },
  { id: 'creating', label: 'Creating Environment', description: 'Setting up virtual environment...' },
  { id: 'installing', label: 'Installing Packages', description: 'Downloading and installing dependencies...' },
  { id: 'verifying', label: 'Verifying', description: 'Validating installation...' },
  { id: 'complete', label: 'Complete', description: 'Setup complete!' },
];

// Expected packages from requirements.txt
const EXPECTED_PACKAGES = [
  'torch', 'transformers', 'peft', 'datasets', 'pyarrow', 
  'accelerate', 'bitsandbytes', 'sentencepiece', 'protobuf', 'huggingface_hub'
];

export default function BootstrapProgressDialog({ open, onClose, progress }) {
  const [logs, setLogs] = useState([]);
  const [currentPhase, setCurrentPhase] = useState('Initializing...');
  const [currentPhaseId, setCurrentPhaseId] = useState("checking");
  const [currentPackage, setCurrentPackage] = useState(null);
  const [progressPercentage, setProgressPercentage] = useState(0);
  const [installedPackages, setInstalledPackages] = useState([]);
  const [overallProgress, setOverallProgress] = useState({
    current: 0,
    total: EXPECTED_PACKAGES.length,
  });
  const [startTime, setStartTime] = useState(null);
  const [estimatedTimeRemaining, setEstimatedTimeRemaining] = useState(null);
  const [downloadSpeed, setDownloadSpeed] = useState(null);
  const [networkStatus, setNetworkStatus] = useState("unknown"); // 'online' | 'offline' | 'unknown'
  // Where this install is writing, so it can be shown for the whole run
  // rather than named once in an error nobody sees until the end.
  const [logPaths, setLogPaths] = useState({ logFile: null, runtimeDir: null });
  const logContainerRef = useRef(null);

  // Auto-scroll log container to bottom when new logs are added
  useEffect(() => {
    if (logContainerRef.current && logs.length > 0) {
      logContainerRef.current.scrollTop = logContainerRef.current.scrollHeight;
    }
  }, [logs]);

  // Parse pip output to extract package name and progress
  const parsePipProgress = (logLine) => {
    if (!logLine) return null;

    const trimmed = logLine.trim();

    // Check for [PROGRESS] prefix from logger.progress()
    const progressMatch = trimmed.match(
      /\[PROGRESS\]\s+Installing\s+([^\s.]+)(?:\s+(\d+)%)?/i
    );
    if (progressMatch) {
      return {
        package: progressMatch[1],
        progress: progressMatch[2] ? parseInt(progressMatch[2], 10) : null,
      };
    }

    // Parse direct pip output patterns
    const collectingMatch = trimmed.match(/Collecting\s+([^\s]+)/i);
    if (collectingMatch) {
      return {
        package: collectingMatch[1],
        progress: null,
      };
    }

    const installingMatch = trimmed.match(
      /Installing\s+collected\s+packages[:\s]+([^\s,]+)/i
    );
    if (installingMatch) {
      return {
        package: installingMatch[1],
        progress: null,
      };
    }

    const downloadingMatch = trimmed.match(/Downloading\s+([^\s-]+)-/i);
    if (downloadingMatch) {
      const progressInLine = trimmed.match(/(\d+)%/);
      return {
        package: downloadingMatch[1],
        progress: progressInLine ? parseInt(progressInLine[1], 10) : null,
      };
    }

    const progressBarMatch = trimmed.match(/(\d+)%\s*\|/);
    if (progressBarMatch) {
      return {
        package: currentPackage, // Keep current package
        progress: parseInt(progressBarMatch[1], 10),
      };
    }

    const satisfiedMatch = trimmed.match(
      /Requirement\s+already\s+satisfied[:\s]+([^\s]+)/i
    );
    if (satisfiedMatch) {
      return {
        package: satisfiedMatch[1],
        progress: 100,
      };
    }

    return null;
  };

  // Initialize start time and reset state when dialog opens
  useEffect(() => {
    if (open && !startTime) {
      setStartTime(Date.now());
      // Reset state when dialog opens for a new installation
      setInstalledPackages([]);
      setOverallProgress({ current: 0, total: EXPECTED_PACKAGES.length });
      setProgressPercentage(0);
      setCurrentPhaseId("checking");
      setCurrentPhase("Initializing...");
      setEstimatedTimeRemaining(null);
      setDownloadSpeed(null);
      setCurrentPackage(null);

      // IMPROVEMENT 9: Check network status
      if (typeof navigator !== "undefined" && "onLine" in navigator) {
        setNetworkStatus(navigator.onLine ? "online" : "offline");
        // Listen for network status changes
        const handleOnline = () => setNetworkStatus("online");
        const handleOffline = () => setNetworkStatus("offline");
        window.addEventListener("online", handleOnline);
        window.addEventListener("offline", handleOffline);

        return () => {
          window.removeEventListener("online", handleOnline);
          window.removeEventListener("offline", handleOffline);
        };
      }
    } else if (!open) {
      // Reset when dialog closes
      setStartTime(null);
    }
  }, [open, startTime]);

  useEffect(() => {
    if (progress) {
      if (progress.logFile || progress.runtimeDir) {
        setLogPaths((prev) => ({
          logFile: progress.logFile || prev.logFile,
          runtimeDir: progress.runtimeDir || prev.runtimeDir
        }));
      }
      const logLine = progress.data?.trim();
      if (logLine) {
        setLogs((prev) => {
          const newLogs = [...prev, logLine];
          // Keep only last 100 lines to prevent memory issues
          return newLogs.slice(-100);
        });

        // Parse for package progress
        const pipProgress = parsePipProgress(logLine);
        if (pipProgress) {
          if (pipProgress.package) {
            setCurrentPackage(pipProgress.package);
            // Track packages when they start (collecting/downloading) or complete
            const pkgName = pipProgress.package.toLowerCase();
            // Check if this is an expected package
            const isExpectedPackage = EXPECTED_PACKAGES.some(
              (expected) =>
                expected.toLowerCase() === pkgName ||
                pkgName.includes(expected.toLowerCase())
            );

            // Add to installed packages list if it's marked as complete or already satisfied
            if (
              pipProgress.progress === 100 ||
              logLine.toLowerCase().includes("already satisfied")
            ) {
              setInstalledPackages((prev) => {
                if (!prev.includes(pipProgress.package) && isExpectedPackage) {
                  const updated = [...prev, pipProgress.package];
                  // Update overall progress based on expected packages
                  setOverallProgress((prev) => ({
                    current: Math.min(updated.length, EXPECTED_PACKAGES.length),
                    total: EXPECTED_PACKAGES.length,
                  }));
                  return updated;
                }
                return prev;
              });
            }
          }
          if (
            pipProgress.progress !== null &&
            pipProgress.progress !== undefined
          ) {
            setProgressPercentage(pipProgress.progress);

            // IMPROVEMENT 3: Calculate estimated time remaining based on overall progress
            if (
              startTime &&
              overallProgress.current > 0 &&
              overallProgress.total > 0
            ) {
              const elapsed = (Date.now() - startTime) / 1000; // seconds
              const overallRate = overallProgress.current / elapsed; // packages per second
              const remainingPackages =
                overallProgress.total - overallProgress.current;
              const remaining = remainingPackages / overallRate; // seconds

              if (remaining > 0 && remaining < 3600) {
                // Less than 1 hour
                const minutes = Math.floor(remaining / 60);
                const seconds = Math.floor(remaining % 60);
                setEstimatedTimeRemaining(
                  minutes > 0 ? `${minutes}m ${seconds}s` : `${seconds}s`
                );
              } else if (remaining >= 3600) {
                const hours = Math.floor(remaining / 3600);
                const mins = Math.floor((remaining % 3600) / 60);
                setEstimatedTimeRemaining(`${hours}h ${mins}m`);
              }
            }

            // Extract download speed from log line if available
            const speedMatch = logLine.match(/(\d+\.?\d*)\s*(MB|KB|GB)\/s/i);
            if (speedMatch) {
              setDownloadSpeed(`${speedMatch[1]} ${speedMatch[2]}/s`);
            }
          }
        }

        // IMPROVEMENT 5: Update phase indicators based on log content
        const lowerLog = logLine.toLowerCase();
        if (
          lowerLog.includes("creating virtual environment") ||
          lowerLog.includes("creating venv")
        ) {
          setCurrentPhase("Creating Python virtual environment...");
          setCurrentPhaseId("creating");
        } else if (
          lowerLog.includes("[progress]") ||
          lowerLog.includes("installing") ||
          lowerLog.includes("collecting") ||
          lowerLog.includes("downloading")
        ) {
          setCurrentPhaseId("installing");
          // Show package name if available (use pipProgress.package if just parsed, otherwise currentPackage)
          const packageToShow = pipProgress?.package || currentPackage;
          if (packageToShow) {
            const progressText =
              (pipProgress?.progress || progressPercentage) > 0
                ? ` ${pipProgress?.progress || progressPercentage}%`
                : "";
            setCurrentPhase(`Installing ${packageToShow}...${progressText}`);
          } else {
            setCurrentPhase("Installing Python packages...");
          }
        } else if (lowerLog.includes("torch")) {
          setCurrentPhase(
            "Installing PyTorch (this may take a few minutes)..."
          );
          setCurrentPhaseId("installing");
        } else if (lowerLog.includes("transformers")) {
          setCurrentPhase("Installing Transformers library...");
          setCurrentPhaseId("installing");
        } else if (
          lowerLog.includes("starting fresh") ||
          lowerLog.includes("starting python environment setup from scratch") ||
          lowerLog.includes("recreating") ||
          lowerLog.includes("corrupted")
        ) {
          // Starting fresh - reset to creating phase
          setCurrentPhase("Starting fresh installation...");
          setCurrentPhaseId("creating");
        } else if (
          lowerLog.includes("verifying") ||
          lowerLog.includes("validating")
        ) {
          // Only show verifying if we're actually verifying (not recreating)
          setCurrentPhase("Verifying installation...");
          setCurrentPhaseId("verifying");
        } else if (
          lowerLog.includes("checking if fixable") ||
          lowerLog.includes("checking python environment")
        ) {
          // Initial check - keep in checking phase
          setCurrentPhase("Checking Python environment...");
          setCurrentPhaseId("checking");
        } else if (
          lowerLog.includes("success") ||
          lowerLog.includes("complete") ||
          lowerLog.includes("bootstrap completed")
        ) {
          setCurrentPhase("Setup complete!");
          setCurrentPhaseId("complete");
          setProgressPercentage(100);
        } else if (
          lowerLog.includes("checking") ||
          lowerLog.includes("finding python")
        ) {
          setCurrentPhase("Checking Python environment...");
          setCurrentPhaseId("checking");
        }
      }
    }
  }, [progress]);

  return (
    <Dialog
      open={open}
      // Always closable, and never a focus trap.
      //
      // This dialog used to refuse onClose unless the phase was "complete",
      // while MUI's default focus enforcement kept the keyboard inside it. A
      // dialog that reopened on a stray progress event therefore swallowed
      // every keystroke in the app - typing into the Hugging Face search
      // produced nothing at all - with no way to dismiss it. The setup it
      // reports runs in the main process and continues regardless of whether
      // this window is showing, so closing it costs nothing.
      onClose={onClose}
      disableEnforceFocus
      disableRestoreFocus
      maxWidth="md"
      fullWidth
      PaperProps={{
        sx: {
          borderRadius: 2,
        },
      }}
    >
      <DialogTitle>
        <Box sx={{ display: "flex", alignItems: "center", gap: 2 }}>
          {currentPhaseId === "complete" ? (
            <CheckCircle sx={{ color: "success.main", fontSize: 28 }} />
          ) : (
            <CircularProgress size={24} />
          )}
          <Typography variant="h6">
            {currentPhaseId === "complete"
              ? "Python Runtime Setup Complete"
              : "Setting up Python Runtime"}
          </Typography>
        </Box>
      </DialogTitle>
      <DialogContent>
        <Box
          sx={{
            mb: 3,
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
          }}
        >
          <Typography variant="body2" color="text.secondary">
            This is a one-time setup that will download and install Python
            dependencies. This may take 5-10 minutes depending on your internet
            connection.
          </Typography>
          {/* IMPROVEMENT 9: Network Status Indicator */}
          {networkStatus !== "unknown" && (
            <Chip
              label={networkStatus === "online" ? "Online" : "Offline"}
              size="small"
              color={networkStatus === "online" ? "success" : "error"}
              variant="outlined"
              sx={{ ml: 2 }}
            />
          )}
        </Box>

        {/* IMPROVEMENT 5: Phase Indicators */}
        <Box sx={{ mb: 3 }}>
          <Stepper
            activeStep={INSTALLATION_PHASES.findIndex(
              (p) => p.id === currentPhaseId,
            )}
            alternativeLabel
          >
            {INSTALLATION_PHASES.map((phase) => (
              <Step key={phase.id}>
                <StepLabel>{phase.label}</StepLabel>
              </Step>
            ))}
          </Stepper>
        </Box>

       

        <Box sx={{ mb: 2 }}>
          <Typography
            variant="body2"
            color="primary"
            sx={{ mb: 1, fontWeight: 500 }}
          >
            {currentPhase}
          </Typography>
          <LinearProgress
            variant={progressPercentage > 0 ? "determinate" : "indeterminate"}
            value={progressPercentage}
            sx={{ height: 6, borderRadius: 3 }}
          />
          <Box
            sx={{
              mt: 1,
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              flexWrap: "wrap",
              gap: 1,
            }}
          >
            {currentPackage && progressPercentage > 0 && (
              <Typography variant="caption" color="text.secondary">
                {progressPercentage}% complete
              </Typography>
            )}
            {/* IMPROVEMENT 3: Time Estimates */}
            {estimatedTimeRemaining && (
              <Typography variant="caption" color="text.secondary">
                Estimated time remaining: {estimatedTimeRemaining}
              </Typography>
            )}
            {downloadSpeed && (
              <Chip
                label={downloadSpeed}
                size="small"
                variant="outlined"
                sx={{ height: 20, fontSize: "0.7rem" }}
              />
            )}
          </Box>
        </Box>

        {/* Named while it is RUNNING, not only in the failure message. An
            install that looks stuck is exactly when someone wants the file,
            and hunting for it under AppData is not obvious. */}
        {(logPaths.logFile || logPaths.runtimeDir) && (
          <Box sx={{ mb: 1 }}>
            {logPaths.runtimeDir && (
              <Typography variant="caption" color="text.secondary" display="block">
                Building the Python runtime in: <Box component="code" sx={{ userSelect: 'all' }}>{logPaths.runtimeDir}</Box>
              </Typography>
            )}
            {logPaths.logFile && (
              <Typography variant="caption" color="text.secondary" display="block">
                Live log: <Box component="code" sx={{ userSelect: 'all' }}>{logPaths.logFile}</Box>
              </Typography>
            )}
          </Box>
        )}

        <Box
          ref={logContainerRef}
          sx={{
            maxHeight: 300,
            overflow: "auto",
            bgcolor: "background.paper",
            p: 2,
            borderRadius: 1,
            border: "1px solid",
            borderColor: "divider",
            fontFamily: "monospace",
            fontSize: "0.75rem",
            "&::-webkit-scrollbar": {
              width: "8px",
            },
            "&::-webkit-scrollbar-track": {
              bgcolor: "background.default",
            },
            "&::-webkit-scrollbar-thumb": {
              bgcolor: "divider",
              borderRadius: "4px",
            },
          }}
        >
          {logs.length === 0 ? (
            <Typography variant="body2" color="text.secondary">
              Starting bootstrap process...
            </Typography>
          ) : (
            logs.map((log, idx) => (
              <Box
                key={idx}
                sx={{
                  mb: 0.5,
                  color: log.toLowerCase().includes("error")
                    ? "error.main"
                    : log.toLowerCase().includes("warn")
                      ? "warning.main"
                      : "text.primary",
                }}
              >
                {log}
              </Box>
            ))
          )}
        </Box>

        {/* IMPROVEMENT 2: Package Checklist */}
        {installedPackages.length > 0 && (
          <Box sx={{ mt: 2, mb: 2 }}>
            <Typography
              variant="caption"
              color="text.secondary"
              sx={{ mb: 1, display: "block" }}
            >
              Installed packages:
            </Typography>
            <Box sx={{ display: "flex", flexWrap: "wrap", gap: 0.5 }}>
              {installedPackages.map((pkg) => (
                <Chip
                  key={pkg}
                  label={pkg}
                  size="small"
                  color="success"
                  variant="outlined"
                  sx={{ fontSize: "0.7rem" }}
                />
              ))}
            </Box>
          </Box>
        )}

        {/* IMPROVEMENT 8: Success State - Summary Screen */}
        {currentPhaseId === "complete" && installedPackages.length > 0 && (
          <Box
            sx={{
              mt: 3,
              p: 2,
              bgcolor: "success.light",
              borderRadius: 1,
              border: "1px solid",
              borderColor: "success.main",
            }}
          >
            <Typography
              variant="body2"
              color="success.dark"
              sx={{ fontWeight: 500, mb: 1 }}
            >
              ✓ Setup Complete!
            </Typography>
            <Typography variant="caption" color="text.secondary">
              Successfully installed {installedPackages.length} package
              {installedPackages.length !== 1 ? "s" : ""}. The application is
              now ready to use.
            </Typography>
          </Box>
        )}

        <Typography
          variant="caption"
          color="text.secondary"
          sx={{ mt: 2, display: "block" }}
        >
          {currentPhaseId === "complete"
            ? "Setup complete! This dialog will close automatically."
            : "Please wait... This dialog will close automatically when setup is complete."}
        </Typography>
      </DialogContent>
    </Dialog>
  );
}
