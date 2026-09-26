const path = require('path');
const fs = require('fs');
const os = require('os');
const { app } = require('electron');
const {
  validatePythonVersion,
  checkPythonDependencies,
  findPythonExecutable,
  formatTrainingError,
  sendTrainingError,
  validateTrainingConfig,
  createTempConfigFile
} = require('./training-utils');
const { spawnProcess, killProcess, killProcessByPid, isProcessRunning } = require('../../lib/utils/process-utils');

/**
 * Training handler module for spawning and managing Python training processes
 */

const activeTrainings = new Map(); // Map<taskId, ChildProcess>
const trainingPidsByTaskId = new Map(); // Map<taskId, number> - fallback when process not in map (e.g. wrong key from old queue bug)
const activeConversions = new Map(); // Map<taskId, ChildProcess>

/**
 * Spawn Python training process
 * @param {string} taskId - Task ID
 * @param {Object} config - Training configuration
 * @param {string} dbPath - Path to database
 * @param {Object} mainWindow - Main Electron window
 * @returns {Promise<boolean>} Success status
 */
async function spawnTrainingProcess(taskId, config, dbPath, mainWindow) {
  try {
    console.log(
      `[Training ${taskId}] ========================================`
    );
    console.log(`[Training ${taskId}] Starting spawn process...`);
    console.log(`[Training ${taskId}] Task ID: ${taskId}`);
    console.log(`[Training ${taskId}] Database path: ${dbPath}`);
    console.log(
      `[Training ${taskId}] Config: ${JSON.stringify({
        modelInfo: config.modelInfo
          ? { id: config.modelInfo.id, name: config.modelInfo.modelName }
          : "missing",
        datasetCount: config.datasetIds ? config.datasetIds.length : 0,
        trainingConfig: config.trainingConfig || {},
      })}`
    );

    // Get Python script path - use absolute path to avoid issues
    // In production, use process.resourcesPath; in dev, use __dirname
    const { app } = require("electron");
    let scriptPath;
    if (app.isPackaged && process.resourcesPath) {
      // Production: Python scripts are in extraResources
      scriptPath = path.join(
        process.resourcesPath,
        "python/services/train_model.py"
      );
    } else {
      // Development: Use relative path from __dirname
      scriptPath = path.resolve(
        __dirname,
        "../../python/services/train_model.py"
      );
    }
    console.log(`[Training ${taskId}] Script path: ${scriptPath}`);

    // Check if script exists
    if (!fs.existsSync(scriptPath)) {
      sendTrainingError(
        mainWindow,
        taskId,
        `Training script not found: ${scriptPath}`,
        "Script not found"
      );
      return false;
    }
    console.log(`[Training ${taskId}] Script exists ✅`);

    // Validate config using utility function
    const configValidation = validateTrainingConfig(config);
    if (!configValidation.valid) {
      sendTrainingError(
        mainWindow,
        taskId,
        configValidation.error,
        "Config validation failed"
      );
      return false;
    }

    // Prepare config JSON
    const configJson = JSON.stringify(config);
    const configSize = configJson.length;
    console.log(`[Training ${taskId}] Config prepared (${configSize} chars)`);

    // PRODUCTION RULE: Use runtime venv Python for execution (has packages)
    // See: electron/modules/python-path-resolution.md
    const {
      getRuntimePythonPathForExecution,
      validatePythonPath,
    } = require("./runtime-manager");

    const isProduction = app.isPackaged && process.resourcesPath;
    const verboseLogging = process.env.DEBUG_PYTHON_DETECTION === "true";

    if (verboseLogging) {
      console.log(`[Training ${taskId}] Checking for Python executable...`);
      console.log(
        `[Training ${taskId}] Mode: ${
          isProduction ? "PRODUCTION" : "DEVELOPMENT"
        }`
      );
    }

    // Get runtime venv Python (where packages are installed)
    let pythonInfo;
    try {
      const runtimePythonPath = getRuntimePythonPathForExecution();
      console.log(
        `[Training ${taskId}] Runtime venv Python found: ${runtimePythonPath}`
      );

      // Validate version
      const versionCheck = validatePythonVersion(runtimePythonPath);
      if (!versionCheck.valid) {
        throw new Error(
          `Python version check failed: ${versionCheck.error || "unknown error"}`
        );
      }

      // Validate packages are installed (critical check)
      console.log(
        `[Training ${taskId}] Validating Python packages at: ${runtimePythonPath}`
      );
      const packagesValid = await validatePythonPath(runtimePythonPath, {
        quickCheck: false,
      });
      if (!packagesValid) {
        throw new Error(
          `Runtime venv Python is missing required packages (torch, transformers, etc.). ` +
          `Please wait for bootstrap to complete or restart the app.`
        );
      }

      pythonInfo = {
        cmd: runtimePythonPath,
        source: "runtime venv",
        version: versionCheck.version,
        error: null,
        bundledVenvAttempted: false,
      };
      console.log(
        `[Training ${taskId}] ✅ Using runtime venv Python: ${pythonInfo.cmd} (${pythonInfo.source}, version ${pythonInfo.version})`
      );
    } catch (error) {
      // Runtime venv not ready - show clear error
      console.error(
        `[Training ${taskId}] ❌ Runtime venv Python not available: ${error.message}`
      );
      
      // Check if bootstrap is in progress
      const { getRuntimePythonPath, ensureRuntimeReady } = require("./runtime-manager");
      const venvPath = getRuntimePythonPath();
      
      if (!fs.existsSync(venvPath)) {
        // Venv doesn't exist - bootstrap needed
        console.log(
          `[Training ${taskId}] Venv not found, attempting to ensure runtime is ready...`
        );
        
        try {
          // Wait up to 60 seconds for bootstrap to complete
          const runtimeStatus = await Promise.race([
            ensureRuntimeReady(mainWindow),
            new Promise((_, reject) =>
              setTimeout(
                () => reject(new Error("Bootstrap timeout after 60 seconds")),
                60000
              )
            ),
          ]);

          if (runtimeStatus.ready && runtimeStatus.pythonPath) {
            // Bootstrap completed - retry with the new Python path
            const versionCheck = validatePythonVersion(runtimeStatus.pythonPath);
            const packagesValid = await validatePythonPath(
              runtimeStatus.pythonPath,
              { quickCheck: false },
            );
            
            if (versionCheck.valid && packagesValid) {
              pythonInfo = {
                cmd: runtimeStatus.pythonPath,
                source: "runtime venv",
                version: versionCheck.version,
                error: null,
                bundledVenvAttempted: false,
              };
              console.log(
                `[Training ${taskId}] ✅ Runtime ready after bootstrap: ${pythonInfo.cmd}`
              );
            } else {
              throw new Error(
                `Bootstrap completed but Python validation failed. ` +
                `Version valid: ${versionCheck.valid}, Packages valid: ${packagesValid}`
              );
            }
          } else {
            throw new Error(
              runtimeStatus.error || "Bootstrap completed but runtime not ready"
            );
          }
        } catch (bootstrapError) {
            sendTrainingError(
              mainWindow,
              taskId,
              `Python runtime setup failed: ${bootstrapError.message}. Please restart the app.`,
              "Runtime setup failed"
            );
            return false;
          }
      } else {
        // Venv exists but packages missing or validation failed
        sendTrainingError(
          mainWindow,
          taskId,
          `Python runtime validation failed: ${error.message}. Please restart the app.`,
          "Python validation failed"
        );
        return false;
      }
    }

    // Ensure we have valid Python info
    if (!pythonInfo || !pythonInfo.cmd) {
      const errorMsg = pythonInfo?.error || "Python executable not found";
      const errorDetails = {
        pythonCmd: null,
        bundledVenvAttempted: pythonInfo?.bundledVenvAttempted || false,
        mode: isProduction ? "production" : "development",
      };
      sendTrainingError(
        mainWindow,
        taskId,
        errorMsg,
        "Python detection failed",
        errorDetails
      );
      return false;
    }

    const pythonCmd = pythonInfo.cmd;
    console.log(
      `[Training ${taskId}] ✅ Found Python ${pythonInfo.version} (${pythonInfo.source}): ${pythonCmd}`
    );

    // PRODUCTION RULE: We should always be using runtime venv Python at this point
    // If dependencies are missing, it's a real error (not a path issue)
    console.log(`[Training ${taskId}] Verifying Python has required packages...`);
    
    // Double-check we're using venv Python (not bundled)
    if (pythonInfo.source !== "runtime venv" && pythonInfo.source !== "runtime") {
      console.error(
        `[Training ${taskId}] ❌ ERROR: Using wrong Python source: ${pythonInfo.source}`
      );
      console.error(
        `[Training ${taskId}] Expected: runtime venv (has packages)`
      );
      console.error(
        `[Training ${taskId}] Got: ${pythonInfo.source} (may not have packages)`
      );
      sendTrainingError(
        mainWindow,
        taskId,
        `Internal error: Using incorrect Python (${pythonInfo.source}). Please restart the app.`,
        "Python path error"
      );
      return false;
    }

    const depsCheck = checkPythonDependencies(pythonCmd, {
      isProduction,
      context: `Training ${taskId}`,
      source: pythonInfo.source,
    });

    if (!depsCheck.available) {
      console.log(
        `[Training ${taskId}] Dependencies missing: ${depsCheck.missing.join(
          ", "
        )}`
      );

      // Install missing dependencies in the venv
      const { installMissingDependencies } = require("./runtime-manager");
      
      console.log(`[Training ${taskId}] Installing missing dependencies...`);

      try {
        // Send progress update to UI
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send("training-progress", {
            taskId,
            status: "installing_dependencies",
            message: `Installing missing Python packages: ${depsCheck.missing.join(
              ", "
            )}`,
          });
        }

        await installMissingDependencies(depsCheck.missing, mainWindow);

        // Retry dependency check
        console.log(
          `[Training ${taskId}] Retrying dependency check after installation...`
        );
        const retryCheck = checkPythonDependencies(pythonCmd, {
          isProduction,
          context: `Training ${taskId} (retry)`,
          source: pythonInfo.source,
        });

        if (retryCheck.available) {
          console.log(
            `[Training ${taskId}] ✅ Dependencies installed successfully`
          );
          // Continue with training
        } else {
          // Installation may have partially succeeded, but some packages still missing
          console.warn(
            `[Training ${taskId}] Some dependencies still missing after installation: ${retryCheck.missing.join(
              ", "
            )}`
          );
          sendTrainingError(
            mainWindow,
            taskId,
            `Failed to install all dependencies. Missing: ${retryCheck.missing.join(
              ", "
            )}. Please check your internet connection and try again.`,
            "Dependency installation incomplete",
            { pythonCmd, missing: retryCheck.missing }
          );
          return false;
        }
      } catch (installError) {
        console.error(
          `[Training ${taskId}] Failed to install dependencies: ${installError.message}`
        );
        sendTrainingError(
          mainWindow,
          taskId,
          `Failed to install missing dependencies: ${installError.message}. Please check your internet connection and try again.`,
          "Dependency installation failed",
          {
            pythonCmd,
            missing: depsCheck.missing,
            error: installError.message,
          }
        );
        return false;
      }
    }

    // At this point, we have runtime venv Python with all packages installed
    // Ready to proceed with training
    console.log(
      `[Training ${taskId}] ✅ Python runtime verified: ${pythonCmd} (${pythonInfo.source})`
    );
    console.log(
      `[Training ${taskId}] ✅ All required dependencies are installed`
    );

    // Add API URL to config (default: http://localhost:1717)
    const apiUrl = process.env.TRAINING_API_URL || "http://localhost:1717";
    config.apiUrl = apiUrl;
    console.log(`[Training ${taskId}] API URL: ${apiUrl}`);

    // Use temp file for large configs to avoid command-line length limits
    // Windows has ~8191 char limit, Unix has ~131072, but use 8000 as safe limit
    const MAX_CONFIG_ARG_LENGTH = 8000;
    let configFile = null;
    let pythonArgs = [scriptPath, "--task-id", taskId, "--db-path", dbPath];

    if (configSize > MAX_CONFIG_ARG_LENGTH) {
      // Use temp file for large configs
      const tempFileResult = createTempConfigFile(taskId, configJson);
      if (tempFileResult.error) {
        sendTrainingError(
          mainWindow,
          taskId,
          `Failed to create config file: ${tempFileResult.error}`,
          "Config file creation failed"
        );
        return false;
      }
      configFile = tempFileResult.filePath;
      console.log(
        `[Training ${taskId}] Using config file (size: ${configSize} chars): ${configFile}`
      );
      pythonArgs.push("--config-file", configFile);
    } else {
      // Use command-line argument for small configs
      pythonArgs.push("--config", configJson);
    }

    console.log(
      `[Training ${taskId}] Spawning process with command: ${pythonCmd}`
    );
    console.log(
      `[Training ${taskId}] Arguments: ${pythonArgs
        .slice(0, 3)
        .join(" ")} ... (config hidden)`
    );
    console.log(
      `[Training ${taskId}] Working directory: ${path.dirname(scriptPath)}`
    );
    console.log(`[Training ${taskId}] Database path: ${dbPath}`);

    // Set MPS memory watermark ratio from config if provided
    const envVars = {
      ...process.env,
      PYTHONUNBUFFERED: "1", // Ensure unbuffered output
    };

    // Set PYTORCH_MPS_HIGH_WATERMARK_RATIO if specified in training config
    if (
      config.trainingConfig &&
      config.trainingConfig.mpsHighWatermarkRatio !== undefined &&
      config.trainingConfig.mpsHighWatermarkRatio !== null
    ) {
      envVars.PYTORCH_MPS_HIGH_WATERMARK_RATIO = String(
        config.trainingConfig.mpsHighWatermarkRatio
      );
      console.log(
        `[Training ${taskId}] Setting PYTORCH_MPS_HIGH_WATERMARK_RATIO=${envVars.PYTORCH_MPS_HIGH_WATERMARK_RATIO} from config`
      );
    }

    // Set TorchDynamo debugging environment variables if specified in training config
    // These help debug TorchDynamo compilation issues
    if (
      config.trainingConfig &&
      config.trainingConfig.torchDynamoVerbose !== undefined &&
      config.trainingConfig.torchDynamoVerbose !== null
    ) {
      envVars.TORCHDYNAMO_VERBOSE = String(
        config.trainingConfig.torchDynamoVerbose
      );
      console.log(
        `[Training ${taskId}] Setting TORCHDYNAMO_VERBOSE=${envVars.TORCHDYNAMO_VERBOSE} from config`
      );
    }

    if (
      config.trainingConfig &&
      config.trainingConfig.torchLogs !== undefined &&
      config.trainingConfig.torchLogs !== null
    ) {
      envVars.TORCH_LOGS = String(config.trainingConfig.torchLogs);
      console.log(
        `[Training ${taskId}] Setting TORCH_LOGS=${envVars.TORCH_LOGS} from config`
      );
    }

    // Also check for environment variables set directly (for debugging)
    if (process.env.TORCHDYNAMO_VERBOSE) {
      envVars.TORCHDYNAMO_VERBOSE = process.env.TORCHDYNAMO_VERBOSE;
      console.log(
        `[Training ${taskId}] Using TORCHDYNAMO_VERBOSE=${envVars.TORCHDYNAMO_VERBOSE} from environment`
      );
    }

    if (process.env.TORCH_LOGS) {
      envVars.TORCH_LOGS = process.env.TORCH_LOGS;
      console.log(
        `[Training ${taskId}] Using TORCH_LOGS=${envVars.TORCH_LOGS} from environment`
      );
    }

    // Stop file: when user cancels, we write this file; Python checks it every step and stops
    const stopFileName = `cudaweb-stop-${String(taskId).replace(/[^a-zA-Z0-9_-]/g, "_")}`;
    const stopFilePath = path.join(os.tmpdir(), stopFileName);
    try {
      if (fs.existsSync(stopFilePath)) {
        fs.unlinkSync(stopFilePath);
      }
    } catch (e) {
      // ignore
    }
    envVars.CUDAWEB_STOP_FILE = stopFilePath;

    // Spawn Python process with cross-platform compatibility and resource limits
    // Set memory limit to 8GB to prevent system freezes
    const pythonProcess = spawnProcess(pythonCmd, pythonArgs, {
      cwd: path.dirname(scriptPath),
      env: envVars,
      stdio: ["ignore", "pipe", "pipe"], // stdin: ignore, stdout/stderr: pipe
      resourceLimits: {
        memoryMB: 8192, // 8GB memory limit per training process
        cpuPercent: null, // CPU limits require cgroups (complex), skip for now
      },
    });

    console.log(
      `[Training ${taskId}] Process spawned, PID: ${pythonProcess.pid}`
    );

    // Set up process health monitoring
    let lastOutputTime = Date.now();
    const healthCheckInterval = setInterval(() => {
      const timeSinceLastOutput = Date.now() - lastOutputTime;
      // If no output for 5 minutes, consider process potentially hung
      if (timeSinceLastOutput > 5 * 60 * 1000 && !pythonProcess.killed) {
        console.warn(
          `[Training ${taskId}] ⚠️  No output received for ${Math.floor(
            timeSinceLastOutput / 1000
          )}s. Process may be hung.`
        );
        // Don't kill automatically, just log a warning
      }
    }, 60000); // Check every minute

    // Clean up health check on process exit
    pythonProcess.once("exit", () => {
      clearInterval(healthCheckInterval);
    });

    // Store process and config file for cleanup (use String(taskId) so lookup matches from IPC)
    activeTrainings.set(String(taskId), pythonProcess);
    trainingPidsByTaskId.set(String(taskId), pythonProcess.pid);

    // Store config file path for cleanup (if using temp file)
    if (configFile) {
      pythonProcess._configFile = configFile;
    }

    // Clean up config file after a short delay (process should have read it by then)
    if (configFile) {
      setTimeout(() => {
        try {
          if (fs.existsSync(configFile)) {
            fs.unlinkSync(configFile);
            console.log(
              `[Training ${taskId}] Cleaned up config file: ${configFile}`
            );
          }
        } catch (error) {
          console.warn(
            `[Training ${taskId}] Failed to cleanup config file: ${error.message}`
          );
        }
      }, 5000); // 5 second delay to ensure process has read the file
    }

    // Add timeout to detect if process hangs without output
    let hasReceivedOutput = false;
    const startupTimeout = setTimeout(() => {
      if (!hasReceivedOutput) {
        console.error(
          `[Training ${taskId}] ⚠️  WARNING: No output received after 10 seconds`
        );
        console.error(
          `[Training ${taskId}] Process may be hanging or waiting for dependencies`
        );
        console.error(`[Training ${taskId}] Python command used: ${pythonCmd}`);
        console.error(
          `[Training ${taskId}] Check if Python has required dependencies (torch, transformers)`
        );

        // Try to get process status
        try {
          process.kill(pythonProcess.pid, 0); // Check if process exists (doesn't kill it)
          console.error(
            `[Training ${taskId}] Process is still running (PID: ${pythonProcess.pid})`
          );
        } catch (e) {
          console.error(`[Training ${taskId}] Process may have exited`);
        }

        // Send warning to renderer
        sendTrainingError(
          mainWindow,
          taskId,
          "Training process started but no output received. Process may be hanging or waiting for dependencies.",
          "Process startup timeout",
          { pythonCmd }
        );
      }
    }, 10000); // 10 second timeout

    // Handle stdout (progress updates)
    let buffer = "";
    const MAX_BUFFER_SIZE = 1024 * 1024; // 1MB buffer limit to prevent memory issues

    pythonProcess.stdout.on("data", (data) => {
      hasReceivedOutput = true;
      lastOutputTime = Date.now(); // Update last output time for health monitoring
      clearTimeout(startupTimeout);
      const dataStr = data.toString();
      console.log(
        `[Training ${taskId}] stdout raw:`,
        dataStr.substring(0, 200)
      ); // Log first 200 chars

      // Prevent buffer overflow
      if (buffer.length + dataStr.length > MAX_BUFFER_SIZE) {
        console.warn(
          `[Training ${taskId}] ⚠️  Buffer size limit reached (${MAX_BUFFER_SIZE} bytes), clearing buffer`
        );
        buffer = ""; // Clear buffer to prevent memory issues
      }

      buffer += dataStr;
      const lines = buffer.split("\n");
      buffer = lines.pop() || ""; // Keep incomplete line in buffer

      lines.forEach((line) => {
        if (line.trim()) {
          try {
            const progress = JSON.parse(line);
            // Log all progress updates for debugging
            console.log(
              `[Training ${taskId} Progress]`,
              JSON.stringify(progress, null, 2)
            );
            // Forward to renderer
            if (mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.webContents.send("training-progress", {
                taskId,
                progress,
              });
            }
          } catch (e) {
            // Not JSON, log as info
            console.log(`[Training ${taskId}] stdout (non-JSON): ${line}`);
          }
        }
      });
    });

    // Handle stderr (progress updates and error messages)
    pythonProcess.stderr.on("data", (data) => {
      hasReceivedOutput = true;
      lastOutputTime = Date.now(); // Update last output time for health monitoring
      clearTimeout(startupTimeout);
      const message = data.toString();
      const lines = message.split("\n").filter((line) => line.trim());

      for (const line of lines) {
        // Try to parse progress bar format: "3%|▎         | 44/1294 [08:46<3:43:29, 10.73s/it]"
        // Pattern: percentage|progress_bar|current/total [elapsed<remaining, rate]
        const progressBarMatch = line.match(
          /(\d+)%\s*\|\s*[^\|]+\s*\|\s*(\d+)\/(\d+)\s+\[([^\]]+)\]/
        );

        if (progressBarMatch) {
          const percentage = parseInt(progressBarMatch[1], 10);
          const currentStep = parseInt(progressBarMatch[2], 10);
          const totalSteps = parseInt(progressBarMatch[3], 10);
          const timeInfo = progressBarMatch[4];

          // Parse time info: "08:46<3:43:29, 10.73s/it"
          // Format: elapsed<remaining, rate
          const timeInfoMatch = timeInfo.match(/([^<]+)<([^,]+),\s*([^\s]+)/);
          let elapsedTime = null;
          let remainingTime = null;
          let timePerIteration = null;

          if (timeInfoMatch) {
            elapsedTime = timeInfoMatch[1].trim();
            remainingTime = timeInfoMatch[2].trim();
            timePerIteration = timeInfoMatch[3].trim();
          }

          // Create progress event with all extracted information
          const progress = {
            type: "progress",
            message: "Training in progress...",
            phase: "training",
            progressStep: percentage,
            progressPercentage: percentage,
            step: currentStep,
            total_steps: totalSteps,
            currentStep: currentStep,
            totalSteps: totalSteps,
            elapsedTime: elapsedTime,
            remainingTime: remainingTime,
            timePerIteration: timePerIteration,
            eta: remainingTime, // Use remainingTime as ETA
          };

          console.log(
            `[Training ${taskId}] Progress: ${percentage}% (${currentStep}/${totalSteps}), Elapsed: ${elapsedTime}, Remaining: ${remainingTime}, Rate: ${timePerIteration}`
          );

          // Send progress event to frontend
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send("training-progress", {
              taskId,
              progress,
            });
          }
          continue; // Skip error handling for progress bar lines
        }

        // If this looks like an immediate error (dependency check, etc.), log it prominently
        if (
          line.includes("Missing required") ||
          line.includes("ModuleNotFoundError") ||
          line.includes("ImportError")
        ) {
          console.error(
            `[Training ${taskId}] ⚠️  IMMEDIATE ERROR DETECTED IN STDERR:`
          );
          console.error(`[Training ${taskId}] ${line}`);
        }

        // Try to parse as JSON error from progress output
        // Note: Errors from Python script should come via stdout as JSON, not stderr
        // stderr is typically for logging/debugging, not actual errors
        try {
          const error = JSON.parse(line);
          // Only send as error if it's explicitly marked as an error AND comes from stdout JSON
          // We don't treat stderr JSON as errors because stderr is for logging
          // Real errors should come via stdout JSON with type: 'error'
          if (
            error.type === "error" &&
            mainWindow &&
            !mainWindow.isDestroyed()
          ) {
            console.log(
              `[Training ${taskId}] Warning: Error JSON found in stderr (should be in stdout):`,
              error
            );
            // Don't send as error - let the process exit code determine if it's a real error
            // This prevents false positives from non-fatal errors that are logged to stderr
          }
          // Otherwise, it's just a log message in stderr (like [DB Update] messages)
        } catch (e) {
          // Not JSON - this is just a log message, not an error
          // IMPORTANT: Don't send training-error events from stderr tracebacks
          // Only mark as failed when process exits with non-zero code or stdout sends error JSON
          // Stderr tracebacks are often from non-fatal errors (e.g., database update warnings)
          if (
            line.includes("ERROR") ||
            line.includes("Traceback") ||
            line.includes("Exception")
          ) {
            // Log as warning but don't mark job as failed
            // The process exit code will determine if it's actually failed
            console.warn(
              `[Training ${taskId}] ⚠️  Warning/Error in stderr (process may still be running):`,
              line
            );
            // Don't call sendTrainingError here - only when process exits with error code
          } else {
            // Just a log message, don't treat as error
            // But highlight critical diagnostic messages
            if (
              line.includes("[CRITICAL]") ||
              line.includes("[LOSS]") ||
              line.includes("DataCollator") ||
              line.includes("Label statistics")
            ) {
              console.warn(`[Training ${taskId}] ⚠️ DIAGNOSTIC:`, line.trim());
            } else {
              console.log(
                `[Training ${taskId}] stderr log (not an error):`,
                line.trim()
              );
            }
          }
        }
      }
    });

    // Handle process exit
    pythonProcess.on("exit", (code, signal) => {
      clearTimeout(startupTimeout);

      // Clean up config file if it exists
      if (
        pythonProcess._configFile &&
        fs.existsSync(pythonProcess._configFile)
      ) {
        try {
          fs.unlinkSync(pythonProcess._configFile);
          console.log(`[Training ${taskId}] Cleaned up config file on exit`);
        } catch (error) {
          console.warn(
            `[Training ${taskId}] Failed to cleanup config file on exit: ${error.message}`
          );
        }
      }

      activeTrainings.delete(String(taskId));
      trainingPidsByTaskId.delete(String(taskId));

      console.log(
        `[Training ${taskId}] Process exited with code ${code}${
          signal ? `, signal: ${signal}` : ""
        }`
      );

      if (code !== 0) {
        console.error(
          `[Training ${taskId}] ❌ Process exited with non-zero code: ${code}`
        );
        console.error(
          `[Training ${taskId}] This usually means Python script crashed or had an error`
        );
        console.error(
          `[Training ${taskId}] Check stderr output above for Python error messages`
        );
      }

      if (mainWindow && !mainWindow.isDestroyed()) {
        if (code === 0) {
          mainWindow.webContents.send("training-completed", {
            taskId,
            success: true,
          });
        } else {
          mainWindow.webContents.send("training-completed", {
            taskId,
            success: false,
            exitCode: code,
            signal,
          });
        }
      }
    });

    // Handle process error (spawn failure)
    pythonProcess.on("error", (error) => {
      clearTimeout(startupTimeout);

      // Clean up config file if it exists
      if (
        pythonProcess._configFile &&
        fs.existsSync(pythonProcess._configFile)
      ) {
        try {
          fs.unlinkSync(pythonProcess._configFile);
          console.log(`[Training ${taskId}] Cleaned up config file on error`);
        } catch (cleanupError) {
          console.warn(
            `[Training ${taskId}] Failed to cleanup config file on error: ${cleanupError.message}`
          );
        }
      }

      activeTrainings.delete(String(taskId));
      trainingPidsByTaskId.delete(String(taskId));
      console.error(`[Training ${taskId}] ❌ Process spawn error:`, error);
      console.error(`[Training ${taskId}] Error code: ${error.code}`);
      console.error(`[Training ${taskId}] Error message: ${error.message}`);
      console.error(
        `[Training ${taskId}] Python command attempted: ${pythonCmd}`
      );

      let errorMessage = error.message || "Failed to start training process";
      if (error.code === "ENOENT") {
        errorMessage = `Python not found: ${pythonCmd}`;
      } else if (error.code === "EACCES") {
        errorMessage = `Permission denied: ${pythonCmd}`;
      }

      sendTrainingError(
        mainWindow,
        taskId,
        errorMessage,
        "Process spawn failed",
        {
          pythonCmd,
          errorCode: error.code,
        }
      );
    });

    // Log when process actually starts (after spawn)
    pythonProcess.on("spawn", () => {
      console.log(
        `[Training ${taskId}] ✅ Process spawned successfully, PID: ${pythonProcess.pid}`
      );
    });

    console.log(
      `[Training ${taskId}] Process setup complete, waiting for output...`
    );
    return true;
  } catch (error) {
    console.error(`[Training ${taskId}] ❌❌❌ FAILED TO SPAWN PROCESS ❌❌❌`);
    console.error(`[Training ${taskId}] Error type: ${error.constructor.name}`);
    console.error(`[Training ${taskId}] Error message: ${error.message}`);
    console.error(`[Training ${taskId}] Error stack:`, error.stack);
    console.error(
      `[Training ${taskId}] ========================================`
    );

    sendTrainingError(
      mainWindow,
      taskId,
      error.message || "Failed to spawn training process",
      "Process spawn exception"
    );
    return false;
  }
}

/**
 * Spawn Python process to convert existing trained model to GGUF format
 * @param {string} taskId - Task ID
 * @param {string} quantization - Quantization type (default: 'f16')
 * @param {string} dbPath - Path to database
 * @param {Object} mainWindow - Main Electron window
 * @returns {Promise<boolean>} Success status
 */
async function spawnGGUFConversionProcess(
  taskId,
  quantization,
  dbPath,
  mainWindow,
) {
  try {
    console.log(
      `[GGUF Conversion ${taskId}] ========================================`,
    );
    console.log(`[GGUF Conversion ${taskId}] Starting conversion process...`);
    console.log(`[GGUF Conversion ${taskId}] Task ID: ${taskId}`);
    console.log(`[GGUF Conversion ${taskId}] Quantization: ${quantization}`);
    console.log(`[GGUF Conversion ${taskId}] Database path: ${dbPath}`);

    // Get Python script path
    // In production, use process.resourcesPath; in dev, use __dirname
    const { app } = require("electron");
    let scriptPath;
    if (app.isPackaged && process.resourcesPath) {
      // Production: Python scripts are in extraResources
      scriptPath = path.join(
        process.resourcesPath,
        "python/services/convert_model_to_gguf.py",
      );
    } else {
      // Development: Use relative path from __dirname
      scriptPath = path.resolve(
        __dirname,
        "../../python/services/convert_model_to_gguf.py",
      );
    }
    console.log(`[GGUF Conversion ${taskId}] Script path: ${scriptPath}`);

    // Check if script exists
    if (!fs.existsSync(scriptPath)) {
      sendTrainingError(
        mainWindow,
        taskId,
        `GGUF conversion script not found: ${scriptPath}`,
        "Script not found",
      );
      return false;
    }
    console.log(`[GGUF Conversion ${taskId}] Script exists ✅`);

    // PRODUCTION RULE: Use runtime venv Python for execution (has packages)
    // See: electron/modules/python-path-resolution.md
    const {
      getRuntimePythonPathForExecution,
      validatePythonPath,
    } = require("./runtime-manager");

    let pythonInfo;
    try {
      const runtimePythonPath = getRuntimePythonPathForExecution();
      console.log(
        `[GGUF Conversion ${taskId}] Runtime venv Python found: ${runtimePythonPath}`,
      );

      // Validate version
      const versionCheck = validatePythonVersion(runtimePythonPath);
      if (!versionCheck.valid) {
        throw new Error(
          `Python version check failed: ${versionCheck.error || "unknown error"}`,
        );
      }

      // Validate packages are installed
      const packagesValid = await validatePythonPath(runtimePythonPath, {
        quickCheck: false,
      });
      if (!packagesValid) {
        throw new Error(
          `Runtime venv Python is missing required packages. Please restart the app.`,
        );
      }

      pythonInfo = {
        cmd: runtimePythonPath,
        source: "runtime venv",
        version: versionCheck.version,
        error: null,
        bundledVenvAttempted: false,
      };
      console.log(
        `[GGUF Conversion ${taskId}] ✅ Using runtime venv Python: ${pythonInfo.cmd} (${pythonInfo.source}, version ${pythonInfo.version})`,
      );
    } catch (error) {
      console.error(
        `[GGUF Conversion ${taskId}] ❌ Runtime venv Python not available: ${error.message}`,
      );
      sendTrainingError(
        mainWindow,
        taskId,
        `Python runtime not ready: ${error.message}. Please wait for setup to complete or restart the app.`,
        "Runtime not ready",
      );
      return false;
    }

    const pythonCmd = pythonInfo.cmd;
    console.log(
      `[GGUF Conversion ${taskId}] ✅ Found Python ${pythonInfo.version} (${pythonInfo.source}): ${pythonCmd}`,
    );

    // Build command arguments
    const args = [
      scriptPath,
      "--task-id",
      taskId,
      "--db-path",
      dbPath,
      "--quantization",
      quantization || "f16",
    ];

    console.log(
      `[GGUF Conversion ${taskId}] Command: ${pythonCmd} ${args.join(" ")}`,
    );

    // Spawn Python process with cross-platform compatibility and resource limits
    // Set memory limit to 8GB to prevent system freezes
    // PROJECT_ROOT only in dev so Python can resolve project DB candidates; prod uses userData only
    const projectRoot = path.resolve(__dirname, "../..");
    const pythonProcess = spawnProcess(pythonCmd, args, {
      cwd: path.dirname(scriptPath),
      env: {
        ...process.env,
        PYTHONUNBUFFERED: "1",
        DB_PATH: dbPath,
        ...(app.isPackaged ? {} : { PROJECT_ROOT: projectRoot }),
      },
      stdio: ["pipe", "pipe", "pipe"],
      resourceLimits: {
        memoryMB: 8192, // 8GB memory limit per conversion process
        cpuPercent: null, // CPU limits require cgroups (complex), skip for now
      },
    });

    // Store process
    activeConversions.set(taskId, pythonProcess);

    // Why these two exist: convert_model_to_gguf.py already emits the real
    // reason - a full ConversionError, several lines of it - as JSON on stdout,
    // and the exit handler used to throw that away and report "GGUF conversion
    // failed with exit code 1" instead. Keep the good message, and keep a tail
    // of stderr as the fallback for a crash that never got as far as JSON.
    let structuredError = null;
    const stderrTail = [];
    const STDERR_TAIL_LINES = 400;
    const rememberStderr = (line) => {
      stderrTail.push(line);
      if (stderrTail.length > STDERR_TAIL_LINES) stderrTail.shift();
    };

    // Handle stdout (progress updates)
    pythonProcess.stdout.on("data", (data) => {
      const lines = data
        .toString()
        .split("\n")
        .filter((line) => line.trim());
      for (const line of lines) {
        try {
          const progress = JSON.parse(line);
          if (progress && progress.type === "error") {
            // The reason, in full. Hold it for the exit handler rather than
            // sending it now, so a run only ever produces one error message.
            structuredError = [progress.message, progress.details]
              .filter(Boolean)
              .join("\n\n");
            console.error(
              `[GGUF Conversion ${taskId}] conversion error:\n${structuredError}`,
            );
            continue;
          }
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send("training-progress", {
              taskId,
              progress,
            });
          }
        } catch (e) {
          // Not JSON, ignore or log
          if (
            line.trim() &&
            !line.includes("[INFO]") &&
            !line.includes("[WARN]") &&
            !line.includes("[ERROR]")
          ) {
            console.log(`[GGUF Conversion ${taskId}] stdout: ${line}`);
          }
        }
      }
    });

    // Handle stderr (progress updates and error messages)
    pythonProcess.stderr.on("data", (data) => {
      const message = data.toString();
      const lines = message.split("\n").filter((line) => line.trim());

      for (const line of lines) {
        // Try to parse progress bar format: "34%|███▍      | 12/35 [01:15<02:29,  6.50s/it]"
        // Pattern: percentage|progress_bar|current/total [elapsed<remaining, rate]
        const progressBarMatch = line.match(
          /(\d+)%\s*\|\s*[^\|]+\s*\|\s*(\d+)\/(\d+)\s+\[([^\]]+)\]/,
        );

        if (progressBarMatch) {
          const percentage = parseInt(progressBarMatch[1], 10);
          const currentStep = parseInt(progressBarMatch[2], 10);
          const totalSteps = parseInt(progressBarMatch[3], 10);
          const timeInfo = progressBarMatch[4];

          // Extract elapsed time if available
          const elapsedMatch = timeInfo.match(/(\d+):(\d+)/);
          let elapsedSeconds = null;
          if (elapsedMatch) {
            elapsedSeconds =
              parseInt(elapsedMatch[1], 10) * 60 +
              parseInt(elapsedMatch[2], 10);
          }

          // Create progress event
          const progress = {
            type: "progress",
            message: `Converting to GGUF: ${percentage}% (${currentStep}/${totalSteps})`,
            phase: "converting_to_gguf",
            progressStep: percentage,
            progressPercentage: percentage,
            step: currentStep,
            total_steps: totalSteps,
            currentStep: currentStep,
            totalSteps: totalSteps,
          };

          console.log(
            `[GGUF Conversion ${taskId}] Progress: ${percentage}% (${currentStep}/${totalSteps})`,
          );

          // Send progress event to frontend
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send("training-progress", {
              taskId,
              progress,
            });
          }
        } else {
          // Check if it's a JSON progress event
          try {
            const progress = JSON.parse(line);
            if (mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.webContents.send("training-progress", {
                taskId,
                progress,
              });
            }
          } catch (e) {
            // Not JSON and not progress bar - log it.
            //
            // These lines are kept, not forwarded. A ConversionError reaches
            // stderr as many lines of which only the first says "ERROR", so
            // sending each matching line on its own turned one explanation
            // into a single truncated toast. The exit handler sends one
            // message built from all of it.
            rememberStderr(line);
            if (
              line.includes("ERROR") ||
              line.includes("Traceback") ||
              line.includes("Exception")
            ) {
              console.error(
                `[GGUF Conversion ${taskId}] stderr error: ${line}`,
              );
            } else {
              // Just a log message
              console.log(
                `[GGUF Conversion ${taskId}] stderr log (not an error): ${line.trim()}`,
              );
            }
          }
        }
      }
    });

    // Handle process exit
    pythonProcess.on("exit", (code, signal) => {
      console.log(
        `[GGUF Conversion ${taskId}] Process exited with code ${code}, signal ${signal}`,
      );
      activeConversions.delete(taskId);

      if (code !== 0 && code !== null) {
        // Best available explanation, in order: the ConversionError the Python
        // side emitted as JSON, then whatever it managed to print to stderr,
        // then - only if it died with nothing to say - the exit code.
        let errorMsg = structuredError;
        if (!errorMsg) {
          const tail = stderrTail
            .map((l) => l.trim())
            .filter(Boolean)
            .slice(-25)
            .join("\n");
          errorMsg = tail
            ? `GGUF conversion failed (exit ${code}):\n${tail}`
            : `GGUF conversion failed with exit code ${code}`;
        }
        console.error(`[GGUF Conversion ${taskId}] failed:\n${errorMsg}`);
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send("training-error", {
            taskId,
            error: errorMsg,
          });
        }
      }
    });

    // Handle process errors
    pythonProcess.on("error", (error) => {
      console.error(`[GGUF Conversion ${taskId}] Process error:`, error);
      activeConversions.delete(taskId);

      let errorMessage =
        error.message || "Failed to start GGUF conversion process";
      if (error.code === "ENOENT") {
        errorMessage = `Python not found: ${pythonCmd}`;
      } else if (error.code === "EACCES") {
        errorMessage = `Permission denied: ${pythonCmd}`;
      }

      sendTrainingError(
        mainWindow,
        taskId,
        errorMessage,
        "Process spawn failed",
        {
          pythonCmd,
          errorCode: error.code,
        },
      );
    });

    // Log when process actually starts
    pythonProcess.on("spawn", () => {
      console.log(
        `[GGUF Conversion ${taskId}] ✅ Process spawned successfully, PID: ${pythonProcess.pid}`,
      );
    });

    console.log(
      `[GGUF Conversion ${taskId}] Process setup complete, waiting for output...`,
    );
    return true;
  } catch (error) {
    console.error(
      `[GGUF Conversion ${taskId}] ❌❌❌ FAILED TO SPAWN PROCESS ❌❌❌`,
    );
    console.error(
      `[GGUF Conversion ${taskId}] Error type: ${error.constructor.name}`,
    );
    console.error(
      `[GGUF Conversion ${taskId}] Error message: ${error.message}`,
    );
    console.error(`[GGUF Conversion ${taskId}] Error stack:`, error.stack);
    console.error(
      `[GGUF Conversion ${taskId}] ========================================`,
    );

    sendTrainingError(
      mainWindow,
      taskId,
      error.message || "Failed to spawn GGUF conversion process",
      "Process spawn exception",
    );
    return false;
  }
}

/**
 * Cancel GGUF conversion process
 * @param {string} taskId - Task ID
 * @returns {boolean} Success status
 */
function cancelGGUFConversionProcess(taskId) {
  const process = activeConversions.get(taskId);
  if (process) {
    killProcess(process, {
      gracefulTimeout: 5000,
      forceTimeout: 10000
    }).then(() => {
      activeConversions.delete(taskId);
      console.log(`[GGUF Conversion ${taskId}] Conversion cancelled`);
    }).catch((error) => {
      console.error(`[GGUF Conversion ${taskId}] Failed to cancel conversion:`, error);
      activeConversions.delete(taskId);
    });
    return true;
  }
  return false;
}

/**
 * Check if GGUF conversion is active for a task
 * @param {string} taskId - Task ID
 * @returns {boolean} True if conversion is active
 */
function isGGUFConversionActive(taskId) {
  return activeConversions.has(taskId);
}

/**
 * Pause training process
 * Sends SIGTERM to allow graceful checkpoint save, then updates status to 4 (paused)
 * @param {string} taskId - Task ID
 * @returns {boolean} Success status
 */
function pauseTrainingProcess(taskId) {
  const key = String(taskId);
  console.log(`[Training ${taskId}] Attempting to pause training...`);
  const process = activeTrainings.get(key);

  if (!process) {
    console.log(`[Training ${taskId}] No active process found (may have already completed or not started)`);
    // Still update status to paused in case process already finished
    return true;
  }

  try {
    // Check if process is still running
    if (process.killed || !isProcessRunning(process)) {
      console.log(`[Training ${taskId}] Process already killed`);
      activeTrainings.delete(key);
      trainingPidsByTaskId.delete(key);
      return true;
    }

    // Send graceful termination signal (cross-platform)
    console.log(`[Training ${taskId}] Sending graceful termination signal to process (PID: ${process.pid}) for pause...`);

    // Use unified kill process utility with longer timeout for checkpoint save
    killProcess(process, {
      gracefulTimeout: 10000, // 10 seconds for checkpoint save
      forceTimeout: 15000 // 15 seconds total before force kill
    }).then(() => {
      console.log(`[Training ${taskId}] Process paused and exited`);
    }).catch((error) => {
      console.error(`[Training ${taskId}] Error during pause:`, error);
    });

    // Don't delete from activeTrainings immediately - let Python script handle status update
    // The process will be cleaned up when it exits
    console.log(`[Training ${taskId}] Pause signal sent`);
    return true;
  } catch (error) {
    console.error(`[Training ${taskId}] Failed to pause:`, error);
    return false;
  }
}

/**
 * Cancel training process
 * @param {string} taskId - Task ID
 * @returns {boolean} Success status
 */
function cancelTrainingProcess(taskId) {
  const key = String(taskId);
  console.log(`[Training ${taskId}] Attempting to cancel training...`);
  const process = activeTrainings.get(key);
  
  if (!process) {
    const activeKeys = Array.from(activeTrainings.keys());
    console.log(`[Training ${taskId}] No process in activeTrainings for key "${key}". Active keys: [${activeKeys.join(", ")}]`);
    // Still write stop file so Python can stop if it was started with this taskId (e.g. key mismatch)
    const stopFileNameNoProcess = `cudaweb-stop-${key.replace(/[^a-zA-Z0-9_-]/g, "_")}`;
    const stopFilePathNoProcess = path.join(os.tmpdir(), stopFileNameNoProcess);
    try {
      fs.writeFileSync(stopFilePathNoProcess, "1", "utf8");
      console.log(`[Training ${taskId}] Wrote stop file (no process in map): ${stopFilePathNoProcess}`);
    } catch (e) {
      console.warn(`[Training ${taskId}] Failed to write stop file: ${e.message}`);
    }
    const storedPid = trainingPidsByTaskId.get(key);
    if (storedPid != null) {
      console.log(`[Training ${taskId}] No process in map; attempting kill by stored PID ${storedPid}...`);
      trainingPidsByTaskId.delete(key);
      killProcessByPid(storedPid, { forceTimeout: 10000 }).then(() => {
        console.log(`[Training ${taskId}] Kill-by-PID completed`);
      }).catch((err) => {
        console.error(`[Training ${taskId}] Kill-by-PID failed:`, err);
      });
      return true;
    }
    return true;
  }

  console.log(`[Training ${taskId}] Process found for cancel, PID: ${process.pid}`);

  // Write stop file so Python can stop even if SIGTERM is delayed or not delivered
  const stopFileName = `cudaweb-stop-${key.replace(/[^a-zA-Z0-9_-]/g, "_")}`;
  const stopFilePath = path.join(os.tmpdir(), stopFileName);
  try {
    fs.writeFileSync(stopFilePath, "1", "utf8");
    console.log(`[Training ${taskId}] Wrote stop file: ${stopFilePath}`);
  } catch (e) {
    console.warn(`[Training ${taskId}] Failed to write stop file: ${e.message}`);
  }

  try {
    // Check if process is still running
    if (process.killed || !isProcessRunning(process)) {
      console.log(`[Training ${taskId}] Process already killed`);
      activeTrainings.delete(key);
      trainingPidsByTaskId.delete(key);
      return true;
    }
    
    // Clean up config file if it exists
    if (process._configFile && fs.existsSync(process._configFile)) {
      try {
        fs.unlinkSync(process._configFile);
        console.log(`[Training ${taskId}] Cleaned up config file on cancel`);
      } catch (cleanupError) {
        console.warn(`[Training ${taskId}] Failed to cleanup config file: ${cleanupError.message}`);
      }
    }
    
    // Send graceful termination signal (cross-platform)
    console.log(`[Training ${taskId}] Sending graceful termination signal to process (PID: ${process.pid})...`);
    
    // Use unified kill process utility
    killProcess(process, {
      gracefulTimeout: 5000, // 5 seconds for cleanup
      forceTimeout: 10000 // 10 seconds total before force kill
    }).then(() => {
      console.log(`[Training ${taskId}] Process terminated`);
      activeTrainings.delete(key);
      trainingPidsByTaskId.delete(key);
    }).catch((error) => {
      console.error(`[Training ${taskId}] Error during cancellation:`, error);
      activeTrainings.delete(key);
      trainingPidsByTaskId.delete(key);
    });
    
    console.log(`[Training ${taskId}] Cancellation initiated`);
    return true;
  } catch (error) {
    console.error(`[Training ${taskId}] Failed to cancel:`, error);
    
    // Clean up config file even on error
    if (process && process._configFile && fs.existsSync(process._configFile)) {
      try {
        fs.unlinkSync(process._configFile);
      } catch (cleanupError) {
        // Ignore cleanup errors
      }
    }
    
    activeTrainings.delete(key);
    trainingPidsByTaskId.delete(key);
    return false;
  }
}

/**
 * Get training status
 * @param {string} taskId - Task ID
 * @returns {boolean} Whether training is active
 */
function isTrainingActive(taskId) {
  return activeTrainings.has(String(taskId));
}

/**
 * Get all active training task IDs
 * @returns {string[]} Array of active task IDs
 */
function getActiveTrainings() {
  return Array.from(activeTrainings.keys());
}

/**
 * Cleanup all training processes (called on app quit)
 */
function cleanupAllTrainings() {
  const cleanupPromises = [];
  activeTrainings.forEach((process, taskId) => {
    // Clean up config file if it exists
    if (process._configFile && fs.existsSync(process._configFile)) {
      try {
        fs.unlinkSync(process._configFile);
        console.log(`[Training ${taskId}] Cleaned up config file on app quit`);
      } catch (cleanupError) {
        console.warn(`[Training ${taskId}] Failed to cleanup config file: ${cleanupError.message}`);
      }
    }
    
    // Use unified kill process utility
    cleanupPromises.push(
      killProcess(process, {
        gracefulTimeout: 3000,
        forceTimeout: 8000
      }).then(() => {
        console.log(`[Training ${taskId}] Killed on app quit`);
      }).catch((error) => {
        console.error(`[Training ${taskId}] Failed to kill on app quit:`, error);
      })
    );
  });
  
  // Wait for all cleanup to complete, then clear the maps
  Promise.all(cleanupPromises).finally(() => {
    activeTrainings.clear();
    trainingPidsByTaskId.clear();
  });
}

module.exports = {
  spawnTrainingProcess,
  cancelTrainingProcess,
  pauseTrainingProcess,
  isTrainingActive,
  getActiveTrainings,
  cleanupAllTrainings,
  spawnGGUFConversionProcess,
  cancelGGUFConversionProcess,
  isGGUFConversionActive
};
