#!/usr/bin/env node
/**
 * Bootstrap Core Module - Simplified Version
 * Single source of truth for Python runtime setup
 * 
 * Core principles:
 * 1. Atomic installation - all packages install together or fail together
 * 2. Single verification method - one import test
 * 3. Simple retry logic - clean slate on each retry
 */

const fs = require("fs");
const path = require("path");
const os = require("os");
const { spawnSync, spawn } = require("child_process");
const Module = require("module");

// Diagnostic: confirm script started and env (flush so it appears in log when run from DMG)
try {
  process.stderr.write(
    "[Bootstrap Core] Script started RESOURCES_PATH=" +
      (process.env.RESOURCES_PATH || "(unset)") +
      " NODE_PATH=" +
      (process.env.NODE_PATH || "(unset)") +
      "\n",
    "utf8",
  );
} catch (_) {}

/**
 * Locate every node_modules root this script can legitimately load from.
 *
 * The bug this replaced: the search stopped at the FIRST existing directory,
 * and in a packaged Windows build "resources/app/node_modules" exists but
 * holds only a Prisma stub - no js-yaml. Having found it, the resolver
 * anchored there and never looked inside app.asar, where js-yaml actually
 * lives. require("js-yaml") then threw MODULE_NOT_FOUND on every clean
 * install.
 *
 * So: collect ALL roots, ordered most-specific first, and let the resolver
 * fall through them.
 *
 * Paths inside app.asar resolve only when this runs under Electron with
 * ELECTRON_RUN_AS_NODE=1 (Electron's fs is asar-aware). Under plain node they
 * simply do not exist and are skipped.
 */
function findModuleRoots() {
  const candidates = [];

  if (process.env.RESOURCES_PATH) {
    const res = process.env.RESOURCES_PATH;
    candidates.push(
      path.join(res, "app.asar", "node_modules"),
      path.join(res, "app.asar.unpacked", "node_modules"),
      path.join(res, "app", "node_modules"),
      path.join(res, "node_modules"),
    );
  }

  const scriptDir = __dirname;
  candidates.push(
    path.join(scriptDir, "..", "node_modules"),
    path.join(scriptDir, "..", "..", "node_modules"),
    path.join(process.cwd(), "node_modules"),
  );

  const roots = [];
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate) && !roots.includes(candidate)) {
        roots.push(candidate);
      }
    } catch {
      // Unreadable candidate - skip it.
    }
  }

  return roots;
}

// Resolve a bare module request against one node_modules root.
function resolveFromRoot(root, request) {
  const modulePath = path.join(root, request);

  try {
    const packageJsonPath = path.join(modulePath, "package.json");
    if (fs.existsSync(packageJsonPath)) {
      const pkg = JSON.parse(fs.readFileSync(packageJsonPath, "utf8"));
      const mainCandidates = [];
      if (pkg.main) {
        mainCandidates.push(
          path.resolve(modulePath, pkg.main),
          path.resolve(modulePath, pkg.main) + ".js",
          path.resolve(modulePath, pkg.main, "index.js"),
        );
      }
      mainCandidates.push(path.join(modulePath, "index.js"));
      for (const mainPath of mainCandidates) {
        if (fs.existsSync(mainPath) && fs.statSync(mainPath).isFile()) {
          return mainPath;
        }
      }
    }

    const indexPath = path.join(modulePath, "index.js");
    if (fs.existsSync(indexPath)) {
      return indexPath;
    }

    const filePath = modulePath + ".js";
    if (fs.existsSync(filePath)) {
      return filePath;
    }
  } catch {
    // Fall through to the next root.
  }

  return null;
}

// Setup module resolution for packaged apps
function setupModuleResolution() {
  const roots = findModuleRoots();
  if (roots.length === 0) {
    return;
  }

  const originalResolve = Module._resolveFilename;
  Module._resolveFilename = function (request, parent) {
    try {
      return originalResolve.apply(this, arguments);
    } catch (err) {
      if (err.code !== "MODULE_NOT_FOUND" || request.startsWith(".") || path.isAbsolute(request)) {
        throw err;
      }
      for (const root of roots) {
        const resolved = resolveFromRoot(root, request);
        if (resolved) {
          return resolved;
        }
      }
      throw err;
    }
  };

  // path.delimiter, not ":" - on Windows the separator is ";" and joining
  // with ":" produced a NODE_PATH that node silently ignored.
  const existing = process.env.NODE_PATH
    ? process.env.NODE_PATH.split(path.delimiter).filter(Boolean)
    : [];
  for (const root of roots) {
    if (!existing.includes(root)) {
      existing.unshift(root);
    }
  }
  process.env.NODE_PATH = existing.join(path.delimiter);
  Module._initPaths();
}

setupModuleResolution();

const yaml = require("js-yaml");
let loggerModule;
try {
  loggerModule = require("./logger");
} catch (error) {
  throw new Error(
    `[Bootstrap Core] Failed to load logger module: ${error.message}`,
  );
}

// Constants
const CONSTANTS = {
  DEFAULTS: {
    // 3.12 is the floor for the pinned stack: numpy 2.5 dropped 3.11.
    // Catching this here gives a clear message instead of an opaque pip
    // resolution failure several minutes into the install.
    MIN_PYTHON_VERSION: "3.12",
    APP_NAME: "cudaweb",
    CRITICAL_PACKAGES: ["torch", "transformers", "peft", "accelerate"],
  },
};

// Config cache
let cachedConfig = null;
let cachedPlatformConfig = null;

/**
 * Get platform key from process.platform
 */
function getPlatformKey() {
  const platform = process.platform;
  if (platform === "win32") return "windows";
  if (platform === "darwin") return "darwin";
  return "linux";
}

/**
 * Find build-config.yaml file
 */
function findConfigFile() {
  if (process.env.RESOURCES_PATH) {
    const configPath = path.join(
      process.env.RESOURCES_PATH,
      "build-config.yaml",
    );
    if (fs.existsSync(configPath)) {
      return configPath;
    }
  }

  const searchPaths = [
    path.resolve(__dirname, "..", "build-config.yaml"),
    path.resolve(__dirname, "../../build-config.yaml"),
    path.join(process.cwd(), "build-config.yaml"),
  ];

  for (const searchPath of searchPaths) {
    if (fs.existsSync(searchPath)) {
      return searchPath;
    }
  }

  return null;
}

/**
 * Load YAML configuration
 */
function loadConfig(forceReload = false) {
  if (cachedConfig && !forceReload) return cachedConfig;

  try {
    const configPath = findConfigFile();
    if (configPath) {
      const fileContents = fs.readFileSync(configPath, "utf8");
      cachedConfig = yaml.load(fileContents);
      const platformKey = getPlatformKey();
      cachedPlatformConfig = cachedConfig.platforms[platformKey];
      return cachedConfig;
    }
  } catch (error) {
    console.error(`[Bootstrap Core] Could not load config: ${error.message}`);
  }

  return null;
}

/**
 * Invalidate config cache
 */
function invalidateConfigCache() {
  cachedConfig = null;
  cachedPlatformConfig = null;
}

/**
 * Get runtime directory
 */
function getRuntimeDir() {
  // Use runtime dir from env when set by runtime manager so venv is always created where the app expects it
  const envRuntimeDir = process.env.CUDAWEB_RUNTIME_DIR;
  if (envRuntimeDir && typeof envRuntimeDir === "string" && envRuntimeDir.trim()) {
    let dir = path.normalize(envRuntimeDir.trim());
    if (dir.startsWith("~")) {
      dir = path.join(os.homedir(), dir.slice(1));
    }
    return dir;
  }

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

    return runtimePath.replace(/[/\\]venv$/, "");
  }

  const appName = CONSTANTS.DEFAULTS.APP_NAME;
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

/**
 * Get venv directory path
 */
function getVenvDir() {
  return path.join(getRuntimeDir(), "venv");
}

/**
 * Get venv Python path
 */
function getVenvPythonPath() {
  const venvDir = getVenvDir();
  loadConfig();

  if (cachedPlatformConfig && cachedPlatformConfig.venv_bin_dir) {
    const binDir = cachedPlatformConfig.venv_bin_dir;
    const pythonName = process.platform === "win32" ? "python.exe" : "python3";
    return path.normalize(path.join(venvDir, binDir, pythonName));
  }

  const defaultBinDir = process.platform === "win32" ? "Scripts" : "bin";
  const pythonName = process.platform === "win32" ? "python.exe" : "python3";
  return path.normalize(path.join(venvDir, defaultBinDir, pythonName));
}

/**
 * Get venv pip path
 */
function getVenvPipPath() {
  const venvDir = getVenvDir();
  loadConfig();

  if (cachedPlatformConfig && cachedPlatformConfig.venv_bin_dir) {
    const binDir = cachedPlatformConfig.venv_bin_dir;
    const pipName = process.platform === "win32" ? "pip.exe" : "pip";
    return path.normalize(path.join(venvDir, binDir, pipName));
  }

  const defaultBinDir = process.platform === "win32" ? "Scripts" : "bin";
  const pipName = process.platform === "win32" ? "pip.exe" : "pip";
  return path.normalize(path.join(venvDir, defaultBinDir, pipName));
}

/**
 * Parse Python version
 */
function parsePythonVersion(output) {
  const match = output.match(/Python (\d+)\.(\d+)/);
  if (!match) return null;
  return { major: Number(match[1]), minor: Number(match[2]) };
}

/**
 * Check if Python version meets minimum requirement
 */
function isValidPythonVersion(version, minVersion) {
  if (!version) return false;
  const [minMajor, minMinor] = minVersion.split(".").map(Number);
  return (
    version.major > minMajor ||
    (version.major === minMajor && version.minor >= minMinor)
  );
}

/**
 * Check if a Python executable has the venv module
 */
function pythonHasVenv(pythonPath) {
  try {
    const result = spawnSync(pythonPath, ["-c", "import venv"], {
      encoding: "utf8",
      timeout: 10000,
      stdio: ["ignore", "pipe", "pipe"],
    });
    return result.status === 0;
  } catch (error) {
    return false;
  }
}

/**
 * Get bundled Python path
 */
function getBundledPythonPath(logger) {
  const platform = process.platform;
  const arch = process.arch === "arm64" ? "arm64" : "x64";
  const platformKey = `${platform}-${arch}`;

  // Prefer runtime Python path from main process (writable copy; avoids hang from DMG)
  const envPath = process.env.CUDAWEB_RUNTIME_PYTHON_PATH?.trim();
  if (envPath && fs.existsSync(envPath)) {
    try {
      const result = spawnSync(envPath, ["--version"], {
        encoding: "utf8",
        timeout: 10000,
      });
      if (result.status === 0) {
        // Verify it has the venv module (required for venv creation)
        if (pythonHasVenv(envPath)) {
          if (logger) {
            logger.info(`Using runtime Python: ${envPath}`);
          }
          return envPath;
        } else if (logger) {
          logger.warn(`Runtime Python at ${envPath} missing venv module, skipping`);
        }
      }
    } catch (error) {
      // Fall through to bundle/app-bundle logic
    }
  }

  loadConfig();

  let resourcesDir;
  if (process.env.RESOURCES_PATH) {
    resourcesDir = process.env.RESOURCES_PATH;
  } else {
    resourcesDir = path.resolve(__dirname, "..");
  }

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

  let bundledPythonPath;
  if (platform === "win32") {
    bundledPythonPath = path.join(bundledDir, "python.exe");
  } else {
    bundledPythonPath = path.join(bundledDir, "bin", "python3");
  }

  if (fs.existsSync(bundledPythonPath)) {
    try {
      const result = spawnSync(bundledPythonPath, ["--version"], {
        encoding: "utf8",
        timeout: 10000,
      });
      if (result.status === 0) {
        // Verify it has the venv module (required for venv creation)
        if (pythonHasVenv(bundledPythonPath)) {
          if (logger) {
            logger.info(`Using bundled Python: ${bundledPythonPath}`);
          }
          return bundledPythonPath;
        } else if (logger) {
          logger.warn(`Bundled Python at ${bundledPythonPath} missing venv module, skipping`);
        }
      }
    } catch (error) {
      // Continue to fallback
    }
  }

  return null;
}

/**
 * Find Python executable (simplified - no architecture checks)
 */
/**
 * Probe one interpreter and return its version, or null.
 *
 * Spawns rather than stat-ing, because a bare name like "python" has to be
 * resolved through PATH, and because a path existing tells us nothing about
 * whether it runs.
 */
function probePython(command, args, minVersion, logger) {
  try {
    const result = spawnSync(command, [...(args || []), "--version"], {
      encoding: "utf8",
      timeout: 10000,
      windowsHide: true,
    });
    if (result.status !== 0) return null;

    const text = `${result.stdout || ""}${result.stderr || ""}`;

    // Windows ships an App Execution Alias at
    // %LOCALAPPDATA%\Microsoft\WindowsApps\python.exe that just opens the
    // Microsoft Store. It exits 0 and prints nothing useful, so version
    // parsing is the only reliable way to reject it.
    const version = parsePythonVersion(text);
    if (!version) return null;
    if (!isValidPythonVersion(version, minVersion)) {
      if (logger) {
        logger.info(
          `Skipping Python ${version.major}.${version.minor} at ${command} (need ${minVersion}+)`
        );
      }
      return null;
    }
    return version;
  } catch (error) {
    return null;
  }
}

/**
 * Every place a real Python might live on Windows.
 *
 * The previous implementation used candidates ["python", "python3", "py"] and
 * guarded each with fs.existsSync(), which is never true for a bare command
 * name - so the whole loop was dead code and discovery fell through to
 * `where python`. On a stock Windows 11 that returns the Store alias stub,
 * which is not an interpreter, so a machine with a perfectly good per-user
 * Python 3.12 reported "No suitable Python 3.8+ installation found".
 */
function windowsPythonCandidates() {
  const out = [];
  const roots = [
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, "Programs", "Python"),
    process.env.ProgramFiles && path.join(process.env.ProgramFiles, ""),
    process.env["ProgramFiles(x86)"],
    "C:\\",
  ].filter(Boolean);

  for (const root of roots) {
    try {
      if (!fs.existsSync(root)) continue;
      for (const entry of fs.readdirSync(root)) {
        if (!/^Python3\d*$/i.test(entry)) continue;
        const exe = path.join(root, entry, "python.exe");
        if (fs.existsSync(exe)) out.push(exe);
      }
    } catch (_) {
      // Unreadable directory - keep looking.
    }
  }

  // Newest first: Python312 should beat Python39.
  out.sort().reverse();
  return out;
}

function findPython(logger) {
  loadConfig();

  // Bundled runtime wins when we ship one.
  const bundledPython = getBundledPythonPath(logger);
  if (bundledPython) {
    return bundledPython;
  }

  const platform = process.platform;
  const minVersion =
    cachedConfig && cachedConfig.python
      ? cachedConfig.python.min_version
      : CONSTANTS.DEFAULTS.MIN_PYTHON_VERSION;

  // Each entry is [command, extraArgs]. extraArgs exists for the `py`
  // launcher, which needs -3 to select an interpreter.
  let candidates = [];

  if (cachedPlatformConfig && cachedPlatformConfig.python_search_paths) {
    candidates = cachedPlatformConfig.python_search_paths.map((p) => [p, []]);
  }

  if (platform === "win32") {
    candidates.push(
      // Concrete installs first - unambiguous and immune to PATH state.
      ...windowsPythonCandidates().map((p) => [p, []]),
      // The py launcher understands every registered install.
      ["py", ["-3.13"]],
      ["py", ["-3.12"]],
      ["py", ["-3"]],
      // Finally the PATH names.
      ["python", []],
      ["python3", []]
    );
  } else if (platform === "darwin") {
    candidates.push(
      ["/opt/homebrew/bin/python3", []],
      ["/usr/local/bin/python3", []],
      ["/usr/bin/python3", []],
      ["python3", []]
    );
  } else {
    candidates.push(
      ["/usr/bin/python3", []],
      ["/usr/local/bin/python3", []],
      ["python3", []]
    );
  }

  const tried = [];
  for (const [command, args] of candidates) {
    // Only stat absolute paths; bare names must go through PATH resolution,
    // which spawnSync does for us.
    if (path.isAbsolute(command) && !fs.existsSync(command)) continue;

    const version = probePython(command, args, minVersion, logger);
    tried.push(`${command}${args.length ? " " + args.join(" ") : ""}`);
    if (version) {
      const full = [command, ...args];
      if (logger) {
        logger.info(
          `Found Python ${version.major}.${version.minor} via: ${full.join(" ")}`
        );
      }
      // The rest of the bootstrap expects a single string it can spawn.
      // For the py launcher we must keep the selector attached.
      return args.length ? full.join(" ") : command;
    }
  }

  throw new Error(
    `No suitable Python ${minVersion}+ installation found. Tried: ` +
      `${tried.join(", ")}. Install Python ${minVersion}+ from ` +
      `https://www.python.org/downloads/ and make sure "Add Python to PATH" ` +
      `is checked.`
  );
}

/**
 * Clear venv directory
 */
function clearVenv(logger) {
  const venvDir = getVenvDir();

  if (!fs.existsSync(venvDir)) {
    if (logger) {
      logger.info("Virtual environment does not exist, nothing to clear");
    }
    return false;
  }

  if (logger) {
    logger.info(`Removing virtual environment at ${venvDir}...`);
  }

  // Windows will not delete a file another process still has open, and a pip
  // that was just killed leaves handles behind for a moment. A single rmSync
  // therefore fails with EPERM - which is what turned one interrupted install
  // into three dead retries, because every retry began by trying to remove the
  // same locked directory and gave up on the same error.
  //
  // Retry briefly, then stop trying to delete it at all: renaming a locked
  // directory aside succeeds where deleting it does not, which unblocks the
  // rebuild immediately and leaves the debris to be cleaned up later.
  const attempts = 5;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      fs.rmSync(venvDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 300 });
      if (logger) {
        logger.info("Virtual environment removed successfully");
      }
      return true;
    } catch (error) {
      const locked = error.code === "EPERM" || error.code === "EBUSY" || error.code === "ENOTEMPTY";
      if (!locked) {
        if (logger) {
          logger.error(`Failed to remove virtual environment: ${error.message}`);
        }
        throw new Error(`Failed to clear virtual environment: ${error.message}`);
      }

      if (attempt < attempts) {
        if (logger) {
          logger.info(
            `Virtual environment is still in use (${error.code}); waiting for handles to close ` +
              `(attempt ${attempt}/${attempts})...`,
          );
        }
        const wait = Date.now() + attempt * 1000;
        while (Date.now() < wait) {
          // Deliberately synchronous: this runs inside the bootstrap's own
          // sequential flow, and yielding here would let the caller proceed
          // to create a venv in a directory that still exists.
        }
        continue;
      }

      // Still locked. Move it out of the way instead of deleting it.
      try {
        const aside = `${venvDir}.stale-${Date.now()}`;
        fs.renameSync(venvDir, aside);
        if (logger) {
          logger.warn(
            `Could not delete the old environment because a process still holds it open. ` +
              `Moved it to ${aside} and continuing; it can be deleted later.`,
          );
        }
        return true;
      } catch (renameError) {
        if (logger) {
          logger.error(
            `Failed to remove or move the virtual environment: ${error.message} ` +
              `(rename also failed: ${renameError.message})`,
          );
        }
        throw new Error(
          `Failed to clear virtual environment: ${error.message}. ` +
            "A process is still using it - closing cudaweb completely and reopening usually releases it.",
        );
      }
    }
  }

  return true;
}

/**
 * Create virtual environment (simplified)
 */
async function createVenv(pythonPath, logger) {
  loadConfig();

  const venvDir = getVenvDir();
  const runtimeDir = getRuntimeDir();

  // Remove existing venv if it exists
  if (fs.existsSync(venvDir)) {
    if (logger) {
      logger.warn("Removing existing venv directory...");
    }
    try {
      fs.rmSync(venvDir, { recursive: true, force: true });
      if (logger) {
        logger.info("Existing venv directory removed");
      }
    } catch (error) {
      if (logger) {
        logger.error(`Failed to remove existing venv: ${error.message}`);
      }
      throw new Error(`Failed to remove existing venv: ${error.message}`);
    }
  }

  // Create runtime directory
  if (!fs.existsSync(runtimeDir)) {
    if (logger) {
      logger.info(`Creating runtime directory: ${runtimeDir}`);
    }
    try {
      fs.mkdirSync(runtimeDir, { recursive: true });
      if (logger) {
        logger.info("Runtime directory created");
      }
    } catch (error) {
      if (logger) {
        logger.error(`Failed to create runtime directory: ${error.message}`);
      }
      throw new Error(`Failed to create runtime directory: ${error.message}`);
    }
  }

  if (logger) {
    logger.info(`Creating virtual environment at ${venvDir}...`);
  }

  // Verify Python exists
  if (!fs.existsSync(pythonPath)) {
    throw new Error(`Python executable not found at: ${pythonPath}`);
  }

  // Get venv creation options from config
  const venvOptions =
    cachedConfig &&
    cachedConfig.python &&
    cachedConfig.python.venv &&
    cachedConfig.python.venv.create_options
      ? cachedConfig.python.venv.create_options
      : [];

  // On darwin, use --symlinks to avoid ensurepip SIGABRT (copied venv python can't resolve @executable_path dylibs).
  // On Windows/Linux use --copies to avoid symlink issues.
  if (!venvOptions.includes("--copies") && !venvOptions.includes("--symlinks")) {
    venvOptions.push(getPlatformKey() === "darwin" ? "--symlinks" : "--copies");
  }

  const args = ["-m", "venv", venvDir, ...venvOptions];

  return new Promise((resolve, reject) => {
    const spawnOptions = {
      stdio: logger && logger.verbose ? "inherit" : ["ignore", "pipe", "pipe"],
      encoding: "utf8",
      windowsHide: true,
    };

    const venvProcess = spawn(pythonPath, args, spawnOptions);

    let stdout = "";
    let stderr = "";

    if (!logger || !logger.verbose) {
      venvProcess.stdout?.on("data", (data) => {
        const output = data.toString();
        stdout += output;
        if (logger) {
          logger.log(output);
        }
      });

      venvProcess.stderr?.on("data", (data) => {
        const output = data.toString();
        stderr += output;
        if (logger) {
          logger.log(output);
        }
      });
    }

    venvProcess.on("close", (code) => {
      if (code !== 0) {
        const errorMsg = stderr || stdout || `Exit code ${code}`;
        const fullError = `Python venv creation failed with exit code ${code}: ${errorMsg.substring(0, 500)}`;
        if (logger) {
          logger.error(fullError);
        }
        // Clean up venv dir on failure
        if (fs.existsSync(venvDir)) {
          try {
            fs.rmSync(venvDir, { recursive: true, force: true });
          } catch (cleanupErr) {
            // Ignore cleanup errors
          }
        }
        reject(new Error(fullError));
      } else {
        // Verify venv was actually created
        const venvPythonPath = getVenvPythonPath();
        if (!fs.existsSync(venvPythonPath)) {
          const error =
            `Venv creation reported success but Python not found at: ${venvPythonPath}. ` +
            `Venv dir exists: ${fs.existsSync(venvDir)}`;
          if (logger) {
            logger.error(`[Venv Creation] ${error}`);
          }
          // Clean up venv dir
          if (fs.existsSync(venvDir)) {
            try {
              fs.rmSync(venvDir, { recursive: true, force: true });
            } catch (cleanupErr) {
              // Ignore cleanup errors
            }
          }
          reject(new Error(error));
          return;
        }

        if (logger) {
          logger.info(`Virtual environment created successfully at ${venvDir}`);
        }
        resolve();
      }
    });

    venvProcess.on("error", (err) => {
      reject(new Error(`Failed to create venv: ${err.message}`));
    });
  });
}

/**
 * Check if venv is valid - SINGLE SOURCE OF TRUTH
 * Uses single import test to verify all packages
 */
async function isVenvValid(logger) {
  const pythonPath = getVenvPythonPath();
  if (!fs.existsSync(pythonPath)) {
    return false;
  }

  // Single import test - this is the ONLY verification
  loadConfig();
  const packages =
    cachedConfig &&
    cachedConfig.packages &&
    cachedConfig.packages.cpu &&
    cachedConfig.packages.cpu.critical_packages
      ? cachedConfig.packages.cpu.critical_packages
          .map((p) => p.split(/[>=<]/)[0].trim())
      : CONSTANTS.DEFAULTS.CRITICAL_PACKAGES;

  // Symbols the app actually calls, not module names. transformers 5's
  // __init__ is a lazy loader, so `import transformers` succeeds against an
  // install that is still being written - which is how a runtime got declared
  // ready and then failed on "cannot import name 'AutoConfig'".
  const { probeSource } = require("./runtime-probe");
  const importCmd = probeSource();

  return new Promise((resolve) => {
    const process = spawn(pythonPath, ["-c", importCmd], {
      stdio: "pipe",
      timeout: 60000, // 60s timeout
    });

    process.on("close", (code) => {
      resolve(code === 0);
    });

    process.on("error", () => {
      resolve(false);
    });
  });
}

/**
 * Find requirements file
 */
function findRequirementsFile(reqFile) {
  if (process.env.RESOURCES_PATH) {
    const resourcesPath = path.join(process.env.RESOURCES_PATH, reqFile);
    if (fs.existsSync(resourcesPath)) {
      return resourcesPath;
    }
  }

  const scriptDir = __dirname;
  const searchPaths = [
    path.join(scriptDir, "..", reqFile),
    path.join(scriptDir, "../../", reqFile),
    path.join(process.cwd(), reqFile),
  ];

  for (const searchPath of searchPaths) {
    if (fs.existsSync(searchPath)) {
      return searchPath;
    }
  }

  return null;
}

/**
 * Is there a usable NVIDIA GPU on this machine?
 *
 * Runs at bootstrap time, which is the moment that matters: it decides whether
 * we install CUDA PyTorch (~3 GB from download.pytorch.org) or the CPU build.
 *
 * Deliberately NOT done in the installer. A 32-bit NSIS stub cannot see
 * System32 on 64-bit Windows because of WOW64 redirection, so nvidia-smi
 * appears missing there; and install time is too early to be useful anyway.
 *
 * @returns {{available: boolean, name: string|null, driver: string|null}}
 */
function detectNvidiaForBootstrap(logger) {
  const candidates = [];
  if (process.platform === "win32") {
    // Sysnative is the un-redirected view of System32. Harmless on a 64-bit
    // process, essential on a 32-bit one.
    if (process.env.WINDIR) {
      candidates.push(path.join(process.env.WINDIR, "Sysnative", "nvidia-smi.exe"));
      candidates.push(path.join(process.env.WINDIR, "System32", "nvidia-smi.exe"));
    }
  }
  candidates.push("nvidia-smi");

  for (const cmd of candidates) {
    if (path.isAbsolute(cmd) && !fs.existsSync(cmd)) continue;
    try {
      const res = spawnSync(
        cmd,
        ["--query-gpu=name,driver_version", "--format=csv,noheader"],
        { encoding: "utf8", timeout: 10000, windowsHide: true },
      );
      if (res.status !== 0) continue;
      const line = String(res.stdout || "").trim().split("\n")[0];
      if (!line) continue;
      const [name, driver] = line.split(",").map((x) => x.trim());
      if (!name) continue;
      if (logger) logger.info(`NVIDIA GPU detected: ${name} (driver ${driver})`);
      return { available: true, name, driver };
    } catch (_) {
      // try the next candidate
    }
  }

  if (logger) {
    logger.info("No NVIDIA GPU detected - installing the CPU package set");
  }
  return { available: false, name: null, driver: null };
}

/**
 * Get requirements file path.
 *
 * This used to hardcode packages.cpu.requirements_file, so EVERY install got
 * CPU-only PyTorch regardless of hardware - meaning local fine-tuning ran on
 * the CPU even on a machine with a perfectly good NVIDIA card. build-config.yaml
 * has always defined a cuda variant; nothing ever selected it.
 */
function getRequirementsFilePath(logger) {
  loadConfig();

  if (!cachedConfig || !cachedConfig.packages) {
    throw new Error(
      "YAML configuration not loaded - cannot determine requirements file",
    );
  }

  const gpu = detectNvidiaForBootstrap(logger);
  const variant = gpu.available && cachedConfig.packages.cuda ? "cuda" : "cpu";
  const section = cachedConfig.packages[variant] || cachedConfig.packages.cpu;

  if (!section || !section.requirements_file) {
    throw new Error(
      `YAML configuration has no packages.${variant}.requirements_file`,
    );
  }

  const reqFile = section.requirements_file;
  const reqPath = findRequirementsFile(reqFile);

  if (!reqPath) {
    throw new Error(
      `Requirements file not found: ${reqFile}. This file should be bundled with the app.`,
    );
  }

  if (logger) {
    logger.info(
      `Installing the ${variant.toUpperCase()} package set from ${reqFile}` +
        (variant === "cuda"
          ? " (this pulls ~3 GB of CUDA wheels and will take a while)"
          : ""),
    );
  }

  return reqPath;
}

/**
 * Install packages - ATOMIC (all or nothing)
 */
async function installPackages(logger) {
  const pipPath = getVenvPipPath();
  const requirementsFile = getRequirementsFilePath(logger);

  if (logger) {
    logger.info("Installing packages (this may take several minutes)...");
  }

  // Flags chosen for a 3 GB install over a home connection, not for tidiness.
  //
  //   --prefer-binary          never pick an sdist over a wheel. Without it a
  //                            single package whose newest release has no
  //                            Windows wheel yet drags in a source build that
  //                            needs a compiler this machine does not have -
  //                            twenty minutes to arrive at a failure.
  //   --retries / --timeout    download.pytorch.org serves the largest wheels
  //                            here and a stalled socket is the ordinary
  //                            failure. pip's default of 5s/5 retries gives up
  //                            on connections that would have recovered.
  //   --no-input               there is no console attached; a prompt is a hang.
  //   --disable-pip-version-check  one fewer network round trip before the
  //                            work starts, and one fewer irrelevant warning
  //                            in a log people read when something is wrong.
  const pipArgs = [
    "install",
    "--prefer-binary",
    "--retries", "10",
    "--timeout", "60",
    "--no-input",
    "--disable-pip-version-check",
    "-r",
    requirementsFile,
  ];

  return new Promise((resolve, reject) => {
    const child = spawn(pipPath, pipArgs, {
      // Piped, always.
      //
      // This used to inherit when a logger was present, which meant
      // `child.stderr` was null and the `stderr` collected below stayed empty -
      // so every pip failure was reported as a bare "exit code N" with the
      // reason pip had just printed thrown away. Piping and forwarding keeps
      // the output visible AND keeps a copy to explain a failure with.
      stdio: "pipe",
      // No console window. Without this the install pops a second window that
      // looks like a stray terminal, and closing it kills pip - which exits
      // 0xC000013A and gets reported as a package failure.
      windowsHide: true,
      // No timeout here on purpose. The runtime manager already enforces an
      // idle deadline that a live download keeps resetting; a second, fixed
      // deadline competing with it is how a 3GB install gets killed while it
      // is still making progress.
    });

    let stderr = "";
    let lastOutputAt = Date.now();

    // A pip install can go minutes between lines while a wheel downloads, and
    // an install that has genuinely wedged looks exactly the same from here.
    // Saying how long it has been quiet, and what it was last doing, is the
    // difference between "still working" and twenty minutes of nothing.
    let lastLine = "starting";
    const heartbeat = setInterval(() => {
      const quiet = Math.round((Date.now() - lastOutputAt) / 1000);
      if (quiet >= 60 && logger) {
        logger.info(
          `[heartbeat] pip has printed nothing for ${quiet}s. Last line: ${lastLine.slice(0, 160)}`
        );
      }
    }, 60000);

    const note = (data, isError) => {
      const text = data.toString();
      lastOutputAt = Date.now();
      const trimmed = text.trim();
      if (trimmed) lastLine = trimmed.split("\n").pop();
      if (isError) stderr += text;
      // Forwarded so the progress dialog and the bootstrap log still see it,
      // which is what "inherit" was buying before.
      if (isError) {
        globalThis.process.stderr.write(text);
      } else {
        globalThis.process.stdout.write(text);
      }
    };

    child.stdout?.on("data", (d) => note(d, false));
    child.stderr?.on("data", (d) => note(d, true));

    const process = child;
    const finish = () => clearInterval(heartbeat);

    process.on("close", (code) => {
      finish();
      if (code === 0) {
        if (logger) {
          logger.info("Package installation completed");
        }
        resolve();
      } else {
        // pip's own last words, not just the number it exited with.
        const errorMsg = stderr.trim().slice(-1500) || `Exit code ${code}`;
        reject(new Error(`pip install failed with exit code ${code}: ${errorMsg}`));
      }
    });

    process.on("error", (err) => {
      finish();
      reject(new Error(`Failed to spawn pip install: ${err.message}`));
    });
  });
}

/**
 * Verify packages - SINGLE VERIFICATION METHOD
 */
async function verifyPackages(logger) {
  const pythonPath = getVenvPythonPath();
  
  loadConfig();
  const packages =
    cachedConfig &&
    cachedConfig.packages &&
    cachedConfig.packages.cpu &&
    cachedConfig.packages.cpu.critical_packages
      ? cachedConfig.packages.cpu.critical_packages
          .map((p) => p.split(/[>=<]/)[0].trim())
      : CONSTANTS.DEFAULTS.CRITICAL_PACKAGES;

  // Symbols the app actually calls, not module names. transformers 5's
  // __init__ is a lazy loader, so `import transformers` succeeds against an
  // install that is still being written - which is how a runtime got declared
  // ready and then failed on "cannot import name 'AutoConfig'".
  const { probeSource } = require("./runtime-probe");
  const importCmd = probeSource();

  if (logger) {
    logger.info("Verifying packages...");
  }

  return new Promise((resolve, reject) => {
    const process = spawn(pythonPath, ["-c", importCmd], {
      stdio: "pipe",
      timeout: 60000, // 60s timeout
    });

    let stderr = "";
    process.stderr?.on("data", (data) => {
      stderr += data.toString();
    });

    process.on("close", (code) => {
      if (code === 0) {
        if (logger) {
          logger.info("All packages verified successfully");
        }
        resolve();
      } else {
        const errorMsg = stderr.substring(0, 500) || `Exit code ${code}`;
        reject(new Error(`Package verification failed: ${errorMsg}`));
      }
    });

    process.on("error", (err) => {
      reject(new Error(`Failed to verify packages: ${err.message}`));
    });
  });
}

/**
 * Setup logger
 */
function setupLogger(options) {
  const { logFile = null, quiet = false, verbose = false } = options;
  return loggerModule.getLogger({ logFile, quiet, verbose });
}

/**
 * Main bootstrap function - SIMPLIFIED with retry logic
 */
async function runBootstrap(options = {}) {
  const logger = setupLogger(options);
  const maxRetries = options.maxRetries || 3;
  const venvDir = getVenvDir();

  // Check if venv is valid (single source of truth)
  if (!options.force && (await isVenvValid(logger))) {
    logger.info("Bootstrap already completed, skipping...");
    return { success: true, skipped: true };
  }

  // Retry loop with failure handling.
  //
  // A RETRY DOES NOT START OVER.
  //
  // This cleared the venv at the top of every attempt, so a socket that
  // dropped nine tenths of the way through a 3 GB CUDA install threw away
  // every wheel already unpacked and began again - three times, on a machine
  // whose owner had just installed the app and was watching it appear to do
  // nothing for an hour. It is also the reason a freshly installed machine
  // cannot take a share of a model for so long, which is the failure that sent
  // us here.
  //
  // pip is idempotent: run against a partly populated venv it resolves what is
  // already satisfied in seconds and downloads only what is missing. So the
  // second attempt RESUMES. Only when a resumed install fails too is the venv
  // itself suspect, and only then is it cleared - a corrupt venv is real (see
  // check-venv-corruption.js), it is just not the first thing to assume.
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      logger.info(`Starting bootstrap (attempt ${attempt}/${maxRetries})...`);

      const startClean = attempt > 2 || options.force || !fs.existsSync(getVenvPythonPath());
      if (startClean && fs.existsSync(venvDir)) {
        logger.info("Removing existing venv...");
        clearVenv(logger);
      } else if (attempt > 1) {
        logger.info(
          "Resuming into the existing venv - packages already installed will be skipped.",
        );
      }

      if (!fs.existsSync(getVenvPythonPath())) {
        // Find Python
        const pythonPath = findPython(logger);

        // Create venv
        logger.info("Creating virtual environment...");
        await createVenv(pythonPath, logger);
      }

      // Install packages (atomic - all or nothing)
      try {
        logger.info("Installing packages...");
        await installPackages(logger);
      } catch (installError) {
        logger.error(`Package installation failed: ${installError.message}`);
        throw installError; // Re-throw to trigger retry
      }

      // Verify (single import test)
      try {
        await verifyPackages(logger);
      } catch (verifyError) {
        logger.error(`Package verification failed: ${verifyError.message}`);
        throw verifyError; // Re-throw to trigger retry
      }

      logger.info("Bootstrap completed successfully!");
      return { success: true, skipped: false };
    } catch (error) {
      logger.error(`Attempt ${attempt} failed: ${error.message}`);

      // The venv is deliberately LEFT IN PLACE for the next attempt: what is
      // already downloaded and unpacked is the expensive part, and pip will
      // skip it. It is cleared at the top of the third attempt, when resuming
      // has been tried and the venv is the remaining suspect - and after the
      // last one, so a half-built runtime is not left looking usable.
      const lastAttempt = attempt >= maxRetries;
      if (lastAttempt && fs.existsSync(venvDir)) {
        try {
          clearVenv(logger);
        } catch (cleanupError) {
          logger.warn(`Failed to cleanup venv: ${cleanupError.message}`);
        }
      }

      // Check if we should retry
      if (attempt < maxRetries) {
        // Simple exponential backoff
        const backoffMs = Math.min(1000 * Math.pow(2, attempt - 1), 16000);
        logger.info(`Retrying in ${backoffMs / 1000}s...`);
        await new Promise((resolve) => setTimeout(resolve, backoffMs));
      } else {
        // All retries exhausted
        logger.error(
          `Bootstrap failed after ${maxRetries} attempts: ${error.message}. No more retries.`,
        );
        throw error;
      }
    }
  }
}

// Export functions for use by bootstrap scripts
module.exports = {
  loadConfig,
  invalidateConfigCache,
  getRuntimeDir,
  getVenvDir,
  getVenvPythonPath,
  getVenvPipPath,
  findPython,
  isVenvValid,
  clearVenv,
  createVenv,
  getRequirementsFilePath,
  installPackages,
  verifyPackages,
  runBootstrap,
};

// If run directly, execute bootstrap
if (require.main === module) {
  const args = process.argv.slice(2);
  const options = {
    quiet: args.includes("--quiet"),
    verbose: args.includes("--verbose"),
    force: args.includes("--force"),
    logFile: (() => {
      const logIndex = args.indexOf("--log-file");
      return logIndex !== -1 && args[logIndex + 1]
        ? args[logIndex + 1]
        : null;
    })(),
  };

  runBootstrap(options)
    .then((result) => {
      process.exit(result.success ? 0 : 1);
    })
    .catch((error) => {
      const msg = `[Bootstrap Core ERROR] ${error.message}`;
      process.stderr.write(msg + "\n", "utf8", () => {
        process.exit(1);
      });
    });
}
