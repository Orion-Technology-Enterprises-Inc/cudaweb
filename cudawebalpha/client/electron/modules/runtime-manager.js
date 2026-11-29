/**
 * Runtime Manager - Simplified Production Version
 * Handles Python runtime setup and detection with simplified, hardened logic
 * 
 * Key improvements:
 * - In-memory promise sharing prevents concurrent bootstrap (simplified from file locks)
 * - Single validation path (isVenvReady helper)
 * - Simplified ensureRuntimeReady (5 steps instead of 13)
 * - Fail-fast validation (no retry masking)
 * - Process group management for cleanup
 */

const { app } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn, spawnSync } = require('child_process');
const yaml = require('js-yaml');
const { killProcess, isProcessRunning } = require('../../lib/utils/process-utils');

// ============================================================================
// CONFIGURATION & CONSTANTS
// ============================================================================

// Validation imports torch, and a first cold import of torch+cu130 pulls
// several hundred MB of CUDA DLLs off disk. On a laptop that regularly takes
// over a minute. The old 30s full check killed it every time on first run,
// reported the venv as invalid, and sent the app into a wipe-and-reinstall
// loop that could never terminate, because the install was never the problem.
const QUICK_CHECK_TIMEOUT = 15000; // 15 seconds - warm import only
const FULL_CHECK_TIMEOUT = 180000; // 3 minutes - cold import of torch
const POST_INSTALL_TIMEOUT = 300000; // 5 minutes - coldest case, right after pip
// How long bootstrap may go with NO output before we conclude it is wedged.
//
// This used to be a flat 10-minute cap on the whole run, which is far less
// than the work takes: the CUDA package set is roughly 3GB and the torch
// wheel alone is 1.9GB, so on any ordinary connection the download was still
// in progress when the timer fired. The process was killed mid-install and
// exited with 0xC000013A (STATUS_CONTROL_C_EXIT) - which surfaced as
// "pip install failed with exit code 3221225786" and looked like a pip bug
// rather than a deadline we set ourselves.
//
// Idle time is the right thing to measure. A download that is slow but moving
// keeps producing output and is left alone however long it takes; a process
// that has genuinely hung produces nothing and is still killed promptly.
const BOOTSTRAP_IDLE_TIMEOUT = 15 * 60 * 1000; // 15 minutes with no output

// A hard ceiling, so a process that chatters forever cannot run indefinitely.
// Generous on purpose: it should only ever be hit by something pathological.
const BOOTSTRAP_TIMEOUT = 3 * 60 * 60 * 1000; // 3 hours
const INSTALL_TIMEOUT = 5 * 60 * 1000; // 5 minutes
const PYTHON_VERIFICATION_TIMEOUT = 10000; // 10 seconds
const FORCE_KILL_DELAY = 5000; // 5 seconds
const CLEANUP_FORCE_KILL_DELAY = 3000; // 3 seconds

// Cache for YAML config
let cachedConfig = null;
let cachedPlatformConfig = null;

// Bootstrap lock - prevents concurrent bootstrap execution (in-memory promise sharing)
let bootstrapPromise = null;
let activeBootstrapProcess = null; // Track bootstrap process for cleanup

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
      const fileContents = fs.readFileSync(configPath, "utf8");
      cachedConfig = yaml.load(fileContents);

      const platform = process.platform;
      let platformKey;
      if (platform === "win32") {
        platformKey = "windows";
      } else if (platform === "darwin") {
        platformKey = "darwin";
      } else {
        platformKey = "linux";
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

    if (runtimePath.startsWith("~")) {
      runtimePath = path.join(os.homedir(), runtimePath.slice(1));
    }

    if (process.platform === "win32" && runtimePath.includes("%")) {
      runtimePath = runtimePath.replace(
        /%([^%]+)%/g,
        (_, key) => process.env[key] || `%${key}%`,
      );
    }

    // Both separators. This matched only a FORWARD slash, so on Windows -
    // where the configured path ends in \venv - the suffix was never
    // stripped. runtimeDir came back still ending in venv, was exported as
    // CUDAWEB_RUNTIME_DIR, and bootstrap-core appended "venv" to it again,
    // building the environment one level too deep at runtime\venv\venv.
    return runtimePath.replace(/[/\\]venv$/, "");
  }

  const appName = "cudaweb";
  const platform = process.platform;

  if (platform === "darwin") {
    return path.join(
      os.homedir(),
      "Library",
      "Application Support",
      appName,
      "runtime",
    );
  } else if (platform === "win32") {
    const appData =
      process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming");
    return path.join(appData, appName, "runtime");
  } else {
    const xdgConfigHome =
      process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config");
    return path.join(xdgConfigHome, appName, "runtime");
  }
}

function getRuntimePythonPath() {
  const runtimeDir = getRuntimeDir();
  loadConfig();

  // Use config-driven paths if available
  if (cachedPlatformConfig && cachedPlatformConfig.venv_bin_dir) {
    const binDir = cachedPlatformConfig.venv_bin_dir;
    const pythonName = process.platform === "win32" ? "python.exe" : "python3";
    return path.normalize(path.join(runtimeDir, "venv", binDir, pythonName));
  }

  // Fallback with proper normalization
  const platform = process.platform;
  const defaultBinDir = platform === "win32" ? "Scripts" : "bin";
  const pythonName = platform === "win32" ? "python.exe" : "python3";
  return path.normalize(
    path.join(runtimeDir, "venv", defaultBinDir, pythonName),
  );
}

/**
 * Get Electron's bundled Node.js binary path
 * Returns null if not found (will fall back to system Node.js in bootstrap scripts)
 * IMPORTANT: This must return the Node.js binary, NOT process.execPath (which is the Electron executable)
 * Works in both development and production modes
 */
function getElectronNodePath() {
  const platform = process.platform;
  let nodePath = null;

  if (app.isPackaged) {
    // Production mode: Node.js is bundled with the Electron app
    const execPath = process.execPath;

    if (platform === "darwin") {
      // macOS: Node.js is in Electron Framework.framework/Resources/node
      // process.execPath = /Applications/cudaweb.app/Contents/MacOS/cudaweb
      // Node.js = /Applications/cudaweb.app/Contents/Frameworks/Electron Framework.framework/Resources/node
      const appBundlePath = path.dirname(path.dirname(path.dirname(execPath)));
      const possiblePaths = [
        path.join(
          appBundlePath,
          "Contents",
          "Frameworks",
          "Electron Framework.framework",
          "Resources",
          "node",
        ),
        path.join(appBundlePath, "Contents", "Frameworks", "Electron Framework.framework", "Versions", "Current", "Resources", "node"),
      ];
      for (const candidate of possiblePaths) {
        if (fs.existsSync(candidate)) {
          try {
            fs.accessSync(candidate, fs.constants.F_OK | fs.constants.X_OK);
            nodePath = candidate;
            break;
          } catch (err) {
            // Continue to next path
          }
        }
      }
    } else if (platform === "win32") {
      // Windows: Node.js is typically in the same directory as the executable
      // process.execPath = C:\Program Files\cudaweb\cudaweb.exe
      // Node.js = C:\Program Files\cudaweb\resources\app.asar.unpacked\node or similar
      const appDir = path.dirname(execPath);

      // Try common locations
      const possiblePaths = [
        path.join(appDir, "resources", "node.exe"),
        path.join(appDir, "node.exe"),
        // Sometimes it's in a subdirectory
        path.join(path.dirname(appDir), "resources", "node.exe"),
      ];

      for (const possiblePath of possiblePaths) {
        if (fs.existsSync(possiblePath)) {
          nodePath = possiblePath;
          break;
        }
      }
    } else {
      // Linux: Similar to macOS but different structure
      const appDir = path.dirname(execPath);
      const possiblePaths = [
        path.join(appDir, "resources", "node"),
        path.join(appDir, "node"),
        path.join(path.dirname(appDir), "resources", "node"),
      ];

      for (const possiblePath of possiblePaths) {
        if (fs.existsSync(possiblePath)) {
          try {
            fs.accessSync(possiblePath, fs.constants.F_OK | fs.constants.X_OK);
            nodePath = possiblePath;
            break;
          } catch (err) {
            // Continue to next path
          }
        }
      }
    }
  } else {
    // Development mode: Find Electron in node_modules
    const projectRoot = path.resolve(__dirname, "../../");
    const nodeModulesPath = path.join(projectRoot, "node_modules");

    // Try to find Electron in pnpm store first
    const pnpmStorePath = path.join(nodeModulesPath, ".pnpm");
    let electronDistPath = null;

    if (fs.existsSync(pnpmStorePath)) {
      try {
        const entries = fs.readdirSync(pnpmStorePath);
        const electronEntries = entries.filter((entry) =>
          entry.startsWith("electron@"),
        );

        if (electronEntries.length > 0) {
          // Try each electron entry (prefer latest version if multiple)
          for (const electronEntry of electronEntries) {
            const electronPath = path.join(
              pnpmStorePath,
              electronEntry,
              "node_modules",
              "electron",
            );

            if (fs.existsSync(electronPath)) {
              electronDistPath = path.join(electronPath, "dist");
              break;
            }
          }
        }
      } catch (error) {
        console.warn(
          `[Runtime Manager] Error reading pnpm store: ${error.message}`,
        );
      }
    }

    // Fallback: try node_modules/electron (if hoisted)
    if (!electronDistPath) {
      const electronPath = path.join(nodeModulesPath, "electron");
      if (fs.existsSync(electronPath)) {
        electronDistPath = path.join(electronPath, "dist");
      }
    }

    if (electronDistPath && fs.existsSync(electronDistPath)) {
      if (platform === "darwin") {
        // macOS dev: node_modules/electron/dist/Electron.app/Contents/Frameworks/Electron Framework.framework/Resources/node
        nodePath = path.join(
          electronDistPath,
          "Electron.app",
          "Contents",
          "Frameworks",
          "Electron Framework.framework",
          "Resources",
          "node",
        );
      } else if (platform === "win32") {
        // Windows dev: node_modules/electron/dist/node.exe
        nodePath = path.join(electronDistPath, "node.exe");
      } else {
        // Linux dev: node_modules/electron/dist/node
        nodePath = path.join(electronDistPath, "node");
      }
    }
  }

  // Verify the path exists and is executable (if found)
  if (nodePath && fs.existsSync(nodePath)) {
    try {
      if (platform !== "win32") {
        fs.accessSync(nodePath, fs.constants.F_OK | fs.constants.X_OK);
      }
      console.log(`[Runtime Manager] Found Electron Node.js at: ${nodePath}`);
      return nodePath;
    } catch (err) {
      console.warn(
        `[Runtime Manager] Electron Node.js path found but not executable: ${nodePath}`,
      );
      return null;
    }
  }

  // If not found, return null (bootstrap scripts will use system Node.js as fallback)
  console.log(
    `[Runtime Manager] Electron Node.js not found, will use system Node.js if available`,
  );
  return null;
}

/**
 * Get bundled Python directory path (shared helper)
 * @param {boolean} checkRuntimeFirst - If true, check runtime directory first, then app bundle
 * @returns {Object|null} { dir: string, pythonPath: string } or null if not found
 */
function getBundledPythonInfo(checkRuntimeFirst = true) {
  const platform = process.platform;
  const arch = process.arch === "arm64" ? "arm64" : "x64";
  const platformKey = `${platform}-${arch}`;

  // Helper to get Python executable path from directory
  const getPythonExePath = (dir) => {
    return platform === "win32"
      ? path.join(dir, "python.exe")
      : path.join(dir, "bin", "python3");
  };

  // Helper to verify Python executable exists and is executable
  const verifyPythonPath = (pythonPath) => {
    if (!fs.existsSync(pythonPath)) {
      return false;
    }
    try {
      if (platform !== "win32") {
        fs.accessSync(pythonPath, fs.constants.F_OK | fs.constants.X_OK);
      }
      return true;
    } catch (err) {
      return false;
    }
  };

  // Check runtime directory first (where Python is copied in production)
  if (checkRuntimeFirst) {
    const runtimeDir = getRuntimeDir();
    const runtimePythonDir = path.join(
      runtimeDir,
      "python",
      "bundled",
      platformKey,
    );
    const runtimePythonPath = getPythonExePath(runtimePythonDir);

    if (verifyPythonPath(runtimePythonPath)) {
      return { dir: runtimePythonDir, pythonPath: runtimePythonPath };
    }
  }

  // Check app bundle (for development or if runtime copy doesn't exist)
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
  const bundledPythonPath = getPythonExePath(bundledDir);

  if (verifyPythonPath(bundledPythonPath)) {
    return { dir: bundledDir, pythonPath: bundledPythonPath };
  }

  return null;
}

/**
 * Get the bundled Python executable path
 * Checks runtime directory first, then app bundle
 * @returns {string|null} Path to Python executable or null if not found
 */
function getBundledPythonPath() {
  const info = getBundledPythonInfo(true);
  return info ? info.pythonPath : null;
}

/**
 * Get the bundled Python directory path from the app bundle
 * Only checks app bundle (for copying purposes)
 * @returns {string|null} Path to Python directory or null if not found
 */
function getBundledPythonDir() {
  const info = getBundledPythonInfo(false);
  return info ? info.dir : null;
}

/**
 * Recursively copy directory from source to destination
 * Handles symlinks and preserves permissions where possible
 * @param {string} srcDir - Source directory path
 * @param {string} destDir - Destination directory path
 * @throws {Error} If source directory does not exist
 */
function copyDirectoryRecursive(srcDir, destDir) {
  if (!fs.existsSync(srcDir)) {
    throw new Error(`Source directory does not exist: ${srcDir}`);
  }

  // Create destination directory
  if (!fs.existsSync(destDir)) {
    fs.mkdirSync(destDir, { recursive: true });
  }

  const entries = fs.readdirSync(srcDir, { withFileTypes: true });

  for (const entry of entries) {
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);

    if (entry.isDirectory()) {
      copyDirectoryRecursive(srcPath, destPath);
    } else if (entry.isFile()) {
      // Copy file
      fs.copyFileSync(srcPath, destPath);
    } else if (entry.isSymbolicLink()) {
      // Copy symlink (readlink and create new symlink)
      try {
        const linkTarget = fs.readlinkSync(srcPath);
        fs.symlinkSync(linkTarget, destPath);
      } catch (err) {
        // If symlink copy fails, try copying the actual file
        console.warn(
          `[Runtime Manager] Failed to copy symlink ${srcPath}, copying file instead: ${err.message}`,
        );
        try {
          fs.copyFileSync(srcPath, destPath);
        } catch (copyErr) {
          console.warn(
            `[Runtime Manager] Failed to copy ${srcPath}: ${copyErr.message}`,
          );
        }
      }
    }
  }
}

/**
 * Set executable permissions for Python binaries (macOS/Linux)
 * Recursively sets permissions for bin directory and key executables
 * @param {string} pythonDir - Python installation directory
 */
function setExecutablePermissions(pythonDir) {
  if (process.platform === "win32") {
    return; // No executable permissions on Windows
  }

  try {
    const binDir = path.join(pythonDir, "bin");
    if (fs.existsSync(binDir)) {
      // Set executable permissions for all files in bin directory
      const binFiles = fs.readdirSync(binDir);
      for (const file of binFiles) {
        const filePath = path.join(binDir, file);
        try {
          const stats = fs.statSync(filePath);
          if (stats.isFile()) {
            fs.chmodSync(filePath, 0o755);
          }
        } catch (err) {
          console.warn(
            `[Runtime Manager] Failed to set permissions for ${filePath}: ${err.message}`,
          );
        }
      }
    }

    // Also set permissions for libexec directory (macOS)
    const libexecDir = path.join(pythonDir, "libexec");
    if (fs.existsSync(libexecDir)) {
      const libexecFiles = fs.readdirSync(libexecDir, { recursive: true });
      for (const file of libexecFiles) {
        const filePath = path.join(libexecDir, file);
        try {
          const stats = fs.statSync(filePath);
          if (stats.isFile()) {
            fs.chmodSync(filePath, 0o755);
          }
        } catch (err) {
          // libexec permission errors are non-critical, log as warning
          console.warn(
            `[Runtime Manager] Failed to set permissions for libexec file ${filePath}: ${err.message}`,
          );
        }
      }
    }
  } catch (err) {
    console.warn(
      `[Runtime Manager] Failed to set executable permissions: ${err.message}`,
    );
  }
}

/**
 * Verify Python works after copy by running --version
 * @param {string} pythonPath - Path to Python executable to verify
 * @returns {Promise<boolean>} True if Python verification succeeds, false otherwise
 */
async function verifyCopiedPython(pythonPath) {
  return new Promise((resolve) => {
    let resolved = false;
    const verifyProcess = spawn(pythonPath, ["--version"], {
      stdio: "pipe",
      encoding: "utf8",
    });

    let stdout = "";
    let stderr = "";

    verifyProcess.stdout?.on("data", (data) => {
      stdout += data.toString();
    });

    verifyProcess.stderr?.on("data", (data) => {
      stderr += data.toString();
    });

    // Timeout after 10 seconds
    const timeoutId = setTimeout(() => {
      if (resolved) return;
      resolved = true;
      try {
        verifyProcess.kill("SIGKILL");
      } catch (err) {
        // Process already dead
      }
      console.error("[Runtime Manager] Python verification timeout");
      resolve(false);
    }, PYTHON_VERIFICATION_TIMEOUT);

    verifyProcess.on("close", (code) => {
      if (resolved) return;
      resolved = true;
      clearTimeout(timeoutId);
      
      if (code === 0) {
        const version = (stdout || stderr).trim();
        console.log(
          `[Runtime Manager] ✓ Copied Python verified: ${version}`,
        );
        resolve(true);
      } else {
        console.error(
          `[Runtime Manager] ✗ Python verification failed (exit code: ${code})`,
        );
        if (stderr) {
          console.error(`[Runtime Manager] Error: ${stderr}`);
        }
        resolve(false);
      }
    });

    verifyProcess.on("error", (err) => {
      if (resolved) return;
      resolved = true;
      clearTimeout(timeoutId);
      console.error(
        `[Runtime Manager] Python verification error: ${err.message}`,
      );
      resolve(false);
    });
  });
}

/**
 * Copy bundled Python from app bundle to runtime directory
 * This is simpler than extraction - just copy the pre-extracted Python directory
 * 
 * @param {Object} mainWindow - Optional Electron main window for progress updates
 * @returns {Promise<boolean>} True if copy succeeded, false otherwise
 */
async function copyBundledPython(mainWindow = null) {
  // Validate input
  validateMainWindow(mainWindow);
  
  const platform = process.platform;
  const arch = process.arch === "arm64" ? "arm64" : "x64";
  const platformKey = `${platform}-${arch}`;

  console.log(
    `[Runtime Manager] Copying bundled Python (${platformKey}) to runtime directory...`,
  );

  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("bootstrap-progress", {
      type: "stdout",
      data: `Copying bundled Python to runtime directory...\n`,
    });
  }

  // Get source directory and Python path from app bundle
  const sourceInfo = getBundledPythonInfo(false); // Only check app bundle
  if (!sourceInfo) {
    console.log(
      "[Runtime Manager] Bundled Python not found in app bundle, skipping copy",
    );
    return false;
  }

  const sourceDir = sourceInfo.dir;
  const sourcePythonPath = sourceInfo.pythonPath;

  // Get destination directory (runtime directory)
  const runtimeDir = getRuntimeDir();
  const destDir = path.join(runtimeDir, "python", "bundled", platformKey);

  try {
    // Copy even when source is read-only (e.g. app run from DMG): we read from
    // source and write to runtime dir (writable). Skipping the copy when
    // read-only left no Python in runtime dir, so bootstrap failed when run from DMG.

    // Remove existing destination if it exists (for clean copy)
    if (fs.existsSync(destDir)) {
      console.log(
        `[Runtime Manager] Removing existing Python copy at: ${destDir}`,
      );
      fs.rmSync(destDir, { recursive: true, force: true });
    }

    // Create parent directories
    const destParent = path.dirname(destDir);
    if (!fs.existsSync(destParent)) {
      fs.mkdirSync(destParent, { recursive: true });
    }

    // Copy Python directory using async cp command with timeout
    // Use cp -RL: -R for recursive, -L to follow symlinks and copy actual files
    console.log(
      `[Runtime Manager] Copying Python from ${sourceDir} to ${destDir}...`,
    );
    
    const copyStartTime = Date.now();
    const COPY_TIMEOUT = 120000; // 2 minutes
    
    await new Promise((resolve, reject) => {
      const cpProcess = spawn("cp", ["-RL", sourceDir, destParent], {
        stdio: "pipe",
        shell: false,
      });

      let stderr = "";
      cpProcess.stderr?.on("data", (data) => {
        stderr += data.toString();
      });

      // Timeout handler
      const timeoutId = setTimeout(() => {
        try {
          cpProcess.kill("SIGKILL");
        } catch (killErr) {
          // Process may already be dead
        }
        reject(
          new Error(
            `Python copy timed out after ${COPY_TIMEOUT / 1000} seconds`,
          ),
        );
      }, COPY_TIMEOUT);

      cpProcess.on("close", (code) => {
        clearTimeout(timeoutId);
        if (code === 0) {
          resolve(true);
        } else {
          reject(
            new Error(`cp failed with code ${code}: ${stderr.substring(0, 500)}`),
          );
        }
      });

      cpProcess.on("error", (err) => {
        clearTimeout(timeoutId);
        reject(new Error(`cp spawn failed: ${err.message}`));
      });
    });

    // Assertion: Copy must complete within timeout
    const copyDuration = Date.now() - copyStartTime;
    if (copyDuration > COPY_TIMEOUT) {
      throw new Error(
        `Copy operation exceeded timeout: ${copyDuration}ms`,
      );
    }

    // Set executable permissions (macOS/Linux)
    setExecutablePermissions(destDir);

    // Verify Python works
    const destPythonPath = platform === "win32"
      ? path.join(destDir, "python.exe")
      : path.join(destDir, "bin", "python3");

    const verified = await verifyCopiedPython(destPythonPath);
    if (!verified) {
      console.error(
        `[Runtime Manager] Python verification failed after copy`,
      );
      // Don't remove the copy - it might still work, just log the warning
      return false;
    }

    console.log(
      `[Runtime Manager] ✓ Bundled Python copied successfully to: ${destDir}`,
    );
    return true;
  } catch (error) {
    console.error(
      `[Runtime Manager] Failed to copy bundled Python: ${error.message}`,
    );
    console.error(error.stack);
    return false;
  }
}

/**
 * Check if Python executable exists and is executable
 * @param {string} pythonPath - Path to Python executable
 * @returns {boolean} True if Python exists and is executable, false otherwise
 */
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

/**
 * Get list of critical Python packages that must be installed
 * Reads from config file or returns default list
 * @returns {Array<string>} Array of package names (without version specifiers)
 */
function getCriticalPackages() {
  loadConfig();
  if (
    cachedConfig &&
    cachedConfig.packages &&
    cachedConfig.packages.cpu &&
    cachedConfig.packages.cpu.critical_packages
  ) {
    return cachedConfig.packages.cpu.critical_packages.map((pkg) =>
      pkg.split(/[>=<]/)[0].trim(),
    );
  }
  return ['torch', 'transformers', 'peft', 'datasets', 'accelerate'];
}

/**
 * Validate Python path and packages (ASYNC ONLY - production-ready)
 * Single attempt, fail-fast, simplified timeout handling
 * @param {string} pythonPath - Path to Python executable
 * @param {Object} options - Options {quickCheck: boolean, afterInstall: boolean, mainWindow: Object}
 * @returns {Promise<{valid: boolean, timedOut: boolean}>} whether the packages
 *   imported, and whether the attempt ran out of time rather than failing.
 *   The distinction matters: the caller deletes the venv on a failure, and a
 *   slow import is not a broken one.
 */
/**
 * The probe module, from wherever this build put it.
 *
 * `scripts/` is NOT inside app.asar - the packaged build copies a handful of
 * named files to resources/scripts instead (see build.extraResources). So the
 * relative path that works in development does not exist once packaged, and a
 * require of it would throw exactly where the runtime check is meant to run.
 * Both places are tried, and not finding it is reported rather than silently
 * downgrading the check.
 */
function loadRuntimeProbe() {
  const candidates = [];
  if (process.resourcesPath) {
    candidates.push(path.join(process.resourcesPath, "scripts", "runtime-probe.js"));
  }
  candidates.push(path.resolve(__dirname, "..", "..", "scripts", "runtime-probe.js"));

  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) return require(candidate);
    } catch (err) {
      console.warn(`[Runtime Manager] probe at ${candidate} did not load: ${err.message}`);
    }
  }
  throw new Error(
    `runtime-probe.js was not found in this build (looked in: ${candidates.join(", ")})`,
  );
}

async function validatePythonPath(pythonPath, options = {}) {
  // Validate input
  validatePythonPathString(pythonPath);
  
  const {
    quickCheck = false,
    afterInstall = false,
    mainWindow = null,
  } = options;
  
  // Validate mainWindow if provided
  if (mainWindow !== null && mainWindow !== undefined) {
    validateMainWindow(mainWindow);
  }

  if (!fs.existsSync(pythonPath)) {
    console.log(`[Runtime Manager] Python path does not exist: ${pythonPath}`);
    return { valid: false, timedOut: false };
  }

  try {
    fs.accessSync(pythonPath, fs.constants.F_OK | fs.constants.X_OK);
  } catch (err) {
    console.log(
      `[Runtime Manager] Python path is not executable: ${pythonPath}`,
    );
    return { valid: false, timedOut: false };
  }

  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("bootstrap-progress", {
      type: "stdout",
      data: "Verifying Python packages...\n",
    });
  }

  const timeout = afterInstall
    ? POST_INSTALL_TIMEOUT
    : quickCheck
      ? QUICK_CHECK_TIMEOUT
      : FULL_CHECK_TIMEOUT;
  console.log(
    `[Runtime Manager] Validating Python at ${pythonPath} (timeout: ${timeout}ms)`,
  );

  // Symbols, not module names. `import transformers` succeeds against a
  // half-written install because its __init__ is a lazy loader - which is how
  // the runtime came to be declared ready while the very first model load
  // failed with "cannot import name 'AutoConfig'". See scripts/runtime-probe.
  const { probeSource, probePassed } = loadRuntimeProbe();
  const importStatement = probeSource();

  return new Promise((resolve) => {
    let resolved = false;
    let stdout = "";

    const validationProcess = spawn(pythonPath, ["-c", importStatement], {
      stdio: "pipe",
      encoding: "utf8",
      // Create new process group for proper cleanup (Unix only)
      ...(process.platform !== "win32" && { detached: false }),
    });

    let stderr = "";
    validationProcess.stdout?.on("data", (d) => {
      stdout += d.toString();
    });

    // Simplified timeout - direct kill, no escalation
    const timeoutId = setTimeout(() => {
      if (resolved) return;
      resolved = true;

      console.warn(`[Runtime Manager] Validation timeout after ${timeout}ms`);

      // Kill process and all children (Unix) or just process (Windows)
      try {
        if (process.platform !== "win32") {
          // Unix: Kill process group
          process.kill(-validationProcess.pid, "SIGKILL");
        } else {
          // Windows: Just kill the process
          validationProcess.kill("SIGKILL");
        }
      } catch (killErr) {
        console.warn(
          `[Runtime Manager] Failed to kill validation process: ${killErr.message}`,
        );
      }

      // Not proof of a broken venv - only proof that it did not finish.
      resolve({ valid: false, timedOut: true });
    }, timeout);

    validationProcess.stderr?.on("data", (data) => {
      stderr += data.toString();
    });

    validationProcess.on("close", (code, signal) => {
      if (resolved) return;
      resolved = true;
      clearTimeout(timeoutId);

      if (code === 0 && probePassed(stdout)) {
        console.log(`[Runtime Manager] ✓ Python validation successful`);
        resolve({ valid: true, timedOut: false });
      } else if (code === 0) {
        // Exited clean without printing its marker, which means it did not get
        // to the end. Treated as not ready rather than as success: a runtime
        // that half-answers is exactly the state that produced a block server
        // crashing on its first import.
        console.error(
          `[Runtime Manager] ✗ Validation exited 0 without completing the probe`,
        );
        resolve({ valid: false, timedOut: false });
      } else {
        const errorOutput = stderr || "";
        const isModuleNotFound =
          errorOutput.includes("ModuleNotFoundError") ||
          errorOutput.includes("No module named");

        if (isModuleNotFound) {
          console.error(
            `[Runtime Manager] ✗ Packages missing (ModuleNotFoundError)`,
          );
        } else {
          console.error(
            `[Runtime Manager] ✗ Python validation failed (exit code: ${code}${signal ? `, signal: ${signal}` : ""})`,
          );
        }

        if (stderr) {
          console.error(
            `[Runtime Manager] Error output: ${stderr.substring(0, 500)}`,
          );
        }

        resolve({ valid: false, timedOut: false });
      }
    });

    validationProcess.on("error", (err) => {
      if (resolved) return;
      resolved = true;
      clearTimeout(timeoutId);
      console.error(`[Runtime Manager] Validation spawn error: ${err.message}`);
      resolve({ valid: false, timedOut: false });
    });
  });
}

// ============================================================================
// RUNTIME STATE CHECKING (SIMPLIFIED - SINGLE FUNCTION)
// ============================================================================

/**
 * Check if venv is ready (exists and has packages)
 * Simplified: Single validation path, always checks packages
 * @returns {Promise<{ready: boolean, timedOut: boolean}>} whether the venv is
 *   usable, and whether the check merely ran out of time.
 */
/**
 * One validation at a time, however many things ask.
 *
 * This spawns the runtime's Python and imports torch: ten to thirty seconds
 * and a couple of hundred megabytes, EACH. At startup it is asked by
 * ensureRuntimeReady in main.js, by the runtime gate on behalf of the
 * coordinator, the block server and the gateway, by the download manager and
 * by the renderer's readiness poll - and every one of them got its own
 * subprocess, concurrently, on a machine that was very likely still running
 * pip. The log shows three "validating packages" lines within a second of each
 * other on an ordinary start.
 *
 * runtime-gate.js coalesces ITS callers, which is why this was not obvious;
 * everything that does not go through the gate still paid in full. Coalescing
 * here covers all of them, and is the right place for it: the expense belongs
 * to this function, so the answer to "who is allowed to skip the work" does
 * too.
 *
 * Only concurrent callers share. A caller arriving after one finishes gets a
 * fresh check, because a negative answer is expected to become positive when
 * the bootstrap lands and something is always waiting for exactly that.
 */
let venvReadyInFlight = null;

async function isVenvReady() {
  if (venvReadyInFlight) return venvReadyInFlight;
  venvReadyInFlight = _isVenvReady().finally(() => {
    venvReadyInFlight = null;
  });
  return venvReadyInFlight;
}

async function _isVenvReady() {
  const runtimePythonPath = getRuntimePythonPath();
  console.log(`[Runtime Manager] isVenvReady() checking: ${runtimePythonPath}`);

  // Quick check: Does Python exist?
  const pythonExistsResult = pythonExists(runtimePythonPath);
  console.log(`[Runtime Manager] pythonExists() returned: ${pythonExistsResult}`);
  
  if (!pythonExistsResult) {
    console.log("[Runtime Manager] Python does not exist, venv not ready");
    return { ready: false, timedOut: false };
  }

  // Validate packages (single attempt, 30s timeout)
  console.log("[Runtime Manager] Python exists, validating packages...");
  const { valid, timedOut } = await validatePythonPath(runtimePythonPath, {
    quickCheck: false,
  });
  console.log(
    `[Runtime Manager] validatePythonPath() -> valid=${valid} timedOut=${timedOut}`,
  );

  if (valid) {
    console.log("[Runtime Manager] ✓ Runtime venv ready with all packages");
    return { ready: true, timedOut: false };
  }
  if (timedOut) {
    console.warn(
      "[Runtime Manager] Validation did not finish in time. Treating the venv " +
        "as unproven rather than broken - it will NOT be deleted.",
    );
    return { ready: false, timedOut: true };
  }
  console.log(
    "[Runtime Manager] ✗ Runtime venv exists but packages are missing or invalid",
  );
  return { ready: false, timedOut: false };
}

// Alias for backward compatibility (IPC handlers use this)
// Note: This is async but may be called synchronously - returns Promise
// Callers should await it, but for backward compatibility, returns false if not ready
//
// Cached, because this is the POLLING path. The renderer asks every 10 seconds
// whether the runtime is up, and isVenvReady() answers by spawning Python and
// importing torch - roughly 700 MB of resident memory and, on a cold cache,
// longer than the polling interval itself. The spawns then overlap and pile
// up: one first run logged 372 validations and left the machine unresponsive
// for the five minutes it took the poll to give up.
//
// Only a positive result is cached. A negative one has to stay live, because
// bootstrap is expected to change it and the caller is waiting for exactly
// that transition.
let readyCache = { ready: false, at: 0 };
const READY_CACHE_MS = 60000;

/**
 * A NEGATIVE ANSWER IS CACHED TOO, and that is not a detail.
 *
 * Only positive results were remembered, on the reasoning that a negative has
 * to stay live because the bootstrap is expected to flip it and something is
 * waiting for exactly that transition. True - and it made the answer cost a
 * full torch import EVERY TIME the renderer asked, which it does every ten
 * seconds. One session's log carries **215 validations**, each spawning Python
 * and importing torch, all while pip was writing the very venv being probed.
 * The machine was not slow because the install was large; a good part of it
 * was the app asking, over and over, whether the install had finished.
 *
 * So a negative is cached briefly and backs off as it repeats: a runtime that
 * is minutes from ready is still noticed promptly, and one that is broken is
 * not re-proven every ten seconds for the life of the session. Any positive,
 * and any explicit invalidation from the bootstrap, clears the streak.
 */
let negativeStreak = 0;
const NEGATIVE_MIN_MS = 15000;
const NEGATIVE_MAX_MS = 120000;

function negativeTtlMs() {
  return Math.min(NEGATIVE_MAX_MS, NEGATIVE_MIN_MS * 2 ** Math.min(negativeStreak - 1, 3));
}

function invalidateReadyCache() {
  readyCache = { ready: false, at: 0 };
  negativeStreak = 0;
}

function checkReady() {
  const age = Date.now() - readyCache.at;
  if (readyCache.ready && age < READY_CACHE_MS) return Promise.resolve(true);
  if (!readyCache.ready && negativeStreak > 0 && age < negativeTtlMs()) {
    return Promise.resolve(false);
  }

  return isVenvReady()
    .then((r) => {
      readyCache = { ready: Boolean(r.ready), at: Date.now() };
      negativeStreak = r.ready ? 0 : negativeStreak + 1;
      return r.ready;
    })
    .catch(() => {
      readyCache = { ready: false, at: Date.now() };
      negativeStreak += 1;
      return false;
    });
}

// ============================================================================
// INPUT VALIDATION HELPERS
// ============================================================================

/**
 * Validate mainWindow parameter
 * @param {Object} mainWindow - Electron BrowserWindow instance or null
 * @throws {TypeError} If mainWindow is not null and not a BrowserWindow
 */
function validateMainWindow(mainWindow) {
  if (mainWindow !== null && mainWindow !== undefined) {
    // Check if it has BrowserWindow-like properties
    if (typeof mainWindow.webContents === 'undefined' || typeof mainWindow.isDestroyed !== 'function') {
      throw new TypeError('mainWindow must be an Electron BrowserWindow instance or null');
    }
  }
}

/**
 * Validate missingPackages parameter
 * @param {Array} missingPackages - Array of package names
 * @throws {TypeError} If missingPackages is not an array or is empty
 */
function validateMissingPackages(missingPackages) {
  if (!Array.isArray(missingPackages)) {
    throw new TypeError('missingPackages must be an array');
  }
  if (missingPackages.length === 0) {
    throw new TypeError('missingPackages must not be empty');
  }
  // Validate all items are strings
  for (const pkg of missingPackages) {
    if (typeof pkg !== 'string' || pkg.trim().length === 0) {
      throw new TypeError('All items in missingPackages must be non-empty strings');
    }
  }
}

/**
 * Validate pythonPath parameter
 * @param {string} pythonPath - Path to Python executable
 * @throws {TypeError} If pythonPath is not a string or is empty
 */
function validatePythonPathString(pythonPath) {
  if (typeof pythonPath !== 'string' || pythonPath.trim().length === 0) {
    throw new TypeError('pythonPath must be a non-empty string');
  }
}

// ============================================================================
// PROCESS MANAGEMENT HELPERS
// ============================================================================

/**
 * Kill bootstrap process with proper cleanup (handles process groups on Unix)
 * @param {Object} process - ChildProcess instance
 * @param {number} forceKillDelay - Delay before force kill (default: FORCE_KILL_DELAY)
 * @returns {Promise<void>}
 */
async function killBootstrapProcess(bootstrapProcess, forceKillDelay = FORCE_KILL_DELAY) {
  if (!bootstrapProcess || !isProcessRunning(bootstrapProcess)) {
    return;
  }

  const platform = process.platform;
  try {
    if (platform !== "win32") {
      // Unix: Kill process group
      if (bootstrapProcess.pid) {
        try {
          process.kill(-bootstrapProcess.pid, "SIGTERM");
          // Force kill after delay if still running
          await new Promise((resolve) => {
            const timeoutId = setTimeout(async () => {
              if (isProcessRunning(bootstrapProcess)) {
                try {
                  process.kill(-bootstrapProcess.pid, "SIGKILL");
                } catch (err) {
                  // Process already dead
                }
              }
              resolve();
            }, forceKillDelay);
            
            // Clear timeout if process exits early
            bootstrapProcess.once('exit', () => {
              clearTimeout(timeoutId);
              resolve();
            });
          });
        } catch (err) {
          // Process group may not exist, try individual process
          if (isProcessRunning(bootstrapProcess)) {
            await killProcess(bootstrapProcess, {
              gracefulTimeout: forceKillDelay,
              forceTimeout: forceKillDelay * 2
            });
          }
        }
      }
    } else {
      // Windows: Use killProcess utility
      await killProcess(bootstrapProcess, {
        gracefulTimeout: forceKillDelay,
        forceTimeout: forceKillDelay * 2
      });
    }
  } catch (err) {
    console.warn(
      `[Runtime Manager] Failed to kill bootstrap process: ${err.message}`,
    );
  }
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

  // Create log file path for this bootstrap run
  const logDir = path.join(runtimeDir, "logs");
  if (!fs.existsSync(logDir)) {
    fs.mkdirSync(logDir, { recursive: true });
  }
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const logFile = path.join(logDir, `bootstrap-${timestamp}.log`);

  // Write initial log entry
  try {
    fs.appendFileSync(
      logFile,
      `[${new Date().toISOString()}] Bootstrap started\n` +
        `Runtime directory: ${runtimeDir}\n` +
        `Platform: ${platform}\n` +
        `Timeout: ${BOOTSTRAP_TIMEOUT / 1000 / 60} minutes\n\n`,
      "utf8",
    );
  } catch (err) {
    console.warn(`[Runtime Manager] Failed to write to log file: ${err.message}`);
  }

  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("bootstrap-progress", {
      type: "stdout",
      data: `Starting bootstrap process (timeout: ${BOOTSTRAP_TIMEOUT / 1000 / 60} minutes)...\n`,
      // The log paths travel with the first message so the window can show them
      // for the whole install. "Where do I look while this is running" was asked
      // after an install appeared to hang, and the answer sat in a directory
      // nobody would guess at.
      logFile,
      runtimeDir,
    });
  }

  // Use different variable name to avoid shadowing module-level bootstrapPromise
  const bootstrapExecutionPromise = new Promise((resolve, reject) => {
    console.log(`[Runtime Manager] Starting bootstrap...`);
    console.log(`[Runtime Manager] Runtime directory: ${runtimeDir}`);
    console.log(`[Runtime Manager] Log file: ${logFile}`);

    // Compute runtime Python path for env (so child uses writable copy when available)
    const arch = process.arch === "arm64" ? "arm64" : "x64";
    const platformKey = `${platform}-${arch}`;
    const runtimePythonDir = path.join(runtimeDir, "python", "bundled", platformKey);
    const runtimePythonPath =
      platform === "win32"
        ? path.join(runtimePythonDir, "python.exe")
        : path.join(runtimePythonDir, "bin", "python3");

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

      // Get Electron's Node.js path (if available) to avoid requiring system Node.js
      const electronNodePath = getElectronNodePath();
      const bootstrapEnv = { ...process.env };
      if (app.isPackaged && process.resourcesPath) {
        bootstrapEnv.RESOURCES_PATH = process.resourcesPath;
        const appNodeModules = path.join(process.resourcesPath, "app", "node_modules");
        if (fs.existsSync(appNodeModules)) {
          bootstrapEnv.NODE_PATH = appNodeModules;
        }
      }
      if (electronNodePath) {
        bootstrapEnv.ELECTRON_NODE_PATH = electronNodePath;
      }
      // Always pass Electron executable + run-as-node so bootstrap can run from DMG without framework node
      bootstrapEnv.ELECTRON_EXEC_PATH = process.execPath;
      bootstrapEnv.ELECTRON_RUN_AS_NODE = "1";
      if (runtimePythonPath && fs.existsSync(runtimePythonPath)) {
        bootstrapEnv.CUDAWEB_RUNTIME_PYTHON_PATH = runtimePythonPath;
      }
      bootstrapEnv.CUDAWEB_RUNTIME_DIR = runtimeDir;

      const bootstrapProcess = spawn(
        "powershell.exe",
        [
          "-ExecutionPolicy",
          "Bypass",
          "-NoProfile",
          "-NonInteractive",
          "-File",
          bootstrapScript,
        ],
        {
          cwd: runtimeDir,
          env: bootstrapEnv,
          shell: false,
          stdio: ["ignore", "pipe", "pipe"],
        },
      );

      // Track process for cleanup
      activeBootstrapProcess = bootstrapProcess;
      handleBootstrapProcess(bootstrapProcess, mainWindow, resolve, reject, logFile, () => touchBootstrapActivity());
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
        console.warn(
          `[Runtime Manager] Failed to chmod bootstrap script: ${err.message}`,
        );
      }

      // Get Electron's Node.js path (if available) to avoid requiring system Node.js
      const electronNodePath = getElectronNodePath();
      const resourcesPath =
        app.isPackaged && process.resourcesPath
          ? process.resourcesPath
          : path.resolve(__dirname, "../../");
      const bootstrapEnv = {
        ...process.env,
        RESOURCES_PATH: resourcesPath,
        PYTHONUNBUFFERED: "1",
        NODE_NO_WARNINGS: "1",
      };
      if (electronNodePath) {
        bootstrapEnv.ELECTRON_NODE_PATH = electronNodePath;
      }
      // Always pass Electron executable + run-as-node so bootstrap can run from DMG without framework node
      bootstrapEnv.ELECTRON_EXEC_PATH = process.execPath;
      bootstrapEnv.ELECTRON_RUN_AS_NODE = "1";
      if (runtimePythonPath && fs.existsSync(runtimePythonPath)) {
        bootstrapEnv.CUDAWEB_RUNTIME_PYTHON_PATH = runtimePythonPath;
      }
      bootstrapEnv.CUDAWEB_RUNTIME_DIR = runtimeDir;
      // In packaged app, set NODE_PATH so bootstrap Node process can resolve app deps (e.g. js-yaml)
      if (app.isPackaged && process.resourcesPath) {
        const appNodeModules = path.join(process.resourcesPath, "app", "node_modules");
        if (fs.existsSync(appNodeModules)) {
          bootstrapEnv.NODE_PATH = appNodeModules;
        }
      }

      const bootstrapProcess = spawn("bash", [bootstrapScript], {
        cwd: runtimeDir,
        env: bootstrapEnv,
        shell: false,
        stdio: ["ignore", "pipe", "pipe"],
        // Create new process group for proper cleanup (Unix)
        detached: process.platform !== "win32",
      });

      // Track process for cleanup
      activeBootstrapProcess = bootstrapProcess;
      handleBootstrapProcess(bootstrapProcess, mainWindow, resolve, reject, logFile, () => touchBootstrapActivity());
    }
  });

  // Race against timeout
  let bootstrapTimeoutId = null;
  let forceKillTimeoutId = null;
  let bootstrapIdleTimeoutId = null;
  // Set by the stdout/stderr handlers below, so any sign of life postpones the
  // idle deadline. Declared here because the handlers are installed later.
  let touchBootstrapActivity = () => {};

  const timeoutPromise = new Promise((_, reject) => {
    const giveUp = (reason) => {
      if (activeBootstrapProcess && isProcessRunning(activeBootstrapProcess)) {
        console.warn(`[Runtime Manager] ${reason} - killing process...`);
        killBootstrapProcess(activeBootstrapProcess, FORCE_KILL_DELAY)
          .catch((err) =>
            console.warn(`[Runtime Manager] Error during timeout kill: ${err.message}`),
          )
          .finally(() => {
            activeBootstrapProcess = null;
          });
      }
      bootstrapPromise = null;
      reject(new Error(reason));
    };

    const armIdleTimer = () => {
      if (bootstrapIdleTimeoutId) clearTimeout(bootstrapIdleTimeoutId);
      bootstrapIdleTimeoutId = setTimeout(() => {
        giveUp(
          `Bootstrap produced no output for ${BOOTSTRAP_IDLE_TIMEOUT / 60000} minutes ` +
            "and appears to have stalled. Check the network connection and try again. " +
            // Named, because the first thing anyone needs when this happens is
            // the file that says what it was doing - and hunting for it inside
            // the runtime directory is not obvious.
            `The full log of this attempt is at ${logFile}`,
        );
      }, BOOTSTRAP_IDLE_TIMEOUT);
    };

    touchBootstrapActivity = armIdleTimer;
    armIdleTimer();

    bootstrapTimeoutId = setTimeout(() => {
      // Kill bootstrap process on timeout
      if (activeBootstrapProcess && isProcessRunning(activeBootstrapProcess)) {
        console.warn(
          "[Runtime Manager] Bootstrap timeout - killing process...",
        );
        killBootstrapProcess(activeBootstrapProcess, FORCE_KILL_DELAY)
          .catch((err) => {
            console.warn(
              `[Runtime Manager] Error during timeout kill: ${err.message}`,
            );
          })
          .finally(() => {
            activeBootstrapProcess = null;
          });
      }
      // Clear promise on timeout
      bootstrapPromise = null;
      reject(
        new Error(
          `Bootstrap exceeded the ${BOOTSTRAP_TIMEOUT / 3600000}-hour ceiling. ` +
            "This is not a slow download - progress resets the deadline - so " +
            "something is looping. Check the bootstrap log for what repeated.",
        ),
      );
    }, BOOTSTRAP_TIMEOUT);
  });

  // Clear timeout if bootstrap completes before timeout
  bootstrapExecutionPromise.finally(() => {
    if (bootstrapIdleTimeoutId) {
      clearTimeout(bootstrapIdleTimeoutId);
      bootstrapIdleTimeoutId = null;
    }
    if (bootstrapTimeoutId) {
      clearTimeout(bootstrapTimeoutId);
    }
    if (forceKillTimeoutId) {
      clearTimeout(forceKillTimeoutId);
    }
  });

  return Promise.race([bootstrapExecutionPromise, timeoutPromise]);
}

// onActivity: called on every chunk of output so a slow download postpones the
// idle timeout. Passed in because the timer lives in the caller's scope - this
// function used to call it by name and threw a ReferenceError on first output.
function handleBootstrapProcess(process, mainWindow, resolve, reject, logFile = null, onActivity = () => {}) {
  let stdout = "";
  let stderr = "";

  const writeToLogFile = (message, type = "stdout") => {
    if (logFile) {
      try {
        const timestamp = new Date().toISOString();
        const prefix = type === "stderr" ? "[STDERR]" : "[STDOUT]";
        fs.appendFileSync(logFile, `[${timestamp}] ${prefix} ${message}`, "utf8");
      } catch (err) {
        // Log file write failures are non-critical but should be logged for debugging
        console.warn(
          `[Runtime Manager] Failed to write to bootstrap log file: ${err.message}`,
        );
      }
    }
  };

  process.stdout?.on("data", (data) => {
    // Downloading a 1.9GB wheel is slow, not stalled. Every chunk of output
    // pushes the idle deadline back so progress is never mistaken for a hang.
    onActivity();
    const output = data.toString();
    stdout += output;
    const trimmed = output.trim();
    if (trimmed) {
      console.log(`[Bootstrap] ${trimmed}`);
    }
    writeToLogFile(output, "stdout");
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("bootstrap-progress", {
        type: "stdout",
        data: output,
      });
    }
  });

  process.stderr?.on("data", (data) => {
    // pip writes its progress to stderr, so this is the handler that actually
    // keeps a long download alive.
    onActivity();
    const output = data.toString();
    stderr += output;
    const trimmed = output.trim();
    if (trimmed) {
      console.error(`[Bootstrap] ${trimmed}`);
    }
    writeToLogFile(output, "stderr");
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("bootstrap-progress", {
        type: "stderr",
        data: output,
      });
    }
  });

  process.on("close", (code) => {
    // Clear process reference
    if (activeBootstrapProcess === process) {
      activeBootstrapProcess = null;
    }

    // Write completion status to log file
    if (logFile) {
      try {
        const timestamp = new Date().toISOString();
        const status = code === 0 ? "SUCCESS" : "FAILED";
        fs.appendFileSync(
          logFile,
          `\n[${timestamp}] Bootstrap completed with exit code ${code} (${status})\n`,
          "utf8",
        );
        if (code === 0) {
          fs.appendFileSync(
            logFile,
            `[${timestamp}] Log file saved to: ${logFile}\n`,
            "utf8",
          );
        }
      } catch (err) {
        // Silently fail
      }
    }

    if (code === 0) {
      // Verify venv was actually created
      const venvPythonPath = getRuntimePythonPath();
      const venvDir = path.join(getRuntimeDir(), "venv");
      
      console.log(`[Runtime Manager] Bootstrap exited with code 0, verifying venv...`);
      console.log(`[Runtime Manager] Expected venv Python: ${venvPythonPath}`);
      console.log(`[Runtime Manager] Venv directory exists: ${fs.existsSync(venvDir)}`);
      console.log(`[Runtime Manager] Venv Python exists: ${fs.existsSync(venvPythonPath)}`);
      
      if (!fs.existsSync(venvPythonPath)) {
        // Log bootstrap output for debugging
        console.error(`[Runtime Manager] Bootstrap stdout (last 1000 chars):`);
        console.error(stdout.substring(Math.max(0, stdout.length - 1000)));
        if (stderr) {
          console.error(`[Runtime Manager] Bootstrap stderr (last 1000 chars):`);
          console.error(stderr.substring(Math.max(0, stderr.length - 1000)));
        }
        
        const error = new Error(
          `Bootstrap script exited successfully but venv was not created. ` +
            `Expected venv Python at: ${venvPythonPath}. ` +
            `Venv directory exists: ${fs.existsSync(venvDir)}. ` +
            `Check bootstrap log for details.`,
        );
        error.code = code;
        error.stdout = stdout;
        error.stderr = stderr;
        console.error(
          `[Runtime Manager] Bootstrap verification failed: ${error.message}`,
        );
        reject(error);
        return;
      }

      console.log("[Runtime Manager] ✓ Bootstrap completed successfully");
      console.log(`[Runtime Manager] Venv Python: ${venvPythonPath}`);
      if (logFile) {
        console.log(`[Runtime Manager] Bootstrap log saved to: ${logFile}`);
      }
      resolve({ success: true, stdout, stderr });
    } else {
      const error = new Error(`Bootstrap failed with exit code ${code}`);
      error.code = code;
      error.stdout = stdout;
      error.stderr = stderr;
      error.logFile = logFile || undefined;
      console.error(`[Runtime Manager] Bootstrap failed: ${error.message}`);
      if (stderr) {
        console.error(
          `[Runtime Manager] Bootstrap stderr: ${stderr.substring(0, 1000)}`,
        );
      }
      if (logFile) {
        console.error(`[Runtime Manager] Bootstrap log file: ${logFile}`);
      }
      // Write error details to log file
      if (logFile) {
        try {
          const timestamp = new Date().toISOString();
          fs.appendFileSync(
            logFile,
            `\n[${timestamp}] ERROR: Bootstrap failed with exit code ${code}\n`,
            "utf8",
          );
          if (stderr) {
            fs.appendFileSync(
              logFile,
              `[${timestamp}] STDERR:\n${stderr}\n`,
              "utf8",
            );
          }
          if (stdout) {
            fs.appendFileSync(
              logFile,
              `[${timestamp}] STDOUT:\n${stdout}\n`,
              "utf8",
            );
          }
        } catch (err) {
          // Log file write failures are non-critical but should be logged
          console.warn(
            `[Runtime Manager] Failed to write bootstrap completion status to log: ${err.message}`,
          );
        }
      }
      reject(error);
    }
  });

  process.on("error", (err) => {
    // Clear process reference on error
    if (activeBootstrapProcess === process) {
      activeBootstrapProcess = null;
    }
    // Write process error to log file
    if (logFile) {
      try {
        const timestamp = new Date().toISOString();
        fs.appendFileSync(
          logFile,
          `\n[${timestamp}] PROCESS ERROR: ${err.message}\n${err.stack || ""}\n`,
          "utf8",
        );
      } catch (logErr) {
        // Log file write failures are non-critical but should be logged
        console.warn(
          `[Runtime Manager] Failed to write process error to log file: ${logErr.message}`,
        );
      }
    }
    console.error(`[Runtime Manager] Bootstrap process error: ${err.message}`);
    reject(err);
  });
}

// ============================================================================
// PACKAGE INSTALLATION
// ============================================================================

/**
 * Install missing Python packages in the venv
 * @param {Array<string>} missingPackages - Array of package names to install
 * @param {Object} mainWindow - Optional Electron main window for progress updates
 * @returns {Promise<Object>} {success: boolean, error: string|null}
 * @throws {TypeError} If missingPackages is invalid
 * @throws {Error} If venv doesn't exist or pip is not found
 */
async function installMissingDependencies(missingPackages, mainWindow = null) {
  // Validate inputs
  validateMissingPackages(missingPackages);
  validateMainWindow(mainWindow);
  
  const runtimeDir = getRuntimeDir();
  const venvDir = path.join(runtimeDir, "venv");
  const platform = process.platform;

  if (!fs.existsSync(venvDir)) {
    throw new Error(
      `Virtual environment does not exist at ${venvDir}. ` +
        `Bootstrap may have failed. Please run bootstrap first.`,
    );
  }

  // Use config-driven paths for consistency with bootstrap-core.js
  loadConfig();
  let pipPath;
  if (cachedPlatformConfig && cachedPlatformConfig.venv_bin_dir) {
    const binDir = cachedPlatformConfig.venv_bin_dir;
    const pipName = platform === "win32" ? "pip.exe" : "pip";
    pipPath = path.normalize(path.join(venvDir, binDir, pipName));
  } else {
    // Fallback with proper normalization
    const defaultBinDir = platform === "win32" ? "Scripts" : "bin";
    const pipName = platform === "win32" ? "pip.exe" : "pip";
    pipPath = path.normalize(path.join(venvDir, defaultBinDir, pipName));
  }

  if (!fs.existsSync(pipPath)) {
    throw new Error(
      `pip not found at ${pipPath}. Virtual environment may be corrupted. ` +
        `Please run bootstrap again.`,
    );
  }

  console.log(
    `[Runtime Manager] Installing missing packages: ${missingPackages.join(", ")}`,
  );

  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("bootstrap-progress", {
      type: "stdout",
      data: `Installing missing Python packages: ${missingPackages.join(", ")}\n`,
    });
  }

  const timeoutPromise = new Promise((_, reject) => {
    setTimeout(() => {
      reject(
        new Error(
          `Package installation timed out after ${INSTALL_TIMEOUT / 1000} seconds. ` +
            `This may indicate network issues or package download failures.`,
        ),
      );
    }, INSTALL_TIMEOUT);
  });

  const installPromise = new Promise((resolve, reject) => {
    const installProcess = spawn(
      pipPath,
      ["install", ...missingPackages, "--quiet"],
      {
        stdio: ["ignore", "pipe", "pipe"],
        shell: false,
      },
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
        console.log(
          "[Runtime Manager] ✓ Missing packages installed successfully",
        );
        resolve({ success: true, error: null });
      } else {
        const error = `pip install failed with exit code ${code}. ${stderr}`;
        console.error(`[Runtime Manager] ${error}`);
        reject(new Error(error));
      }
    });

    installProcess.on("error", (err) => {
      console.error(
        `[Runtime Manager] Failed to spawn pip install: ${err.message}`,
      );
      reject(err);
    });
  });

  return Promise.race([installPromise, timeoutPromise]);
}

// ============================================================================
// LOCK MANAGEMENT (FILE-BASED FOR CROSS-PROCESS)
// ============================================================================

// File-based lock functions removed - using in-memory promise sharing only
// (File locks only needed for multi-process coordination, Electron is single-process)

/**
 * Cleanup bootstrap process (called on app quit or crash)
 */
function cleanupBootstrapProcess() {
  if (activeBootstrapProcess && isProcessRunning(activeBootstrapProcess)) {
    console.log("[Runtime Manager] Cleaning up bootstrap process...");
    killBootstrapProcess(activeBootstrapProcess, CLEANUP_FORCE_KILL_DELAY)
      .catch((err) => {
        console.warn(
          `[Runtime Manager] Error during cleanup kill: ${err.message}`,
        );
      })
      .finally(() => {
        activeBootstrapProcess = null;
      });
  }
  // Clear promise on cleanup (no file lock to release)
  bootstrapPromise = null;
}

// ============================================================================
// MAIN ENTRY POINT - WITH BOOTSTRAP LOCK
// ============================================================================

/**
 * Ensure runtime is ready (with bootstrap lock to prevent concurrent execution)
 * This is the main entry point - all calls to ensureRuntimeReady() will share the same promise
 */
async function ensureRuntimeReady(mainWindow = null) {
  console.log("[Runtime Manager] ensureRuntimeReady() called");

  // Step 1: If bootstrap already running, wait for it
  if (bootstrapPromise) {
    console.log(
      "[Runtime Manager] Bootstrap already in progress, waiting for existing bootstrap...",
    );
    return bootstrapPromise;
  }

  // Claim the slot NOW, before the first await.
  //
  // This guard used to be set only after isVenvReady() and the rmSync had
  // already run. isVenvReady() spawns Python and waits up to the full check
  // timeout, so there was a window of tens of seconds in which the guard was
  // still null. A second caller entering during that window - main.js retries
  // on failure, and the IPC handlers call in too - saw "no bootstrap running",
  // proceeded, and deleted the venv directory out from under the first
  // caller's pip install.
  //
  // The result was a venv with files removed mid-write: on this machine numpy
  // lost exceptions.py while keeping its compiled core, so every later import
  // died with "cannot load module more than once per process". Validation then
  // failed forever, and each failure wiped and reinstalled again - the
  // "Checking Python environment..." loop.
  //
  // Assigning synchronously means the whole check-wipe-install sequence is
  // covered by one guard, which is what it always meant to be.
  bootstrapPromise = (async () => ensureRuntimeReadyUnguarded(mainWindow))();
  try {
    return await bootstrapPromise;
  } finally {
    bootstrapPromise = null;
  }
}

/**
 * The real work. Never call this directly - ensureRuntimeReady() owns the
 * single-flight guard that keeps two of these from racing on the same
 * directory.
 */
async function ensureRuntimeReadyUnguarded(mainWindow = null) {
  // Step 2: Check if venv is ready
  console.log("[Runtime Manager] Checking if venv is ready...");
  const { ready: venvReady, timedOut: checkTimedOut } = await isVenvReady();
  console.log(
    `[Runtime Manager] isVenvReady() -> ready=${venvReady} timedOut=${checkTimedOut}`,
  );

  if (venvReady) {
    console.log("[Runtime Manager] ✓ Runtime ready");
    return { ready: true, pythonPath: getRuntimePythonPath() };
  }

  // Step 3: Venv not ready - remove the invalid venv if it exists.
  //
  // Only when we actually caught it being broken. A validation that ran out of
  // time proves nothing about the venv, and deleting a perfectly good multi-GB
  // install because torch was slow to import is how the first-run loop starts.
  // Bootstrap below is idempotent, so re-running pip over an intact venv is
  // cheap and repairs anything genuinely missing.
  console.log("[Runtime Manager] Runtime not ready, starting bootstrap...");
  const venvDir = path.join(getRuntimeDir(), "venv");
  if (!checkTimedOut && fs.existsSync(venvDir)) {
    console.log("[Runtime Manager] Removing invalid venv...");
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("bootstrap-progress", {
        type: "stdout",
        data: "Virtual environment is invalid. Starting fresh installation...\n",
      });
    }
    try {
      fs.rmSync(venvDir, { recursive: true, force: true });
      invalidateReadyCache();
      console.log("[Runtime Manager] Invalid venv removed");
    } catch (error) {
      // A VENV THAT WILL NOT DELETE IS NOT A DEAD END.
      //
      // This returned a fatal error telling the user to delete the directory
      // by hand, and main.js retried it exactly once - so an install could sit
      // on "Checking Python environment" for as long as anyone was willing to
      // watch, with the same EPERM in the log every five seconds and no
      // bootstrap ever starting. Seen on a real machine: every file had gone
      // except one 477MB CUDA DLL that Windows still had open, most likely
      // Defender mid-scan.
      //
      // Moving the directory aside usually succeeds where deleting it does
      // not, and it did on that machine. It is NOT a general rule and this
      // must not pretend otherwise: a handle opened with no sharing at all
      // blocks renaming an ancestor too, which a test with FileShare.None
      // confirms. What makes that survivable is that these locks are
      // transient - a scanner finishes, a stray python exits - and main.js
      // now keeps retrying instead of giving up after one go. So: try to
      // move it, and if even that fails, say exactly what is wrong and let
      // the next attempt find it released.
      console.warn(
        `[Runtime Manager] Could not delete the invalid venv (${error.message}); moving it aside`,
      );
      const aside = `${venvDir}.old-${Date.now()}`;
      try {
        fs.renameSync(venvDir, aside);
        invalidateReadyCache();
        console.log(`[Runtime Manager] Invalid venv moved to ${aside}`);
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send("bootstrap-progress", {
            type: "stdout",
            data:
              "The previous environment could not be deleted - a file is still in use, " +
              "which is usually a virus scanner. It has been moved aside and a fresh one " +
              "is being built.\n",
          });
        }
      } catch (renameError) {
        // Neither delete nor rename. Now it is genuinely stuck, and saying so
        // with both reasons beats reporting only the second attempt.
        console.error(
          `[Runtime Manager] Could not move the venv aside either: ${renameError.message}`,
        );
        return {
          ready: false,
          error:
            `The existing Python environment at ${venvDir} could not be removed ` +
            `(${error.message}) or moved aside (${renameError.message}). Something has a ` +
            "file in it open - a virus scanner or a running python.exe. Close other " +
            "programs, or delete that folder by hand, and it will rebuild itself.",
          pythonPath: null,
        };
      }
    }
  }

  // Send clear message that we're starting fresh
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("bootstrap-progress", {
      type: "stdout",
      data: "Starting Python environment setup from scratch...\n",
    });
  }
  console.log("[Runtime Manager] Creating bootstrap promise...");
  return await (async () => {
    try {
      console.log("[Runtime Manager] Bootstrap promise started");
      
      // Step 4: Ensure bundled Python is copied to runtime directory (if needed)
      // Check if Python already exists in runtime directory
      const bundledPythonPath = getBundledPythonPath();
      console.log(`[Runtime Manager] Bundled Python path: ${bundledPythonPath}`);
      
      if (!bundledPythonPath) {
        console.log(
          "[Runtime Manager] Bundled Python not found in runtime directory, copying from app bundle...",
        );
        
        // Try to copy Python from app bundle to runtime directory with timeout wrapper
        const copyPromise = copyBundledPython(mainWindow);
        const timeoutPromise = new Promise((_, reject) => {
          setTimeout(() => {
            reject(
              new Error(
                "Python copy operation timed out after 2 minutes",
              ),
            );
          }, 120000);
        });

        let copySuccess = false;
        try {
          copySuccess = await Promise.race([copyPromise, timeoutPromise]);
        } catch (error) {
          console.error(
            `[Runtime Manager] Copy operation failed or timed out: ${error.message}`,
          );
          copySuccess = false;
        }
        
        if (!copySuccess) {
          console.log(
            "[Runtime Manager] Failed to copy bundled Python. Bootstrap will attempt to use system Python or handle extraction.",
          );
          // Continue anyway - bootstrap script may handle Python detection/extraction
        } else {
          console.log(
            "[Runtime Manager] ✓ Bundled Python copied successfully",
          );
        }
      } else {
        console.log(
          "[Runtime Manager] ✓ Bundled Python already available in runtime directory",
        );
      }

      console.log("[Runtime Manager] Calling runBootstrap()...");
      await runBootstrap(mainWindow);
      console.log("[Runtime Manager] runBootstrap() completed");

      console.log("[Runtime Manager] Bootstrap completed");

      // Step 5: Verify bootstrap succeeded
      const verified = await isVenvReady();
      if (!verified.ready && !verified.timedOut) {
        throw new Error(
          "Bootstrap completed but venv validation failed. " +
            "Bootstrap may have failed silently.",
        );
      }
      if (verified.timedOut) {
        // pip reported success and the packages are on disk; the import was
        // merely slow. Failing here would discard a completed install.
        console.warn(
          "[Runtime Manager] Post-bootstrap validation timed out; accepting the "
            + "install since pip reported success.",
        );
      }

      console.log("[Runtime Manager] ✓ Bootstrap completed successfully");
      return { ready: true, pythonPath: getRuntimePythonPath() };
    } catch (error) {
      console.error(
        `[Runtime Manager] Failed to set up runtime: ${error.message}`,
      );
      
      // Log bootstrap output for debugging
      if (error.stdout) {
        console.error(`[Runtime Manager] Bootstrap stdout: ${error.stdout.substring(0, 500)}`);
      }
      if (error.stderr) {
        console.error(`[Runtime Manager] Bootstrap stderr: ${error.stderr.substring(0, 500)}`);
      }
      if (error.logFile) {
        console.error(`[Runtime Manager] Bootstrap log file: ${error.logFile}`);
      }

      // Build richer error message for user (includes log path and stderr snippet)
      let errorMessage = error.message;
      if (error.logFile) {
        errorMessage += `\nFull log: ${error.logFile}`;
      }
      if (error.stderr && error.stderr.trim()) {
        const snippet = error.stderr.trim().slice(0, 500);
        errorMessage += `\nStderr: ${snippet}`;
      }

      return {
        ready: false,
        error: errorMessage,
        logFile: error.logFile || null,
        stderr: error.stderr || null,
        pythonPath: null,
      };
    } finally {
      // Clear process reference. The promise guard itself is released by
      // ensureRuntimeReady()'s finally, which owns it.
      activeBootstrapProcess = null;
    }
  })();
}

// ============================================================================
// EXPORTS
// ============================================================================

module.exports = {
  getRuntimeDir,
  getBundledPythonPath,
  getRuntimePythonPath,
  isVenvReady,
  getRuntimePythonPathForExecution: () => {
    const pythonPath = getRuntimePythonPath();
    if (!pythonPath || !fs.existsSync(pythonPath)) {
      throw new Error(
        `Runtime venv Python not found at: ${pythonPath}\n` +
          `Please wait for bootstrap to complete.`,
      );
    }
    return pythonPath;
  },
  checkReady,
  runBootstrap,
  ensureRuntimeReady,
  installMissingDependencies,
  validatePythonPath,
  cleanupBootstrapProcess, // For app quit cleanup
};
