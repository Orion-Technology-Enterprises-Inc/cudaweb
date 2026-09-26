# When is `build-config.yaml` Used?

This document explains all the scenarios and contexts where `build-config.yaml` is loaded and used in the CudaWeb application.

---

## Overview

`build-config.yaml` is a **centralized configuration file** that is used throughout the application lifecycle:
- **Development:** Python environment setup
- **Build:** Configuration validation and bundling
- **Runtime:** Python detection, venv creation, and package installation

---

## Usage Scenarios

### 1. **Development Setup** (First-Time Developer Setup)

**When:** Developer runs setup scripts to prepare their development environment

**Scripts:**
- `setup-python-venv.sh` (Linux/macOS)
- `setup-python-venv.bat` (Windows)
- `scripts/setup-python-from-yaml.js` (Direct Node.js usage)

**What it reads:**
- `python.min_version` - Minimum Python version required
- `python.recommended_version` - Recommended Python version
- `python.venv.path` - Where to create the venv
- `python.venv.create_options` - Options for `python -m venv`
- `python.venv.upgrade_pip` - Whether to upgrade pip
- `packages.cpu.requirements_file` - Which requirements file to use
- `packages.cpu.critical_packages` - Packages to verify after installation
- `platforms.{platform}.python_cmd` - Python command name for platform
- `platforms.{platform}.python_search_paths` - Where to search for Python
- `platforms.{platform}.venv_python` - Path pattern for venv Python

**Example:**
```bash
# Developer runs:
./setup-python-venv.sh

# Script reads build-config.yaml to:
# - Find Python (using python_search_paths)
# - Create venv at python/venv (from venv.path)
# - Install packages from python/requirements.txt
# - Verify torch, transformers, etc. are installed
```

---

### 2. **Build Process** (Creating Distribution)

**When:** During the build process before packaging

**Scripts:**
- `scripts/pre-build-check.js` - Validates configuration
- `scripts/setup-python-bundle.js` - Sets up Python archives
- `package.json` build scripts - Includes config in distribution

**What it reads:**
- `python.bundled.enabled` - Whether to bundle Python
- `python.bundled.archives_path` - Where Python archives are stored
- `python.bundled.extracted_path` - Where to extract Python
- `platforms.{platform}.bundled_python` - Path to bundled Python executable

**What happens:**
1. Build script checks if Python archives exist
2. If missing, downloads Python archives to `python/bundled/archives/`
3. Config file is included in `extraResources` in `package.json`
4. Bundled with the application for runtime use

**Example:**
```bash
# Build command:
pnpm electron-build-mac

# During build:
# 1. setup-python-bundle.js reads build-config.yaml
# 2. Checks python/bundled/archives/darwin-arm64.tgz exists
# 3. If not, downloads Python 3.11.9 archive
# 4. build-config.yaml is copied to app resources
```

---

### 3. **Application First Launch** (Bootstrap Process)

**When:** User runs the application for the first time

**Entry Point:** `bootstrap.sh` (Unix) or `bootstrap.ps1` (Windows)

**Core Logic:** `scripts/bootstrap-core.js`

**What it reads:**
- `python.min_version` - Validates Python version
- `python.recommended_version` - Suggests version if needed
- `platforms.{platform}.runtime_venv_path` - Where to create runtime venv
- `platforms.{platform}.python_cmd` - Python command to use
- `platforms.{platform}.python_search_paths` - Where to find Python
- `python.venv.create_options` - Options for venv creation
- `python.venv.upgrade_pip` - Whether to upgrade pip
- `python.venv.upgrade_tools` - Which tools to upgrade
- `packages.cpu.requirements_file` - Which requirements file to install
- `packages.cpu.critical_packages` - Packages to verify after install

**Process:**
1. App launches → `electron/main.js` starts
2. `runtime-manager.js` calls `ensureRuntimeReady()`
3. If venv doesn't exist, triggers bootstrap
4. `bootstrap.sh/ps1` calls `bootstrap-core.js`
5. `bootstrap-core.js` loads `build-config.yaml` from app resources
6. Uses config to:
   - Find Python (system or bundled)
   - Create venv at runtime location
   - Install packages from requirements file
   - Verify critical packages

**Example:**
```
User installs CudaWeb.app and runs it for first time:

1. App starts → checks ~/Library/Application Support/cudaweb/runtime/venv/
2. Venv doesn't exist → triggers bootstrap
3. bootstrap.sh reads build-config.yaml from app resources
4. Finds Python using platforms.darwin.python_search_paths
5. Creates venv at platforms.darwin.runtime_venv_path
6. Installs packages from packages.cpu.requirements_file
7. Verifies packages.cpu.critical_packages are installed
```

---

### 4. **Runtime Python Detection** (Every App Launch)

**When:** Application starts (every launch, not just first time)

**Module:** `electron/modules/runtime-manager.js`

**Function:** `loadConfig()`, `findPython()`, `getBundledPythonPath()`

**What it reads:**
- `platforms.{platform}.bundled_python` - Path to bundled Python
- `python.bundled_path` - Template path for bundled Python
- `platforms.{platform}.python_search_paths` - Fallback search paths
- `packages.cpu.critical_packages` - Packages to verify

**Process:**
1. App starts → `runtime-manager.js` loads config
2. Checks if runtime venv exists and is valid
3. If not valid, uses config to:
   - Find bundled Python (if available)
   - Find system Python (using search paths)
   - Validate Python version (using min_version)
   - Verify critical packages are installed

**Example:**
```javascript
// In runtime-manager.js
function loadConfig() {
  // In packaged app:
  configPath = path.join(process.resourcesPath, 'build-config.yaml');
  
  // Loads config to:
  // - Get runtime_venv_path
  // - Get bundled_python path
  // - Get critical_packages list
}
```

---

### 5. **Shell Script Configuration** (Bootstrap Scripts)

**When:** Bootstrap shell scripts need to read config values

**Script:** `scripts/read-yaml-config.js`

**Usage:** Called by `bootstrap.sh` and `bootstrap.ps1`

**What it reads:**
- Any nested value in the YAML file
- Accessed via dot notation: `platforms.darwin.runtime_venv_path`

**Example:**
```bash
# In bootstrap.sh:
runtime_venv_path=$(node scripts/read-yaml-config.js platforms.darwin.runtime_venv_path)

# read-yaml-config.js:
# 1. Finds build-config.yaml
# 2. Parses YAML
# 3. Extracts value at key path
# 4. Outputs to stdout for shell script
```

---

### 6. **Docker Builds** (Linux/Windows Docker Builds)

**When:** Building Linux or Windows distributions using Docker

**Files:**
- `Dockerfile.electron-linux`
- `Dockerfile.electron-windows`

**What it reads:**
- `packages.{build_type}.critical_packages` - Packages to verify
- `packages.{build_type}.requirements_file` - Which requirements to install

**Example:**
```dockerfile
# In Dockerfile.electron-linux:
CRITICAL_PACKAGES=$(node -e "
  const yaml=require('js-yaml');
  const fs=require('fs');
  const config=yaml.load(fs.readFileSync('build-config.yaml','utf8'));
  console.log(config.packages['$BUILD_TYPE'].critical_packages.map(...).join(' '));
")
```

---

## Configuration Loading Locations

### 1. **Development Mode** (Unpackaged)

**Location:** Project root
```
cudaweb-client/build-config.yaml
```

**Used by:**
- Setup scripts (`setup-python-venv.sh/bat`)
- Development bootstrap (`bootstrap-core.js` in dev)
- Direct Node.js scripts (`setup-python-from-yaml.js`)

---

### 2. **Production Mode** (Packaged App)

**Location:** App resources directory
```
{app}/Contents/Resources/build-config.yaml  (macOS)
{app}/resources/build-config.yaml            (Windows/Linux)
```

**Accessed via:**
- `process.resourcesPath` (Electron)
- `RESOURCES_PATH` environment variable (scripts)

**Used by:**
- Runtime manager (`electron/modules/runtime-manager.js`)
- Bootstrap core (`scripts/bootstrap-core.js`)
- Bootstrap scripts (`bootstrap.sh/ps1` via `read-yaml-config.js`)

---

## Key Functions That Use build-config.yaml

### In `scripts/bootstrap-core.js`:

1. **`loadConfig()`** - Loads and caches YAML config
2. **`getRuntimeDir()`** - Gets runtime directory from `platforms.{platform}.runtime_venv_path`
3. **`findPython()`** - Uses `platforms.{platform}.python_search_paths` to find Python
4. **`createVenv()`** - Uses `python.venv.create_options` when creating venv
5. **`upgradePip()`** - Uses `python.venv.upgrade_tools` to upgrade pip/setuptools/wheel
6. **`getRequirementsFilePath()`** - Gets path from `packages.cpu.requirements_file`
7. **`checkExistingVenv()`** - Uses `packages.cpu.critical_packages` to verify installation
8. **`verifyInstallation()`** - Uses `packages.cpu.critical_packages` to verify packages

### In `electron/modules/runtime-manager.js`:

1. **`loadConfig()`** - Loads config from resources (packaged) or project root (dev)
2. **`getRuntimeDir()`** - Gets runtime directory from config
3. **`getBundledPythonPath()`** - Uses `python.bundled_path` or `platforms.{platform}.bundled_python`
4. **`getCriticalPackages()`** - Gets list from `packages.cpu.critical_packages`
5. **`validatePythonPath()`** - Uses critical packages to verify Python environment

### In `scripts/setup-python-from-yaml.js`:

1. **`loadConfig()`** - Loads and validates YAML structure
2. **`getPlatformConfig()`** - Gets platform-specific settings
3. **`findPython()`** - Uses platform config to find Python
4. **`createVenv()`** - Uses venv config options
5. **`installPackages()`** - Uses requirements file and extra_index_urls from config

### In `scripts/read-yaml-config.js`:

1. **`findConfigFile()`** - Finds config in multiple locations
2. **`getNestedValue()`** - Extracts any nested value via dot notation
3. Used by shell scripts to get specific config values

---

## Configuration Sections and Their Usage

### `python.*` Section

| Key | Used By | Purpose |
|-----|---------|---------|
| `min_version` | All Python detection | Validates Python version |
| `recommended_version` | Setup scripts | Suggests Python version |
| `bundled_version` | Build scripts | Downloads correct Python archive |
| `bundled_path` | Runtime manager | Locates bundled Python |
| `bundled.enabled` | Build scripts | Whether to bundle Python |
| `venv.path` | Setup scripts | Development venv location |
| `venv.create_options` | Bootstrap, setup | Options for `python -m venv` |
| `venv.upgrade_pip` | Bootstrap, setup | Whether to upgrade pip |
| `venv.upgrade_tools` | Bootstrap, setup | Which tools to upgrade |

### `packages.*` Section

| Key | Used By | Purpose |
|-----|---------|---------|
| `cpu.requirements_file` | Bootstrap, setup | Which requirements file to install |
| `cpu.extra_index_urls` | Setup scripts | PyTorch wheel URLs |
| `cpu.critical_packages` | Bootstrap, runtime | Packages to verify after install |
| `cuda.requirements_file` | CUDA builds | CUDA requirements file |
| `cuda.extra_index_urls` | CUDA builds | CUDA PyTorch wheel URLs |
| `cuda.critical_packages` | CUDA builds | CUDA packages to verify |

### `platforms.*` Section

| Key | Used By | Purpose |
|-----|---------|---------|
| `{platform}.python_cmd` | All Python detection | Python command name (`python` vs `python3`) |
| `{platform}.bundled_python` | Runtime manager | Path to bundled Python executable |
| `{platform}.venv_python` | Setup scripts | Path pattern for venv Python |
| `{platform}.venv_pip` | Setup scripts | Path pattern for venv pip |
| `{platform}.venv_bin_dir` | All scripts | Bin directory name (`bin` vs `Scripts`) |
| `{platform}.runtime_venv_path` | Bootstrap, runtime | Where to create runtime venv |
| `{platform}.python_search_paths` | Python detection | Where to search for system Python |

### `build.*` Section

| Key | Used By | Purpose |
|-----|---------|---------|
| `default_type` | Build scripts | Default build type (cpu/cuda) |
| `types[].name` | Build scripts | Build type identifier |
| `types[].description` | Build scripts | Human-readable description |
| `types[].requirements` | Build scripts | Requirements file for type |

---

## When Config is NOT Found

All code that uses `build-config.yaml` has **fallback behavior**:

1. **Development scripts:** Exit with error (config is required for setup)
2. **Runtime (packaged app):** Falls back to hardcoded defaults
3. **Bootstrap:** Falls back to platform-specific defaults

**Fallback defaults:**
- Python min version: `3.8`
- Critical packages: `['torch', 'transformers', 'peft', 'datasets', 'accelerate']`
- Runtime venv path: Platform-specific defaults (see `runtime-manager.js`)
- Python search paths: Platform-specific defaults

---

## Summary

`build-config.yaml` is used in **6 main scenarios**:

1. ✅ **Development Setup** - When developers set up their environment
2. ✅ **Build Process** - When creating distribution packages
3. ✅ **First Launch** - When users run the app for the first time (bootstrap)
4. ✅ **Runtime Detection** - Every app launch (Python path resolution)
5. ✅ **Shell Scripts** - Bootstrap scripts reading config values
6. ✅ **Docker Builds** - When building via Docker

**Key Takeaway:** The config file is **bundled with the application** and used at **runtime** to set up Python environments, not just during development or build time.

---

*Last updated: Based on current codebase analysis*
