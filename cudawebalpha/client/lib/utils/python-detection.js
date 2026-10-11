/**
 * Unified Python detection utility for cross-platform compatibility
 * Supports Windows, macOS, and Linux
 * Handles venv, conda, and system Python installations
 */

const { execSync, spawnSync } = require("child_process");
const fs = require("fs");
const path = require("path");
const os = require("os");

/**
 * Load Electron runtime-manager only when running in Electron.
 * Uses indirect require so webpack doesn't try to resolve it (avoids "Critical dependency: the request of a dependency is an expression").
 */
function getRuntimeManager() {
  try {
    const runtimeManagerPath = path.join(__dirname, "../../electron/modules/runtime-manager");
    return (0, eval)("require")(runtimeManagerPath);
  } catch (e) {
    return null;
  }
}

/**
 * Validate Python version (must be >= 3.8)
 * @param {string} pythonCmd - Python command to check
 * @returns {Object} {valid: boolean, version: string, error: string}
 */
function validatePythonVersion(pythonCmd) {
  try {
    // Use spawnSync with array arguments to properly handle paths with spaces
    // This is safer than execSync with string commands which can break on spaces
    const result = spawnSync(pythonCmd, ['--version'], {
      encoding: "utf8",
      timeout: 5000,
      stdio: "pipe",
      shell: false, // Don't use shell - pass args directly to avoid space issues
    });

    if (result.error) {
      return {
        valid: false,
        version: null,
        error: `Failed to check Python version: ${result.error.message}`,
      };
    }

    if (result.status !== 0) {
      return {
        valid: false,
        version: null,
        error: `Python version check failed with exit code ${result.status}`,
      };
    }

    const versionOutput = (result.stdout || result.stderr || '').trim();

    // Extract version number (e.g., "Python 3.9.5" -> "3.9.5")
    const versionMatch = versionOutput.match(/Python (\d+)\.(\d+)/);
    if (!versionMatch) {
      return {
        valid: false,
        version: versionOutput,
        error: "Could not parse Python version",
      };
    }

    const major = parseInt(versionMatch[1], 10);
    const minor = parseInt(versionMatch[2], 10);

    if (major < 3 || (major === 3 && minor < 8)) {
      return {
        valid: false,
        version: `${major}.${minor}`,
        error: `Python 3.8+ required, found ${major}.${minor}`,
      };
    }

    return { valid: true, version: `${major}.${minor}`, error: null };
  } catch (error) {
    return {
      valid: false,
      version: null,
      error: `Failed to check Python version: ${error.message}`,
    };
  }
}

/**
 * Find Python executable with comprehensive cross-platform detection
 * @param {string} preferredVenvPath - Optional preferred venv path (Unix-style)
 * @param {string} preferredVenvPathWin - Optional preferred venv path (Windows-style)
 * @param {Object} options - Optional context for better error messages
 * @param {boolean} options.isProduction - Whether running in production mode
 * @param {string} options.context - Context string for logging (e.g., "Training", "Model Download")
 * @returns {Object} {cmd: string, source: string, version: string, error: string, bundledVenvAttempted: boolean}
 */
function findPythonExecutable(
  preferredVenvPath = null,
  preferredVenvPathWin = null,
  options = {}
) {
  const { isProduction = false, context = "Python Detection" } = options;
  const candidates = [];
  const platform = process.platform;
  let bundledVenvAttempted = false;
  let bundledVenvPath = null;

  // Enable verbose logging only if DEBUG_PYTHON_DETECTION is set
  const verboseLogging = process.env.DEBUG_PYTHON_DETECTION === "true";

  // Log detection context (only in verbose mode)
  if (verboseLogging) {
    console.log(`[${context}] Starting Python detection...`);
    console.log(
      `[${context}] Mode: ${isProduction ? "PRODUCTION" : "DEVELOPMENT"}`
    );
    if (isProduction && process.resourcesPath) {
      console.log(
        `[${context}] process.resourcesPath: ${process.resourcesPath}`
      );
    }
  }

  // 0. The runtime venv the main process exported. Next routes run in-process
  // but cannot load runtime-manager through webpack, so without this they fell
  // through to a system Python that has no torch.
  const exportedRuntime = process.env.CUDAWEB_RUNTIME_PYTHON_PATH;
  if (exportedRuntime && fs.existsSync(exportedRuntime)) {
    candidates.push({ cmd: exportedRuntime, source: "runtime venv" });
  }

  // Then ask runtime-manager directly when it can be loaded (Electron main).
  try {
    // Only check runtime in Electron context (where runtime-manager is available)
    // Use getRuntimeManager() so webpack doesn't see require(expression) and warn
    if (
      typeof require !== "undefined" &&
      process.versions &&
      process.versions.electron
    ) {
      const runtimeManager = getRuntimeManager();
      if (runtimeManager) {
        // Use getActivePythonPath() which checks bundled venv first, then runtime venv
        const activePythonPath = runtimeManager.getActivePythonPath();
        if (activePythonPath && fs.existsSync(activePythonPath)) {
          // Determine source based on path
          const bundledPath = runtimeManager.getBundledPythonPath();
          const source =
            bundledPath && activePythonPath === bundledPath
              ? "bundled venv"
              : "runtime venv";

          candidates.push({
            cmd: activePythonPath,
            source: source,
          });
          if (verboseLogging) {
            console.log(
              `[${context}] ✅ Found ${source} Python at: ${activePythonPath}`
            );
          }
        }
      }
    }
  } catch (err) {
    // Runtime manager might not be available in all contexts (e.g., Next.js API routes)
    // This is expected and safe to ignore
    if (verboseLogging) {
      console.log(
        `[${context}] Runtime manager not available (non-Electron context): ${err.message}`
      );
    }
  }

  // 1. Check preferred venv paths if provided - validate and return immediately if valid
  // This ensures preferred paths (like runtime Python) are used instead of falling back to system Python
  if (preferredVenvPath || preferredVenvPathWin) {
    bundledVenvAttempted = true;
    const preferredPath =
      platform === "win32" && preferredVenvPathWin
        ? preferredVenvPathWin
        : preferredVenvPath;

    if (preferredPath) {
      const resolvedPath = path.isAbsolute(preferredPath)
        ? preferredPath
        : path.resolve(process.cwd(), preferredPath);
      bundledVenvPath = resolvedPath;

      if (verboseLogging) {
        console.log(
          `[${context}] Checking preferred venv path: ${resolvedPath}`
        );
      }

      if (fs.existsSync(resolvedPath)) {
        // Validate preferred path immediately - if valid, use it without checking other candidates
        const validation = validatePythonVersion(resolvedPath);
        if (validation.valid) {
          const source = resolvedPath.includes("runtime")
            ? "runtime venv"
            : resolvedPath.includes("bundled")
            ? "bundled venv"
            : "venv";
          console.log(
            `[${context}] ✅ Using preferred Python ${validation.version} (${source}): ${resolvedPath}`
          );
          return {
            cmd: resolvedPath,
            source: source,
            version: validation.version,
            error: null,
            bundledVenvAttempted,
          };
        } else if (verboseLogging) {
          console.log(
            `[${context}] ❌ Preferred venv validation failed: ${validation.error}`
          );
        }
      } else if (verboseLogging) {
        console.log(
          `[${context}] ❌ Preferred venv not found: ${resolvedPath}`
        );
      }
    }
  }

  // 2. Platform-specific detection
  if (platform === "win32") {
    // Windows: Check common venv locations relative to current working directory
    const cwd = process.cwd();
    const commonVenvPaths = [
      path.join(cwd, "venv", "Scripts", "python.exe"),
      path.join(cwd, "backend", "venv", "Scripts", "python.exe"),
      path.join(cwd, "python", "venv", "Scripts", "python.exe"),
      path.join(cwd, "..", "backend", "venv", "Scripts", "python.exe"),
      path.join(cwd, "..", "python", "venv", "Scripts", "python.exe"),
    ];

    for (const venvPath of commonVenvPaths) {
      const resolvedPath = path.resolve(venvPath);
      if (fs.existsSync(resolvedPath)) {
        candidates.push({ cmd: resolvedPath, source: "venv" });
      }
    }

    // Check conda environments
    const condaBase = process.env.CONDA_PREFIX || process.env.CONDA_DEFAULT_ENV;
    if (condaBase) {
      const condaPython = path.join(condaBase, "python.exe");
      if (fs.existsSync(condaPython)) {
        candidates.push({ cmd: condaPython, source: "conda" });
      }
    }

    // System Python candidates (in order of preference)
    candidates.push({ cmd: "python", source: "system" });
    candidates.push({ cmd: "py", source: "system (py launcher)" });
    candidates.push({ cmd: "python3", source: "system" });
  } else {
    // Unix-like (macOS, Linux): Check common venv locations
    const cwd = process.cwd();
    const homeDir = os.homedir();
    const commonVenvPaths = [
      path.join(cwd, "venv", "bin", "python3"),
      path.join(cwd, "venv", "bin", "python"),
      path.join(cwd, "backend", "venv", "bin", "python3"),
      path.join(cwd, "python", "venv", "bin", "python3"),
      path.join(cwd, "..", "backend", "venv", "bin", "python3"),
      path.join(cwd, "..", "python", "venv", "bin", "python3"),
      path.join(homeDir, ".local", "venv", "bin", "python3"),
    ];

    for (const venvPath of commonVenvPaths) {
      const resolvedPath = path.resolve(venvPath);
      if (fs.existsSync(resolvedPath)) {
        candidates.push({ cmd: resolvedPath, source: "venv" });
      }
    }

    // Check conda environments
    const condaBase = process.env.CONDA_PREFIX || process.env.CONDA_DEFAULT_ENV;
    if (condaBase) {
      const condaPython = path.join(condaBase, "bin", "python3");
      if (fs.existsSync(condaPython)) {
        candidates.push({ cmd: condaPython, source: "conda" });
      }
      const condaPythonAlt = path.join(condaBase, "bin", "python");
      if (fs.existsSync(condaPythonAlt)) {
        candidates.push({ cmd: condaPythonAlt, source: "conda" });
      }
    }

    // System Python candidates (in order of preference)
    candidates.push({ cmd: "python3", source: "system" });
    candidates.push({ cmd: "python", source: "system" });

    // Linux: Check distribution-specific Python locations
    if (platform === "linux") {
      const linuxPythonPaths = [
        "/usr/bin/python3",
        "/usr/bin/python3.12",
        "/usr/bin/python3.11",
        "/usr/bin/python3.10",
        "/usr/bin/python3.9",
        "/usr/bin/python",
        "/usr/local/bin/python3",
        "/opt/python3/bin/python3", // Some distributions
      ];

      for (const pythonPath of linuxPythonPaths) {
        if (fs.existsSync(pythonPath)) {
          candidates.push({ cmd: pythonPath, source: "system (Linux)" });
        }
      }
    }

    // macOS: Check Homebrew Python
    if (platform === "darwin") {
      const brewPaths = [
        "/usr/local/bin/python3",
        "/opt/homebrew/bin/python3",
        "/usr/local/opt/python@3.11/bin/python3",
        "/usr/local/opt/python@3.10/bin/python3",
        "/usr/local/opt/python@3.9/bin/python3",
      ];
      for (const brewPath of brewPaths) {
        if (fs.existsSync(brewPath)) {
          candidates.push({ cmd: brewPath, source: "homebrew" });
        }
      }
    }
  }

  // Log all candidates being checked (only in verbose mode)
  if (verboseLogging) {
    console.log(
      `[${context}] Found ${candidates.length} Python candidate(s) to check:`
    );
    candidates.forEach((candidate, index) => {
      console.log(
        `[${context}]   ${index + 1}. ${candidate.source}: ${candidate.cmd}`
      );
    });
  }

  // Try each candidate
  for (const candidate of candidates) {
    if (verboseLogging) {
      console.log(
        `[${context}] Testing candidate: ${candidate.cmd} (${candidate.source})`
      );
    }
    const validation = validatePythonVersion(candidate.cmd);
    if (validation.valid) {
      // Always log successful selection (important info)
      console.log(
        `[${context}] ✅ Found Python ${validation.version} (${candidate.source}): ${candidate.cmd}`
      );
      return {
        cmd: candidate.cmd,
        source: candidate.source,
        version: validation.version,
        error: null,
        bundledVenvAttempted,
      };
    } else if (verboseLogging) {
      console.log(
        `[${context}] ❌ Candidate failed validation: ${validation.error}`
      );
    }
  }

  // Generate detailed error message
  let errorMessage = "No valid Python 3.8+ installation found.";

  // Check if runtime Python was attempted but failed
  try {
    if (
      typeof require !== "undefined" &&
      process.versions &&
      process.versions.electron
    ) {
      const runtimeManager = getRuntimeManager();
      if (runtimeManager) {
        const runtimeDir = runtimeManager.getRuntimeDir();
        errorMessage +=
        `\n\nPython runtime environment not set up.\n` +
        `Expected runtime location: ${runtimeDir}/venv/\n\n` +
        `The application should automatically set up Python on first launch.\n` +
        `If this error persists, please restart the application to trigger the bootstrap process.`;
      }
    }
  } catch (err) {
    // Runtime manager not available, continue with generic message
  }

  // Add platform-specific installation instructions
  if (platform === "darwin") {
    errorMessage +=
      "\n\nTo fix this:\n" +
      "1. Install Python 3.8+ from https://www.python.org/downloads/\n" +
      "2. Or use Homebrew: brew install python@3.11\n" +
      "3. Restart the application to trigger Python runtime setup";
  } else if (platform === "linux") {
    errorMessage +=
      "\n\nTo fix this:\n" +
      "1. Install Python 3.8+: sudo apt-get install python3.8 (Ubuntu/Debian)\n" +
      "2. Or: sudo yum install python3 (RHEL/CentOS)\n" +
      "3. Restart the application to trigger Python runtime setup";
  } else if (platform === "win32") {
    errorMessage +=
      "\n\nTo fix this:\n" +
      "1. Install Python 3.8+ from https://www.python.org/downloads/\n" +
      "2. Ensure 'Add Python to PATH' is checked during installation\n" +
      "3. Restart the application to trigger Python runtime setup";
  } else {
    errorMessage +=
      "\n\nPlease install Python 3.8+ and restart the application.";
  }

  console.log(`[${context}] ❌ Python detection failed: ${errorMessage}`);

  return {
    cmd: null,
    source: null,
    version: null,
    error: errorMessage,
    bundledVenvAttempted,
  };
}

/**
 * Check if required Python dependencies are installed
 * @param {string} pythonCmd - Python command to use
 * @param {Object} options - Optional context for logging
 * @param {boolean} options.isProduction - Whether running in production mode
 * @param {string} options.context - Context string for logging
 * @param {string} options.source - Source of Python (e.g., "bundled venv", "system")
 * @returns {Object} {available: boolean, missing: string[], error: string}
 */
function checkPythonDependencies(pythonCmd, options = {}) {
  const {
    isProduction = false,
    context = "Python Detection",
    source = "unknown",
  } = options;
  const requiredDeps = ["torch", "transformers", "peft"];
  const missing = [];

  // Ensure absolute path for Python command
  let absolutePythonCmd = pythonCmd;
  try {
    // If the path exists, resolve it to an absolute path
    if (fs.existsSync(pythonCmd)) {
      absolutePythonCmd = path.resolve(pythonCmd);
    } else if (!path.isAbsolute(pythonCmd)) {
      // If relative path doesn't exist, try to resolve it
      const cwd = process.cwd();
      const possiblePath = path.resolve(cwd, pythonCmd);
      if (fs.existsSync(possiblePath)) {
        absolutePythonCmd = possiblePath;
      }
    }
    // Always log the resolved path for debugging
    if (absolutePythonCmd !== pythonCmd) {
      console.log(`[${context}] Resolved Python path: ${pythonCmd} -> ${absolutePythonCmd}`);
    }
  } catch (e) {
    // If path resolution fails, use original command
    console.warn(
      `[${context}] Warning: Could not resolve Python path: ${e.message}`
    );
  }

  // Enable verbose logging only if DEBUG_PYTHON_DETECTION is set
  const verboseLogging = process.env.DEBUG_PYTHON_DETECTION === 'true';

  if (verboseLogging) {
    console.log(
      `[${context}] Checking Python dependencies for ${absolutePythonCmd} (${source})...`
    );
    console.log(
      `[${context}] Original command: ${pythonCmd}, Resolved: ${absolutePythonCmd}`
    );
  }

  for (const dep of requiredDeps) {
    try {
      // On Windows, use proper quoting and absolute paths
      if (process.platform === "win32") {
        // For Windows, use double quotes around the entire path
        const cmd = `"${absolutePythonCmd}" -c "import ${dep}"`;
        execSync(cmd, {
          encoding: "utf8",
          timeout: 10000,
          stdio: "pipe",
          shell: true,
        });
      } else {
        // For Unix-like systems, use single quotes for the Python path if it contains spaces
        const escapedCmd = absolutePythonCmd.includes(" ")
          ? `'${absolutePythonCmd}'`
          : absolutePythonCmd;
        execSync(`${escapedCmd} -c "import ${dep}"`, {
          encoding: "utf8",
          timeout: 10000,
          stdio: "pipe",
          shell: false,
        });
      }
      if (verboseLogging) {
        console.log(`[${context}] ✅ ${dep} is installed`);
      }
    } catch (error) {
      missing.push(dep);
      // Always log missing dependencies (important)
      console.log(`[${context}] ❌ ${dep} is missing`);
      // Always log error details to help diagnose issues
      if (error.message) {
        const errorMsg = error.message.substring(0, 500);
        console.log(`[${context}]   Error details: ${errorMsg}`);
      }
      if (error.stdout) {
        console.log(`[${context}]   stdout: ${error.stdout.substring(0, 200)}`);
      }
      if (error.stderr) {
        console.log(`[${context}]   stderr: ${error.stderr.substring(0, 200)}`);
      }
      // Log the Python command being used for debugging
      console.log(`[${context}]   Python command: ${absolutePythonCmd}`);
    }
  }

  if (missing.length > 0) {
    let errorMessage = `Missing required Python dependencies: ${missing.join(
      ", "
    )}`;

    if (isProduction && source === "bundled venv") {
      errorMessage +=
        "\n\nThis indicates a build issue. The bundled Python venv should have all dependencies installed.\n" +
        "Please report this issue to the developers.";
    } else {
      errorMessage +=
        "\n\nTo fix this:\n" +
        "1. Install missing packages: pip install " +
        missing.join(" ") +
        "\n" +
        "2. Or install from requirements.txt: pip install -r python/requirements.txt";
    }

    console.log(`[${context}] ❌ Dependency check failed: ${errorMessage}`);
    return {
      available: false,
      missing,
      error: errorMessage,
    };
  }

  if (verboseLogging) {
    console.log(`[${context}] ✅ All required dependencies are installed`);
  }
  return { available: true, missing: [], error: null };
}

module.exports = {
  findPythonExecutable,
  validatePythonVersion,
  checkPythonDependencies,
};
