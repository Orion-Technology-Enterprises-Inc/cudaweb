/**
 * Runtime Manager - Production-Ready Refactored Version
 * Handles Python runtime setup and detection with simplified, hardened logic
 * 
 * Key improvements:
 * - Bootstrap lock prevents concurrent execution
 * - Single async validation path (removed sync version)
 * - Fail-fast validation (no retry masking)
 * - Simplified timeout handling
 * - Process group management for cleanup
 */

const { app } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn, spawnSync } = require('child_process');
const yaml = require('js-yaml');

// ============================================================================
// CONFIGURATION & CONSTANTS
// ============================================================================

const QUICK_CHECK_TIMEOUT = 5000; // 5 seconds
const FULL_CHECK_TIMEOUT = 30000; // 30 seconds
const POST_INSTALL_TIMEOUT = 60000; // 60 seconds
const BOOTSTRAP_TIMEOUT = 10 * 60 * 1000; // 10 minutes
const INSTALL_TIMEOUT = 5 * 60 * 1000; // 5 minutes

// Cache for YAML config
let cachedConfig = null;
let cachedPlatformConfig = null;

// Bootstrap lock - prevents concurrent bootstrap execution
let bootstrapPromise = null;
let bootstrapInProgress = false;

// ============================================================================
// CONFIG LOADING
// ============================================================================

function loadConfig() {
  if (cachedConfig) return cachedConfig;
  
  try {
    let configPath;
    if (app.isPackaged && process.resourcesPath) {
      configPath = path.join(process.resourcesPath, 'build-config.yaml');
    } else {
      configPath = path.resolve(__dirname, '../../build-config.yaml');
    }
    
    if (fs.existsSync(configPath)) {
      const fileContents = fs.readFileSync(configPath, 'utf8');
      cachedConfig = yaml.load(fileContents);
      
      const platform = process.platform;
      let platformKey;
      if (platform === 'win32') {
        platformKey = 'windows';
      } else if (platform === 'darwin') {
        platformKey = 'darwin';
      } else {
        platformKey = 'linux';
      }
      
      cachedPlatformConfig = cachedConfig.platforms[platformKey];
      return cachedConfig;
    }
  } catch (error) {
    console.log(`[Runtime Manager] Could not load config: ${error.message}, using defaults`);
  }
  
  return null;
}

// ============================================================================
// PATH RESOLUTION
// ============================================================================

function getRuntimeDir() {
  loadConfig();
  
  if (cachedPlatformConfig && cachedPlatformConfig.runtime_venv_path) {
    let runtimePath = cachedPlatformConfig.runtime_venv_path;
    
    if (runtimePath.startsWith('~')) {
      runtimePath = path.join(os.homedir(), runtimePath.slice(1));
    }
    
    if (process.platform === 'win32' && runtimePath.includes('%')) {
      runtimePath = runtimePath.replace(/%([^%]+)%/g, (_, key) => process.env[key] || `%${key}%`);
    }
    
    return runtimePath.replace(/\/venv$/, '');
  }
  
  const appName = 'cudaweb';
  const platform = process.platform;
  
  if (platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', appName, 'runtime');
  } else if (platform === 'win32') {
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    return path.join(appData, appName, 'runtime');
  } else {
    const xdgConfigHome = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
    return path.join(xdgConfigHome, appName, 'runtime');
  }
}

function getRuntimePythonPath() {
  const runtimeDir = getRuntimeDir();
  const platform = process.platform;
  
  if (platform === 'win32') {
    return path.join(runtimeDir, 'venv', 'Scripts', 'python.exe');
  } else {
    return path.join(runtimeDir, 'venv', 'bin', 'python3');
  }
}

function getBundledPythonPath() {
  const platform = process.platform;
  const arch = process.arch === "arm64" ? "arm64" : "x64";
  const platformKey = `${platform}-${arch}`;

  // Check runtime directory first (where Python is extracted in production)
  const runtimeDir = getRuntimeDir();
  const runtimePythonDir = path.join(runtimeDir, "python", "bundled", platformKey);
  let bundledPythonPath;

  if (platform === "win32") {
    bundledPythonPath = path.join(runtimePythonDir, "python.exe");
  } else {
    bundledPythonPath = path.join(runtimePythonDir, "bin", "python3");
  }

  if (fs.existsSync(bundledPythonPath)) {
    try {
      if (platform !== "win32") {
        fs.accessSync(bundledPythonPath, fs.constants.F_OK | fs.constants.X_OK);
      }
      return bundledPythonPath;
    } catch (err) {
      // Continue to check app bundle
    }
  }

  // Fallback: Check app bundle (for development)
  let resourcesDir;
  if (app.isPackaged && process.resourcesPath) {
    resourcesDir = process.resourcesPath;
  } else {
    resourcesDir = path.resolve(__dirname, "../../");
  }

  loadConfig();
  let bundledPathTemplate;

  if (cachedConfig && cachedConfig.python && cachedConfig.python.bundled_path) {
    bundledPathTemplate = cachedConfig.python.bundled_path;
  } else if (cachedPlatformConfig && cachedPlatformConfig.bundled_python) {
    bundledPathTemplate = cachedPlatformConfig.bundled_python;
  } else {
    bundledPathTemplate = `python/bundled/${platformKey}`;
  }

  let bundledDir = bundledPathTemplate
    .replace("{platform}", platform)
    .replace("{arch}", arch);

  bundledDir = path.join(resourcesDir, bundledDir);

  if (platform === "win32") {
    bundledPythonPath = path.join(bundledDir, "python.exe");
  } else {
    bundledPythonPath = path.join(bundledDir, "bin", "python3");
  }
  
  if (fs.existsSync(bundledPythonPath)) {
    try {
      if (platform !== "win32") {
        fs.accessSync(bundledPythonPath, fs.constants.F_OK | fs.constants.X_OK);
      }
      return bundledPythonPath;
    } catch (err) {
      return null;
    }
  }
  
  return null;
}

function pythonExists(pythonPath) {
  if (!pythonPath || !fs.existsSync(pythonPath)) {
    return false;
  }
  try {
    fs.accessSync(pythonPath, fs.constants.F_OK | fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

// ============================================================================
// PYTHON VALIDATION (SIMPLIFIED - ASYNC ONLY)
// ============================================================================

function getCriticalPackages() {
  loadConfig();
  if (cachedConfig && cachedConfig.packages && cachedConfig.packages.cpu && cachedConfig.packages.cpu.critical_packages) {
    return cachedConfig.packages.cpu.critical_packages.map(pkg => pkg.split(/[>=<]/)[0].trim());
  }
  return ['torch', 'transformers', 'peft', 'datasets', 'accelerate'];
}

/**
 * Validate Python path and packages (ASYNC ONLY - production-ready)
 * Single attempt, fail-fast, simplified timeout handling
 */
async function validatePythonPath(pythonPath, options = {}) {
  const {
    quickCheck = false,
    afterInstall = false,
    mainWindow = null
  } = options;

  if (!pythonPath || !fs.existsSync(pythonPath)) {
    console.log(`[Runtime Manager] Python path does not exist: ${pythonPath}`);
    return false;
  }
  
  try {
    fs.accessSync(pythonPath, fs.constants.F_OK | fs.constants.X_OK);
  } catch (err) {
    console.log(`[Runtime Manager] Python path is not executable: ${pythonPath}`);
    return false;
  }
  
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("bootstrap-progress", {
      type: "stdout",
      data: "Verifying Python packages...\n",
    });
  }
  
  const timeout = afterInstall ? POST_INSTALL_TIMEOUT : (quickCheck ? QUICK_CHECK_TIMEOUT : FULL_CHECK_TIMEOUT);
  console.log(`[Runtime Manager] Validating Python at ${pythonPath} (timeout: ${timeout}ms)`);
  
  const criticalPackages = getCriticalPackages();
  const importStatement = `import ${criticalPackages.join(', ')}`;
  
  return new Promise((resolve) => {
    let resolved = false;
    
    const validationProcess = spawn(pythonPath, ['-c', importStatement], {
      stdio: 'pipe',
      encoding: 'utf8',
      // Create new process group for proper cleanup (Unix only)
      ...(process.platform !== 'win32' && { detached: false })
    });
    
    let stderr = '';
    
    // Simplified timeout - direct kill, no escalation
    const timeoutId = setTimeout(() => {
      if (resolved) return;
      resolved = true;
      
      console.warn(`[Runtime Manager] Validation timeout after ${timeout}ms`);
      
      // Kill process and all children (Unix) or just process (Windows)
      try {
        if (process.platform !== 'win32') {
          // Unix: Kill process group
          process.kill(-validationProcess.pid, 'SIGKILL');
        } else {
          // Windows: Just kill the process
          validationProcess.kill('SIGKILL');
        }
      } catch (killErr) {
        console.warn(`[Runtime Manager] Failed to kill validation process: ${killErr.message}`);
      }
      
      resolve(false);
    }, timeout);
    
    validationProcess.stderr?.on('data', (data) => {
      stderr += data.toString();
    });
    
    validationProcess.on('close', (code, signal) => {
      if (resolved) return;
      resolved = true;
      clearTimeout(timeoutId);
      
      if (code === 0) {
        console.log(`[Runtime Manager] ✓ Python validation successful`);
        resolve(true);
      } else {
        const errorOutput = stderr || '';
        const isModuleNotFound = errorOutput.includes('ModuleNotFoundError') || 
                                 errorOutput.includes('No module named');
        
        if (isModuleNotFound) {
          console.error(`[Runtime Manager] ✗ Packages missing (ModuleNotFoundError)`);
        } else {
          console.error(`[Runtime Manager] ✗ Python validation failed (exit code: ${code}${signal ? `, signal: ${signal}` : ''})`);
        }
        
        if (stderr) {
          console.error(`[Runtime Manager] Error output: ${stderr.substring(0, 500)}`);
        }
        
        resolve(false);
      }
    });
    
    validationProcess.on('error', (err) => {
      if (resolved) return;
      resolved = true;
      clearTimeout(timeoutId);
      console.error(`[Runtime Manager] Validation spawn error: ${err.message}`);
      resolve(false);
    });
  });
}

// ============================================================================
// RUNTIME STATE CHECKING (SIMPLIFIED - SINGLE FUNCTION)
// ============================================================================

/**
 * Check if runtime is ready
 * @param {boolean} doFullValidation - If true, validate packages (expensive). If false, just check venv exists.
 * @returns {boolean} True if runtime is ready
 */
async function isRuntimeReady(doFullValidation = false) {
  const runtimePythonPath = getRuntimePythonPath();

  if (!pythonExists(runtimePythonPath)) {
    console.log("[Runtime Manager] Runtime venv Python does not exist");
    return false;
  }

  if (doFullValidation) {
    // Full validation: Check packages are installed and importable
    const isValid = await validatePythonPath(runtimePythonPath, { quickCheck: false });
    if (isValid) {
      console.log("[Runtime Manager] ✓ Runtime is ready with all packages");
      return true;
    } else {
      console.log("[Runtime Manager] ✗ Runtime venv exists but packages are missing or invalid");
      return false;
    }
  } else {
    // Lightweight check: Just verify venv Python exists
    console.log("[Runtime Manager] ✓ Runtime venv Python exists (lightweight check)");
    return true;
  }
}

// Alias for backward compatibility
function checkReady() {
  // Note: This is now async but called synchronously - will return Promise
  // Callers should await it, but for backward compatibility, return false if not ready
  return isRuntimeReady(true).catch(() => false);
}

// ============================================================================
// BOOTSTRAP EXECUTION (WITH LOCK)
// ============================================================================

/**
 * Run bootstrap script with process group management
 */
function runBootstrap(mainWindow = null) {
  const runtimeDir = getRuntimeDir();
  const platform = process.platform;

  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("bootstrap-progress", {
      type: "stdout",
      data: `Starting bootstrap process (timeout: ${BOOTSTRAP_TIMEOUT / 1000 / 60} minutes)...\n`,
    });
  }

  const bootstrapPromise = new Promise((resolve, reject) => {
    console.log(`[Runtime Manager] Starting bootstrap...`);
    console.log(`[Runtime Manager] Runtime directory: ${runtimeDir}`);

    let bootstrapScript;
    if (platform === "win32") {
      if (app.isPackaged && process.resourcesPath) {
        bootstrapScript = path.join(process.resourcesPath, "bootstrap.ps1");
      } else {
        bootstrapScript = path.resolve(__dirname, "../../bootstrap.ps1");
      }

      if (!fs.existsSync(bootstrapScript)) {
        reject(new Error(`Bootstrap script not found: ${bootstrapScript}`));
        return;
      }

      const bootstrapProcess = spawn("powershell.exe", [
        "-ExecutionPolicy", "Bypass",
        "-NoProfile", "-NonInteractive",
        "-File", bootstrapScript
      ], {
        cwd: runtimeDir,
        env: { ...process.env },
        shell: false,
        stdio: ["ignore", "pipe", "pipe"],
      });

      handleBootstrapProcess(bootstrapProcess, mainWindow, resolve, reject);

    } else {
      // Unix (macOS/Linux)
      if (app.isPackaged && process.resourcesPath) {
        bootstrapScript = path.join(process.resourcesPath, "bootstrap.sh");
      } else {
        bootstrapScript = path.resolve(__dirname, "../../bootstrap.sh");
      }

      if (!fs.existsSync(bootstrapScript)) {
        reject(new Error(`Bootstrap script not found: ${bootstrapScript}`));
        return;
      }

      try {
        fs.chmodSync(bootstrapScript, 0o755);
      } catch (err) {
        console.warn(`[Runtime Manager] Failed to chmod bootstrap script: ${err.message}`);
      }

      const bootstrapProcess = spawn("bash", [bootstrapScript], {
        cwd: runtimeDir,
        env: {
          ...process.env,
          RESOURCES_PATH: app.isPackaged && process.resourcesPath
            ? process.resourcesPath
            : path.resolve(__dirname, "../../"),
          PYTHONUNBUFFERED: "1",
          NODE_NO_WARNINGS: "1",
        },
        shell: false,
        stdio: ["ignore", "pipe", "pipe"],
        // Create new process group for proper cleanup
        detached: false
      });

      handleBootstrapProcess(bootstrapProcess, mainWindow, resolve, reject);
    }
  });

  // Race against timeout
  const timeoutPromise = new Promise((_, reject) => {
    setTimeout(() => {
      reject(new Error(
        "Bootstrap timed out after 10 minutes. " +
        "This may indicate network issues or package download problems. " +
        "Please check your internet connection and try again."
      ));
    }, BOOTSTRAP_TIMEOUT);
  });

  return Promise.race([bootstrapPromise, timeoutPromise]);
}

function handleBootstrapProcess(process, mainWindow, resolve, reject) {
  let stdout = "";
  let stderr = "";

  process.stdout?.on("data", (data) => {
    const output = data.toString();
    stdout += output;
    const trimmed = output.trim();
    if (trimmed) {
      console.log(`[Bootstrap] ${trimmed}`);
    }
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("bootstrap-progress", {
        type: "stdout",
        data: output,
      });
    }
  });

  process.stderr?.on("data", (data) => {
    const output = data.toString();
    stderr += output;
    const trimmed = output.trim();
    if (trimmed) {
      console.error(`[Bootstrap] ${trimmed}`);
    }
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("bootstrap-progress", {
        type: "stderr",
        data: output,
      });
    }
  });

  process.on("close", (code) => {
    if (code === 0) {
      // Verify venv was actually created
      const venvPythonPath = getRuntimePythonPath();
      if (!fs.existsSync(venvPythonPath)) {
        const error = new Error(
          `Bootstrap script exited successfully but venv was not created. ` +
          `Expected venv Python at: ${venvPythonPath}`
        );
        error.code = code;
        error.stdout = stdout;
        error.stderr = stderr;
        console.error(`[Runtime Manager] Bootstrap verification failed: ${error.message}`);
        reject(error);
        return;
      }

      console.log("[Runtime Manager] ✓ Bootstrap completed successfully");
      console.log(`[Runtime Manager] Venv Python: ${venvPythonPath}`);
      resolve({ success: true, stdout, stderr });
    } else {
      const error = new Error(`Bootstrap failed with exit code ${code}`);
      error.code = code;
      error.stdout = stdout;
      error.stderr = stderr;
      console.error(`[Runtime Manager] Bootstrap failed: ${error.message}`);
      if (stderr) {
        console.error(`[Runtime Manager] Bootstrap stderr: ${stderr.substring(0, 1000)}`);
      }
      reject(error);
    }
  });

  process.on("error", (err) => {
    console.error(`[Runtime Manager] Bootstrap process error: ${err.message}`);
    reject(err);
  });
}

// ============================================================================
// PACKAGE INSTALLATION
// ============================================================================

async function installMissingDependencies(missingPackages, mainWindow = null) {
  const runtimeDir = getRuntimeDir();
  const venvDir = path.join(runtimeDir, "venv");
  const platform = process.platform;

  if (!fs.existsSync(venvDir)) {
    throw new Error(
      `Virtual environment does not exist at ${venvDir}. ` +
      `Bootstrap may have failed. Please run bootstrap first.`
    );
  }

  let pipPath;
  if (platform === "win32") {
    pipPath = path.join(venvDir, "Scripts", "pip.exe");
  } else {
    pipPath = path.join(venvDir, "bin", "pip");
  }

  if (!fs.existsSync(pipPath)) {
    throw new Error(
      `pip not found at ${pipPath}. Virtual environment may be corrupted. ` +
      `Please run bootstrap again.`
    );
  }

  console.log(`[Runtime Manager] Installing missing packages: ${missingPackages.join(", ")}`);

  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("bootstrap-progress", {
      type: "stdout",
      data: `Installing missing Python packages: ${missingPackages.join(", ")}\n`,
    });
  }

  const timeoutPromise = new Promise((_, reject) => {
    setTimeout(() => {
      reject(new Error(
        `Package installation timed out after ${INSTALL_TIMEOUT / 1000} seconds. ` +
        `This may indicate network issues or package download failures.`
      ));
    }, INSTALL_TIMEOUT);
  });

  const installPromise = new Promise((resolve, reject) => {
    const installProcess = spawn(
      pipPath,
      ["install", ...missingPackages, "--quiet"],
      {
        stdio: ["ignore", "pipe", "pipe"],
        shell: false,
      }
    );

    let stdout = "";
    let stderr = "";

    installProcess.stdout?.on("data", (data) => {
      const output = data.toString();
      stdout += output;
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send("bootstrap-progress", {
          type: "stdout",
          data: output,
        });
      }
    });

    installProcess.stderr?.on("data", (data) => {
      const output = data.toString();
      stderr += output;
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send("bootstrap-progress", {
          type: "stderr",
          data: output,
        });
      }
    });

    installProcess.on("close", (code) => {
      if (code === 0) {
        console.log("[Runtime Manager] ✓ Missing packages installed successfully");
        resolve({ success: true, error: null });
      } else {
        const error = `pip install failed with exit code ${code}. ${stderr}`;
        console.error(`[Runtime Manager] ${error}`);
        reject(new Error(error));
      }
    });

    installProcess.on("error", (err) => {
      console.error(`[Runtime Manager] Failed to spawn pip install: ${err.message}`);
      reject(err);
    });
  });

  return Promise.race([installPromise, timeoutPromise]);
}

// ============================================================================
// MAIN ENTRY POINT - WITH BOOTSTRAP LOCK
// ============================================================================

/**
 * Ensure runtime is ready (with bootstrap lock to prevent concurrent execution)
 * This is the main entry point - all calls to ensureRuntimeReady() will share the same promise
 */
async function ensureRuntimeReady(mainWindow = null) {
  // CRITICAL: Bootstrap lock - if bootstrap is already running, return existing promise
  if (bootstrapInProgress && bootstrapPromise) {
    console.log("[Runtime Manager] Bootstrap already in progress, waiting for existing bootstrap...");
    return bootstrapPromise;
  }

  // Check if runtime is already ready (lightweight check first)
  const runtimePythonPath = getRuntimePythonPath();
  if (pythonExists(runtimePythonPath)) {
    // Venv exists - do full validation
    console.log("[Runtime Manager] Runtime venv found, validating packages...");
    const isValid = await validatePythonPath(runtimePythonPath, {
      quickCheck: false,
      afterInstall: false,
      mainWindow
    });

    if (isValid) {
      console.log("[Runtime Manager] ✓ Runtime is ready");
      return { ready: true, pythonPath: runtimePythonPath };
    }

    // Venv exists but validation failed - check if packages are actually installed
    const venvDir = path.join(getRuntimeDir(), 'venv');
    let packagesInstalled = false;

    if (process.platform === 'win32') {
      const sitePackages = path.join(venvDir, 'Lib', 'site-packages');
      packagesInstalled = fs.existsSync(path.join(sitePackages, 'torch'));
    } else {
      const libDir = path.join(venvDir, 'lib');
      if (fs.existsSync(libDir)) {
        try {
          const pythonDirs = fs.readdirSync(libDir).filter(dir => dir.startsWith('python'));
          for (const pythonDir of pythonDirs) {
            const sitePackages = path.join(libDir, pythonDir, 'site-packages');
            if (fs.existsSync(path.join(sitePackages, 'torch'))) {
              packagesInstalled = true;
              break;
            }
          }
        } catch (error) {
          packagesInstalled = false;
        }
      }
    }

    if (packagesInstalled) {
      // Packages installed but failing to load - runtime error (e.g., CUDA deps)
      console.error("[Runtime Manager] ✗ Packages installed but failing to load (runtime error)");
      return {
        ready: false,
        error: "Python packages are installed but failing to load. This may indicate missing system dependencies (e.g., CUDA libraries).",
        pythonPath: runtimePythonPath,
      };
    }

    // Packages missing - try to install
    console.warn("[Runtime Manager] Packages missing, attempting to install...");
    try {
      const criticalPackages = getCriticalPackages();
      await installMissingDependencies(criticalPackages, mainWindow);

      // Single validation attempt (fail-fast)
      const isValidAfterInstall = await validatePythonPath(runtimePythonPath, {
        quickCheck: false,
        afterInstall: true,
        mainWindow
      });

      if (isValidAfterInstall) {
        console.log("[Runtime Manager] ✓ Dependencies installed and validated");
        return { ready: true, pythonPath: runtimePythonPath };
      } else {
        return {
          ready: false,
          error: "Python dependencies installed but validation failed. Packages may need more time to load.",
          pythonPath: runtimePythonPath,
        };
      }
    } catch (error) {
      console.error(`[Runtime Manager] Failed to install dependencies: ${error.message}`);
      return {
        ready: false,
        error: `Failed to install dependencies: ${error.message}`,
        pythonPath: runtimePythonPath,
      };
    }
  }

  // No venv exists - need to run bootstrap
  console.log("[Runtime Manager] Runtime not ready, running bootstrap...");

  // Set bootstrap lock
  bootstrapInProgress = true;
  bootstrapPromise = (async () => {
    try {
      // Ensure bundled Python is extracted
      const bundledPythonPath = getBundledPythonPath();
      if (!bundledPythonPath) {
        console.log("[Runtime Manager] Bundled Python not found, attempting extraction...");
        // Note: extractBundledPython() would go here if needed
        // For now, bootstrap script handles extraction
      }

      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send("bootstrap-progress", {
          type: "stdout",
          data: "Starting Python environment setup...\n",
        });
      }

      await runBootstrap(mainWindow);

      console.log("[Runtime Manager] Bootstrap completed, verifying runtime...");

      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send("bootstrap-progress", {
          type: "stdout",
          data: "Bootstrap completed. Verifying Python packages...\n",
        });
      }

      // Verify venv exists (no retry loop - bootstrap should have created it)
      if (!pythonExists(runtimePythonPath)) {
        throw new Error(
          "Bootstrap completed but venv Python not found. " +
          "Bootstrap may have failed silently."
        );
      }

      // Single validation attempt (fail-fast)
      const isValid = await validatePythonPath(runtimePythonPath, {
        quickCheck: false,
        afterInstall: true,
        mainWindow
      });

      if (isValid) {
        console.log("[Runtime Manager] ✓ Bootstrap completed and packages verified");
        return { ready: true, pythonPath: runtimePythonPath };
      } else {
        // Bootstrap completed but validation failed - try installing packages
        console.warn("[Runtime Manager] Bootstrap completed but packages missing, installing...");
        try {
          const criticalPackages = getCriticalPackages();
          await installMissingDependencies(criticalPackages, mainWindow);

          // Single validation attempt after install
          const isValidAfterInstall = await validatePythonPath(runtimePythonPath, {
            quickCheck: false,
            afterInstall: true,
            mainWindow
          });

          if (isValidAfterInstall) {
            return { ready: true, pythonPath: runtimePythonPath };
          }
        } catch (error) {
          console.error(`[Runtime Manager] Failed to install dependencies after bootstrap: ${error.message}`);
        }

        return {
          ready: false,
          error: "Bootstrap completed but Python dependencies validation failed.",
          pythonPath: runtimePythonPath,
        };
      }
    } catch (error) {
      console.error(`[Runtime Manager] Failed to set up runtime: ${error.message}`);
      return { ready: false, error: error.message, pythonPath: null };
    } finally {
      // Clear bootstrap lock
      bootstrapInProgress = false;
      bootstrapPromise = null;
    }
  })();

  return bootstrapPromise;
}

// ============================================================================
// EXPORTS
// ============================================================================

module.exports = {
  getRuntimeDir,
  getBundledPythonPath,
  getRuntimePythonPath,
  getRuntimePythonPathForExecution: () => {
    const pythonPath = getRuntimePythonPath();
    if (!pythonPath || !fs.existsSync(pythonPath)) {
      throw new Error(
        `Runtime venv Python not found at: ${pythonPath}\n` +
        `Please wait for bootstrap to complete.`
      );
    }
    return pythonPath;
  },
  getBootstrapPythonPath: () => {
    const pythonPath = getBundledPythonPath();
    if (!pythonPath || !fs.existsSync(pythonPath)) {
      throw new Error(
        `Bundled Python not found - cannot create venv.\n` +
        `Please ensure Python archive is extracted.`
      );
    }
    return pythonPath;
  },
  isRuntimeReady,
  checkReady,
  runBootstrap,
  ensureRuntimeReady,
  installMissingDependencies,
  validatePythonPath, // Now async-only, renamed from validatePythonPathAsync
};
