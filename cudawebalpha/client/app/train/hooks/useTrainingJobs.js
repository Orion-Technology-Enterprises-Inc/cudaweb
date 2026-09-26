import { useCallback, useEffect, useRef, useState } from "react";

import { toast } from "sonner";
import { useTranslation } from "react-i18next";

/**
 * Format duration in milliseconds to human-readable string
 */
function formatDuration(ms) {
  if (!ms || ms < 0) return "0s";
  const seconds = Math.floor(ms / 1000);
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);

  if (hours > 0) {
    return `${hours}h ${minutes % 60}m ${seconds % 60}s`;
  } else if (minutes > 0) {
    return `${minutes}m ${seconds % 60}s`;
  } else {
    return `${seconds}s`;
  }
}

/**
 * Hook for managing training jobs
 */
export function useTrainingJobs(projectId = null) {
  const { t } = useTranslation();
  const [trainingJobs, setTrainingJobs] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [metricsHistory, setMetricsHistory] = useState({}); // Map<taskId, metrics[]>
  const isInitialLoad = useRef(true);
  const isFetching = useRef(false);
  const trainingJobsRef = useRef([]);
  const metricsHistoryRef = useRef({});

  // Fetch training jobs
  const fetchTrainingJobs = useCallback(
    async (showLoading = false) => {
      // Prevent concurrent fetches
      if (isFetching.current) {
        return;
      }

      try {
        isFetching.current = true;
        if (showLoading || isInitialLoad.current) {
          setLoading(true);
        }
        setError(null);

        let url = "/api/training";
        const params = new URLSearchParams();
        if (projectId) {
          params.append("projectId", projectId);
        }
        // Don't filter by status - get all jobs so they persist on reload
        // The frontend will filter if needed
        if (params.toString()) {
          url += `?${params.toString()}`;
        }

        const response = await fetch(url);
        if (!response.ok) {
          // Try to get error message from response
          let errorMessage = "Failed to fetch training jobs";
          try {
            const errorData = await response.json();
            errorMessage = errorData.error || errorMessage;
          } catch (e) {
            // If response is not JSON, use status text
            errorMessage = response.statusText || errorMessage;
          }
          throw new Error(errorMessage);
        }

        const data = await response.json();
        if (data.success) {
          const tasks = data.tasks || [];

          console.log(`[Training Jobs] Fetched ${tasks.length} tasks from API`);

          // If API returns empty but we have cached tasks, don't immediately clear them
          // This could be a transient database error - keep existing state
          if (tasks.length === 0 && trainingJobsRef.current.length > 0) {
            console.warn(
              "[Training Jobs] API returned 0 tasks but we have cached tasks - keeping existing state"
            );
            // Don't update state, keep existing tasks
            return;
          }

          // Load metrics from database only (single source of truth)
          // Database is authoritative - no file-based loading
          tasks.forEach((task) => {
            let dbMetrics = [];

            // Load from database detail field
            if (task.detail) {
              try {
                const detail =
                  typeof task.detail === "string"
                    ? JSON.parse(task.detail)
                    : task.detail;
                if (
                  detail.metricsHistory &&
                  Array.isArray(detail.metricsHistory)
                ) {
                  dbMetrics = detail.metricsHistory;
                }
              } catch (e) {
                console.warn(
                  `Failed to parse metrics from task ${task.id} detail:`,
                  e
                );
              }
            }

            // Database is source of truth - use database metrics
            const trimmedMetrics = dbMetrics.slice(-1000); // Keep only last 1000 points
            metricsHistoryRef.current[task.id] = trimmedMetrics;
            setMetricsHistory((prev) => ({
              ...prev,
              [task.id]: trimmedMetrics,
            }));

            if (dbMetrics.length > 0) {
              console.log(
                `[Training Jobs] Loaded ${dbMetrics.length} metrics from database for task ${task.id}`
              );
            }
          });

          // Database is single source of truth (Python writes to it)
          // IPC events are for real-time UI display only, but database always wins
          setTrainingJobs((prev) => {
            // If this is a poll (not initial load), merge intelligently
            if (!showLoading && !isInitialLoad.current) {
              const now = Date.now();
              const mergedTasks = tasks.map((task) => {
                const existingJob = prev.find((j) => j.id === task.id);
                if (existingJob) {
                  // Database (task) is authoritative - always use it as base
                  // But preserve UI-only state like expanded/collapsed if needed
                  const dbDetail =
                    typeof task.detail === "string"
                      ? JSON.parse(task.detail || "{}")
                      : task.detail || {};

                  // Use database data as source of truth
                  return {
                    ...task, // Database state is authoritative
                    // Only preserve UI state that doesn't come from database
                    // (if we add any UI-only state in the future)
                  };
                }
                return task;
              });
              trainingJobsRef.current = mergedTasks;
              return mergedTasks;
            }
            // Initial load or explicit refresh - use database data as-is
            trainingJobsRef.current = tasks;
            return tasks;
          });
        } else {
          throw new Error(data.error || "Failed to fetch training jobs");
        }
      } catch (err) {
        console.error("Failed to fetch training jobs:", err);
        const errorMessage = err.message || "Failed to fetch training jobs";
        setError(errorMessage);
        // Only show toast on initial load or explicit errors
        if (isInitialLoad.current) {
          toast.error(
            t("train.fetchJobsError", {
              defaultValue: "Failed to fetch training jobs",
              error: errorMessage,
            })
          );
        }
      } finally {
        isFetching.current = false;
        if (isInitialLoad.current) {
          isInitialLoad.current = false;
        }
        setLoading(false);
      }
    },
    [projectId, t]
  );

  // Sync ref with state on every update
  useEffect(() => {
    trainingJobsRef.current = trainingJobs;
  }, [trainingJobs]);

  // Initial fetch - with retry mechanism for newly created trainings
  useEffect(() => {
    fetchTrainingJobs();

    // If initial fetch returns empty but navbar shows active trainings, retry after a short delay
    // This handles the race condition where training starts before the page loads
    const retryTimeout = setTimeout(() => {
      // Check if navbar shows active trainings (via IPC)
      if (typeof window !== "undefined" && window.electron?.training) {
        window.electron.training
          .getActiveTrainings()
          .then((result) => {
            if (result && result.taskIds && result.taskIds.length > 0) {
              // Navbar shows active trainings but we don't have them - fetch again
              const hasMatchingJob = trainingJobsRef.current.some((job) =>
                result.taskIds.includes(job.id)
              );
              if (!hasMatchingJob) {
                console.log(
                  "[Training Jobs] Navbar shows active trainings but jobs not loaded, fetching..."
                );
                fetchTrainingJobs(false);
              }
            }
          })
          .catch(() => {}); // Ignore errors
      }
    }, 2000); // Retry after 2 seconds

    return () => clearTimeout(retryTimeout);
  }, [fetchTrainingJobs]);

  // Track last poll time per job
  const lastPollTime = useRef({}); // Map<taskId, timestamp>

  // NOTE: Database is the single source of truth
  // Python script writes ALL progress to database
  // API gateway (/api/training/{taskId}) serves progress from database
  // Frontend polls API gateway every 2-3 seconds for running jobs

  // Poll API gateway for individual running jobs - database is single source of truth
  useEffect(() => {
    const pollRunningJobs = async () => {
      // Use ref to avoid re-running effect on every state change
      const runningJobs = trainingJobsRef.current.filter(
        (job) => job.status === 0
      );
      // Also poll if we have any jobs at all (to catch newly created ones)
      // This ensures we catch trainings that start after page load
      if (runningJobs.length === 0 && trainingJobsRef.current.length === 0) {
        // No jobs at all - do a full fetch to catch newly created trainings
        fetchTrainingJobs(false);
        return;
      }
      if (runningJobs.length === 0) return;

      const now = Date.now();
      const pollInterval = 4000; // Poll every 4 seconds (avoids flooding API with timer + progress)

      // Poll each running job individually from API gateway
      for (const job of runningJobs) {
        const lastPoll = lastPollTime.current[job.id] || 0;
        if (now - lastPoll < pollInterval) continue; // Skip if recently polled

        lastPollTime.current[job.id] = now;

        // Fetch from API gateway (reads from database - single source of truth)
        try {
          const response = await fetch(`/api/training/${job.id}`);
          if (!response.ok) continue;

          const data = await response.json();
          if (data.success && data.task) {
            // Update state with authoritative data from database
            setTrainingJobs((prev) => {
              const updated = prev.map((j) => {
                if (j.id === job.id) {
                  // Database is authoritative - use API data
                  return data.task;
                }
                return j;
              });
              trainingJobsRef.current = updated;
              return updated;
            });
          }
        } catch (error) {
          console.error(`[Training Jobs] Failed to poll job ${job.id}:`, error);
        }
      }
    };

    const intervalId = setInterval(pollRunningJobs, 4000); // Check every 4 seconds
    pollRunningJobs(); // Initial poll

    return () => clearInterval(intervalId);
  }, []); // Empty dependency - use refs to avoid resetting interval on every state change

  // Throttle: avoid fetching same task from API on every progress event (can be many per second)
  const lastProgressFetchTime = useRef({});

  // Set up Electron IPC listeners for real-time updates
  useEffect(() => {
    if (typeof window === "undefined" || !window.electron?.training) {
      return;
    }

    // Listen to training progress via IPC
    // NOTE: IPC events are optional for real-time UX enhancement
    // Database is authoritative - fetch from API gateway but THROTTLED (progress can fire very often)
    const PROGRESS_FETCH_THROTTLE_MS = 4000; // Max one API fetch per task per 4 seconds from progress

    const progressUnsubscribe = window.electron.training.onTrainingProgress(
      (data) => {
        const { taskId, progress } = data;

        // Log progress events for debugging (optional - can be noisy)
        // console.log(`[Training Progress Event] Task ${taskId}:`, progress);

        // If this is a "started" event, immediately fetch all jobs to catch newly created ones
        if (progress?.type === "started") {
          console.log(
            `[Training Progress] Training started for task ${taskId}, fetching all jobs...`
          );
          // Fetch all jobs to ensure we catch the newly created one
          fetchTrainingJobs(false).catch((error) => {
            console.error(
              `[Training Progress] Failed to fetch all jobs after started event:`,
              error
            );
          });
          return;
        }

        // Throttle: do not fetch on every progress line (Python can emit very frequently)
        const now = Date.now();
        const last = lastProgressFetchTime.current[taskId] || 0;
        if (now - last < PROGRESS_FETCH_THROTTLE_MS) {
          return; // Skip this progress event for API fetch; timer poll will sync
        }
        lastProgressFetchTime.current[taskId] = now;

        // Database is authoritative - fetch from API gateway (throttled)
        fetch(`/api/training/${taskId}`)
          .then((response) => {
            if (!response.ok) {
              // Fallback: fetch all jobs
              return fetch("/api/training").then((r) => r.json());
            }
            return response.json();
          })
          .then((data) => {
            const fetchedJob =
              data.task ||
              (data.success && data.tasks && data.tasks.length > 0
                ? data.tasks.find((t) => t.id === taskId) || null
                : null);

            if (fetchedJob) {
              // Update state with authoritative data from database
              setTrainingJobs((prev) => {
                const existingIndex = prev.findIndex((j) => j.id === taskId);
                if (existingIndex >= 0) {
                  const updated = [...prev];
                  updated[existingIndex] = fetchedJob; // Database is authoritative
                  trainingJobsRef.current = updated;
                  return updated;
                } else {
                  // Add new job (only if not already in state)
                  const alreadyExists = prev.some((j) => j.id === taskId);
                  if (alreadyExists) {
                    return prev; // Don't add duplicate
                  }
                  const newJobs = [...prev, fetchedJob];
                  trainingJobsRef.current = newJobs;
                  return newJobs;
                }
              });
            }
          })
          .catch((error) => {
            console.error(
              `[Training Progress] Failed to fetch job ${taskId} from API gateway:`,
              error
            );
          });

        // Early return - don't process IPC data locally, database is source of truth
        // All the old IPC processing code below is removed - we fetch from API gateway instead
      }
    );

    // Listen to training completion
    // Database is authoritative - fetch from API gateway to get latest state
    const completedUnsubscribe = window.electron.training.onTrainingCompleted(
      (data) => {
        const { taskId, success, exitCode } = data;

        // Fetch authoritative state from API gateway (database is source of truth)
        fetch(`/api/training/${taskId}`)
          .then((response) => {
            if (!response.ok) {
              return fetch("/api/training").then((r) => r.json());
            }
            return response.json();
          })
          .then((data) => {
            const fetchedJob =
              data.task ||
              (data.success && data.tasks && data.tasks.length > 0
                ? data.tasks.find((t) => t.id === taskId) || null
                : null);

            if (fetchedJob) {
              // Update state with authoritative data from database
              setTrainingJobs((prev) => {
                const existingIndex = prev.findIndex((j) => j.id === taskId);
                if (existingIndex >= 0) {
                  // Replace existing
                  const updated = [...prev];
                  updated[existingIndex] = fetchedJob; // Database is authoritative
                  trainingJobsRef.current = updated;
                  return updated;
                } else {
                  // Add new job (only if not already in state)
                  const alreadyExists = prev.some((j) => j.id === taskId);
                  if (alreadyExists) {
                    return prev; // Don't add duplicate
                  }
                  const newJobs = [...prev, fetchedJob];
                  trainingJobsRef.current = newJobs;
                  return newJobs;
                }
              });

              // Show notification
              try {
                const note = fetchedJob.note ? JSON.parse(fetchedJob.note) : {};
                const detail = fetchedJob.detail
                  ? typeof fetchedJob.detail === "string"
                    ? JSON.parse(fetchedJob.detail)
                    : fetchedJob.detail
                  : {};

                if (success) {
                  const finalLoss =
                    detail.loss ||
                    detail.metrics?.final_loss ||
                    detail.metrics?.train_loss ||
                    "N/A";
                  const duration =
                    fetchedJob.endTime && fetchedJob.startTime
                      ? formatDuration(
                          new Date(fetchedJob.endTime) -
                            new Date(fetchedJob.startTime)
                        )
                      : "N/A";

                  toast.success(
                    `Training completed! Final Loss: ${
                      typeof finalLoss === "number"
                        ? finalLoss.toFixed(4)
                        : finalLoss
                    } • Duration: ${duration}`,
                    { duration: 5000 }
                  );
                } else {
                  const errorMsg = detail.error || "Training failed";
                  toast.error(`Training failed: ${errorMsg}`, {
                    duration: 7000,
                  });
                }
              } catch (e) {
                // Fallback notification if parsing fails
                if (success) {
                  toast.success("Training completed successfully!", {
                    duration: 3000,
                  });
                } else {
                  toast.error("Training failed", { duration: 5000 });
                }
              }
            }
          })
          .catch((error) => {
            console.error(
              `[Training Completion] Failed to fetch job ${taskId} from API gateway:`,
              error
            );
          });
      }
    );

    // Listen to training errors
    // NOTE: Database is authoritative - fetch from API gateway to get latest state
    const errorUnsubscribe = window.electron.training.onTrainingError(
      (data) => {
        const { taskId, error } = data;

        // Check if this is a non-fatal error (database update, etc.)
        const isNonFatalError =
          error &&
          (error.includes("Failed to update task in database") ||
            error.includes("no such table") ||
            (error.includes("database") && error.includes("warning")));

        if (isNonFatalError) {
          // Non-fatal error - log but don't mark as failed, don't show toast
          console.log(
            `[Training Error] Non-fatal error (training continues): ${error}`
          );
          return; // Don't update status or show toast
        }

        // Fetch authoritative state from API gateway (database is source of truth)
        fetch(`/api/training/${taskId}`)
          .then((response) => {
            if (!response.ok) {
              return fetch("/api/training").then((r) => r.json());
            }
            return response.json();
          })
          .then((data) => {
            const fetchedJob =
              data.task ||
              (data.success && data.tasks && data.tasks.length > 0
                ? data.tasks.find((t) => t.id === taskId) || null
                : null);

            if (fetchedJob) {
              // Update state with authoritative data from database
              setTrainingJobs((prev) => {
                const existingIndex = prev.findIndex((j) => j.id === taskId);
                if (existingIndex >= 0) {
                  // Replace existing
                  const updated = [...prev];
                  updated[existingIndex] = fetchedJob; // Database is authoritative
                  trainingJobsRef.current = updated;
                  return updated;
                } else {
                  // Add new job (only if not already in state)
                  const alreadyExists = prev.some((j) => j.id === taskId);
                  if (alreadyExists) {
                    return prev; // Don't add duplicate
                  }
                  const newJobs = [...prev, fetchedJob];
                  trainingJobsRef.current = newJobs;
                  return newJobs;
                }
              });
            }
          })
          .catch((fetchError) => {
            console.error(
              `[Training Error] Failed to fetch job ${taskId} from API gateway:`,
              fetchError
            );
          });

        // Show warning toast (not error) since training may still be running
        //
        // The message can be several paragraphs - a failed GGUF export explains
        // what did and did not survive, and what to do about it. Squeezing that
        // into a toast title makes it unreadable, so the headline goes in the
        // title and the rest becomes the description.
        const fullMessage = String(error || "Training warning occurred").trim();
        const [headline, ...restLines] = fullMessage.split("\n");
        const detail = restLines.join("\n").trim();
        console.warn(`[Training Warning] ${taskId}:\n${fullMessage}`);

        toast.warning(
          t("train.trainingWarning", {
            // i18next interpolates {{name}}, not {name}. With single braces the
            // placeholder is left verbatim, so every one of these read
            // "Training warning: {error}" and the actual reason - the thing
            // that stops a model reaching the Trained Models tab - was never
            // shown to anyone.
            defaultValue: "Training warning: {{error}}",
            error: headline,
          }),
          detail
            ? { description: detail, duration: 30000, closeButton: true }
            : { duration: 5000 }
        );
      }
    );

    // Poll for updates every 5 seconds (fallback if IPC doesn't work)
    // Poll even if no jobs exist initially to catch newly created trainings
    const pollInterval = setInterval(() => {
      if (!isFetching.current) {
        // Fetch in background without showing loading
        // This ensures we catch newly created trainings even if IPC events are missed
        fetchTrainingJobs(false);
      }
    }, 5000); // Poll every 5 seconds to catch new trainings quickly

    return () => {
      progressUnsubscribe();
      completedUnsubscribe();
      errorUnsubscribe();
      clearInterval(pollInterval);
    };
  }, [fetchTrainingJobs, t]);

  // Pause training job
  const pauseTraining = useCallback(
    async (taskId) => {
      try {
        // Pause via Electron if available
        if (typeof window !== "undefined" && window.electron?.training) {
          try {
            const result = await window.electron.training.pauseTraining(taskId);
            if (!result || !result.success) {
              console.warn(
                "Electron pause returned failure, continuing with API pause:",
                result?.error
              );
            }
          } catch (electronError) {
            console.error(
              "Failed to pause training via Electron:",
              electronError
            );
            // Continue with API pause
          }
        }

        // Also update via API
        const response = await fetch(`/api/training/${taskId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "pause" }),
        });

        if (!response.ok) {
          const errorData = await response.json().catch(() => ({}));
          throw new Error(errorData.error || "Failed to pause training job");
        }

        // Update local state
        setTrainingJobs((prev) => {
          const updated = prev.map((job) => {
            if (job.id === taskId) {
              return { ...job, status: 4 }; // 4 = paused
            }
            return job;
          });
          trainingJobsRef.current = updated;
          return updated;
        });

        toast.success(
          t("train.trainingPaused", "Training paused successfully")
        );

        // Refresh (without showing loading)
        setTimeout(() => {
          fetchTrainingJobs(false);
        }, 1000);
      } catch (err) {
        console.error("Failed to pause training:", err);
        toast.error(
          t("train.pauseError", {
            error: err.message || "Failed to pause training",
          })
        );
      }
    },
    [fetchTrainingJobs, t]
  );

  // Cancel training job
  const cancelTraining = useCallback(
    async (taskId) => {
      try {
        // Cancel via Electron if available
        if (typeof window !== "undefined" && window.electron?.training) {
          try {
            const result = await window.electron.training.cancelTraining(
              taskId
            );
            if (!result || !result.success) {
              console.warn(
                "Electron cancel returned failure, continuing with API cancel:",
                result?.error
              );
              // Continue to API cancel even if Electron cancel failed
            }
          } catch (electronError) {
            console.warn(
              "Electron cancel failed, continuing with API cancel:",
              electronError
            );
            // Continue to API cancel even if Electron cancel failed
          }
        }

        // Update via API (this also updates the database)
        const response = await fetch(`/api/training/${taskId}`, {
          method: "DELETE",
        });

        if (!response.ok) {
          const errorData = await response.json().catch(() => ({}));
          throw new Error(errorData.error || "Failed to cancel training");
        }

        // Update local state
        setTrainingJobs((prev) => {
          const updated = prev.map((job) => {
            if (job.id === taskId) {
              return { ...job, status: 3 }; // Cancelled
            }
            return job;
          });
          trainingJobsRef.current = updated;
          return updated;
        });

        toast.success(
          t("train.trainingCancelled", "Training cancelled successfully")
        );

        // Refresh (without showing loading)
        setTimeout(() => {
          fetchTrainingJobs(false);
        }, 1000);
      } catch (err) {
        console.error("Failed to cancel training:", err);
        toast.error(
          t("train.cancelError", {
            error: err.message || "Failed to cancel training",
          })
        );
      }
    },
    [fetchTrainingJobs, t]
  );

  // Delete training job (for failed or cancelled jobs)
  const deleteTraining = useCallback(
    async (taskId) => {
      try {
        // First, delete model files from disk if Electron is available
        if (
          typeof window !== "undefined" &&
          window.electron?.training?.deleteTrainingModel
        ) {
          try {
            const deleteResult =
              await window.electron.training.deleteTrainingModel(taskId);
            if (deleteResult.success && deleteResult.deleted) {
              console.log(
                `[Delete] Deleted model files: ${deleteResult.deletedSizeGB} GB`
              );
            } else if (deleteResult.success && !deleteResult.deleted) {
              console.log(
                `[Delete] No model files found to delete for task ${taskId}`
              );
            } else {
              console.warn(
                `[Delete] Failed to delete model files: ${
                  deleteResult.error || "Unknown error"
                }`
              );
              // Continue with database deletion even if file deletion fails
            }
          } catch (fileError) {
            console.warn(
              `[Delete] Error deleting model files: ${fileError.message}`
            );
            // Continue with database deletion even if file deletion fails
          }
        }

        // Delete via API (database record)
        const response = await fetch(`/api/training/${taskId}?action=delete`, {
          method: "DELETE",
        });

        if (!response.ok) {
          const errorData = await response.json().catch(() => ({}));
          throw new Error(errorData.error || "Failed to delete training job");
        }

        // Remove from local state
        setTrainingJobs((prev) => {
          const updated = prev.filter((job) => job.id !== taskId);
          trainingJobsRef.current = updated;
          return updated;
        });

        // Clear metrics history for deleted task
        delete metricsHistoryRef.current[taskId];
        setMetricsHistory((prev) => {
          const updated = { ...prev };
          delete updated[taskId];
          return updated;
        });

        toast.success(
          t(
            "train.trainingDeleted",
            "Training job and model files deleted successfully"
          )
        );

        // Refresh (without showing loading)
        setTimeout(() => {
          fetchTrainingJobs(false);
        }, 500);
      } catch (err) {
        console.error("Failed to delete training job:", err);
        toast.error(
          t("train.deleteError", {
            error: err.message || "Failed to delete training job",
          })
        );
      }
    },
    [fetchTrainingJobs, t]
  );

  // Resume training job (restart training, which will auto-detect and resume from checkpoint if available)
  const resumeTraining = useCallback(
    async (taskId) => {
      try {
        // Get the job details to restart training
        const job = trainingJobsRef.current.find((j) => j.id === taskId);
        if (!job) {
          throw new Error("Training job not found");
        }

        // Update task status to 0 (processing) if it's currently failed, cancelled, or paused
        if (job.status === 2 || job.status === 3 || job.status === 4) {
          try {
            const response = await fetch(`/api/training/${taskId}`, {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ action: "resume" }),
            });
            if (!response.ok) {
              console.warn("Failed to update task status, continuing anyway");
            }
          } catch (statusError) {
            console.warn("Failed to update task status:", statusError);
            // Continue anyway - the Python script will handle it
          }
        }

        // Parse job configuration
        const note = job.note ? JSON.parse(job.note) : {};
        const modelInfo = job.modelInfo ? JSON.parse(job.modelInfo) : {};
        const trainingConfig = note.trainingConfig || {};
        const datasetIds = note.datasetIds || [];
        const localDatasetFiles = note.localDatasetFiles || [];

        // Restart training via Electron if available
        if (typeof window !== "undefined" && window.electron?.training) {
          try {
            const config = {
              modelInfo,
              trainingConfig,
              datasetIds: datasetIds.length > 0 ? datasetIds : undefined,
              localDatasetFiles:
                localDatasetFiles.length > 0 ? localDatasetFiles : undefined,
            };

            // Start training (will auto-detect and resume from checkpoint)
            // The IPC handler will get the dbPath automatically
            const result = await window.electron.training.startTraining(
              taskId,
              config
            );
            if (!result || !result.success) {
              throw new Error(result?.error || "Failed to start training");
            }

            // Update local state to show as processing
            setTrainingJobs((prev) => {
              const updated = prev.map((j) => {
                if (j.id === taskId) {
                  return { ...j, status: 0 }; // Set to processing
                }
                return j;
              });
              trainingJobsRef.current = updated;
              return updated;
            });

            toast.success(
              t("train.trainingResumed", "Training resumed successfully")
            );

            // Refresh to get updated status
            setTimeout(() => {
              fetchTrainingJobs(false);
            }, 1000);
            return;
          } catch (electronError) {
            console.error(
              "Failed to resume training via Electron:",
              electronError
            );
            throw electronError;
          }
        } else {
          throw new Error("Electron is required to resume training");
        }
      } catch (err) {
        console.error("Failed to resume training:", err);
        toast.error(
          t("train.resumeError", {
            error: err.message || "Failed to resume training",
          })
        );
      }
    },
    [fetchTrainingJobs, t]
  );

  // Get metrics for a specific task
  const getMetricsForTask = useCallback((taskId) => {
    return metricsHistoryRef.current[taskId] || [];
  }, []);

  // Clear metrics for a task (when deleted)
  const clearMetricsForTask = useCallback((taskId) => {
    delete metricsHistoryRef.current[taskId];
    setMetricsHistory((prev) => {
      const updated = { ...prev };
      delete updated[taskId];
      return updated;
    });
  }, []);

  return {
    trainingJobs,
    loading,
    error,
    metricsHistory,
    refetch: fetchTrainingJobs,
    pauseTraining,
    cancelTraining,
    deleteTraining,
    resumeTraining,
    getMetricsForTask,
    clearMetricsForTask,
  };
}
