#!/usr/bin/env node

/**
 * Python Virtual Environment Setup Script
 * Reads build-config.yaml and automates venv creation and package installation
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync, execSync } = require('child_process');
const yaml = require('js-yaml');

// Parse command-line arguments
const args = process.argv.slice(2);
const buildType = getArg('--type') || 'cpu';
const force = args.includes('--force');
const validateOnly = args.includes('--validate');
const upgrade = args.includes('--upgrade');
const quiet = args.includes('--quiet');
const verbose = args.includes('--verbose');
const configPath = getArg('--config') || path.join(__dirname, '..', 'build-config.yaml');

function getArg(flag) {
  const index = args.indexOf(flag);
  return index !== -1 && args[index + 1] ? args[index + 1] : null;
}

function log(message, level = 'info') {
  if (quiet && level !== 'error') return;
  const prefix = level === 'error' ? '[ERROR]' : level === 'warn' ? '[WARN]' : '[INFO]';
  console.log(`${prefix} ${message}`);
}

function logVerbose(message) {
  if (verbose) console.log(`[VERBOSE] ${message}`);
}

/**
 * Validate YAML configuration structure
 */
function validateConfig(config) {
  const errors = [];
  const warnings = [];
  
  // Check required top-level sections
  if (!config.python) {
    errors.push('Missing required section: python');
  } else {
    if (!config.python.min_version) {
      errors.push('Missing required field: python.min_version');
    }
    if (!config.python.venv) {
      errors.push('Missing required section: python.venv');
    } else {
      if (!config.python.venv.path) {
        errors.push('Missing required field: python.venv.path');
      }
    }
  }
  
  if (!config.packages) {
    errors.push('Missing required section: packages');
  } else {
    if (!config.packages.cpu) {
      errors.push('Missing required section: packages.cpu');
    } else {
      if (!config.packages.cpu.requirements_file) {
        errors.push('Missing required field: packages.cpu.requirements_file');
      }
      if (!config.packages.cpu.critical_packages || !Array.isArray(config.packages.cpu.critical_packages)) {
        warnings.push('packages.cpu.critical_packages should be an array');
      }
    }
    if (!config.packages.cuda) {
      warnings.push('Missing optional section: packages.cuda (CUDA builds will not work)');
    }
  }
  
  if (!config.platforms) {
    errors.push('Missing required section: platforms');
  } else {
    const requiredPlatforms = ['windows', 'linux', 'darwin'];
    for (const platform of requiredPlatforms) {
      if (!config.platforms[platform]) {
        warnings.push(`Missing platform configuration: ${platform}`);
      } else {
        const platformConfig = config.platforms[platform];
        if (!platformConfig.python_cmd) {
          errors.push(`Missing required field: platforms.${platform}.python_cmd`);
        }
        if (!platformConfig.venv_python) {
          errors.push(`Missing required field: platforms.${platform}.venv_python`);
        }
        if (!platformConfig.venv_pip) {
          errors.push(`Missing required field: platforms.${platform}.venv_pip`);
        }
        if (!platformConfig.venv_bin_dir) {
          errors.push(`Missing required field: platforms.${platform}.venv_bin_dir`);
        }
      }
    }
  }
  
  if (!config.build) {
    warnings.push('Missing optional section: build');
  } else {
    if (!config.build.default_type) {
      warnings.push('Missing optional field: build.default_type');
    }
    if (!config.build.types || !Array.isArray(config.build.types)) {
      warnings.push('build.types should be an array');
    }
  }
  
  return { errors, warnings };
}

/**
 * Load and parse YAML configuration
 */
function loadConfig() {
  try {
    if (!fs.existsSync(configPath)) {
      throw new Error(`Configuration file not found: ${configPath}`);
    }
    const fileContents = fs.readFileSync(configPath, 'utf8');
    const config = yaml.load(fileContents);
    
    if (!config) {
      throw new Error('Configuration file is empty or invalid YAML');
    }
    
    // Validate configuration structure
    const validation = validateConfig(config);
    
    if (validation.errors.length > 0) {
      log('Configuration validation failed:', 'error');
      validation.errors.forEach(err => log(`  - ${err}`, 'error'));
      throw new Error('Invalid configuration file');
    }
    
    if (validation.warnings.length > 0 && !quiet) {
      log('Configuration warnings:', 'warn');
      validation.warnings.forEach(warn => log(`  - ${warn}`, 'warn'));
    }
    
    return config;
  } catch (error) {
    if (error.name === 'YAMLException') {
      log(`YAML syntax error: ${error.message}`, 'error');
      log(`  at line ${error.mark?.line}, column ${error.mark?.column}`, 'error');
    } else {
      log(`Failed to load configuration: ${error.message}`, 'error');
    }
    process.exit(1);
  }
}

/**
 * Get platform-specific configuration
 */
function getPlatformConfig(config) {
  const platform = process.platform;
  let platformKey;
  
  if (platform === 'win32') {
    platformKey = 'windows';
  } else if (platform === 'darwin') {
    platformKey = 'darwin';
  } else {
    platformKey = 'linux';
  }
  
  const platformConfig = config.platforms[platformKey];
  if (!platformConfig) {
    throw new Error(`No configuration found for platform: ${platform}`);
  }
  
  return { platformKey, platformConfig };
}

/**
 * Find Python executable using platform-specific paths
 */
function findPython(config, platformConfig) {
  log('Checking for Python installation...');
  
  const pythonCmd = platformConfig.python_cmd;
  
  // Try direct command first
  try {
    const result = spawnSync(pythonCmd, ['--version'], { encoding: 'utf8' });
    if (result.status === 0) {
      const version = parsePythonVersion(result.stdout || result.stderr);
      if (isValidPythonVersion(version, config.python.min_version)) {
        log(`Found Python ${version.major}.${version.minor} using: ${pythonCmd}`);
        return pythonCmd;
      }
    }
  } catch (error) {
    logVerbose(`Command '${pythonCmd}' not found, trying search paths...`);
  }
  
  // Try platform-specific search paths (especially for Mac)
  if (platformConfig.python_search_paths) {
    for (const pythonPath of platformConfig.python_search_paths) {
      if (fs.existsSync(pythonPath)) {
        try {
          const result = spawnSync(pythonPath, ['--version'], { encoding: 'utf8' });
          if (result.status === 0) {
            const version = parsePythonVersion(result.stdout || result.stderr);
            if (isValidPythonVersion(version, config.python.min_version)) {
              log(`Found Python ${version.major}.${version.minor} at: ${pythonPath}`);
              return pythonPath;
            }
          }
        } catch (error) {
          logVerbose(`Failed to check ${pythonPath}: ${error.message}`);
        }
      }
    }
  }
  
  // Try which/where command
  try {
    const whichCmd = platform === 'win32' ? 'where' : 'which';
    const result = spawnSync(whichCmd, [pythonCmd], { encoding: 'utf8' });
    if (result.status === 0) {
      const foundPath = result.stdout.trim().split('\n')[0];
      if (fs.existsSync(foundPath)) {
        log(`Found Python at: ${foundPath}`);
        return foundPath;
      }
    }
  } catch (error) {
    logVerbose(`Failed to find Python using ${whichCmd}`);
  }
  
  throw new Error(`No suitable Python ${config.python.min_version}+ installation found. Please install Python from https://www.python.org/downloads/`);
}

/**
 * Parse Python version string
 */
function parsePythonVersion(output) {
  const match = output.match(/Python (\d+)\.(\d+)/);
  if (!match) return null;
  return { major: parseInt(match[1]), minor: parseInt(match[2]) };
}

/**
 * Check if Python version meets minimum requirement
 */
function isValidPythonVersion(version, minVersion) {
  if (!version) return false;
  const [minMajor, minMinor] = minVersion.split('.').map(Number);
  return version.major > minMajor || 
         (version.major === minMajor && version.minor >= minMinor);
}

/**
 * Get venv directory path
 */
function getVenvPath(config, platformConfig) {
  const venvPath = config.python.venv.path;
  return path.resolve(__dirname, '..', venvPath);
}

/**
 * Get venv Python executable path
 */
function getVenvPythonPath(venvDir, platformConfig) {
  if (process.platform === 'win32') {
    return path.join(venvDir, platformConfig.venv_bin_dir, 'python.exe');
  } else {
    return path.join(venvDir, platformConfig.venv_bin_dir, 'python3');
  }
}

/**
 * Get venv pip executable path
 */
function getVenvPipPath(venvDir, platformConfig) {
  if (process.platform === 'win32') {
    return path.join(venvDir, platformConfig.venv_bin_dir, 'pip.exe');
  } else {
    return path.join(venvDir, platformConfig.venv_bin_dir, 'pip');
  }
}

/**
 * Check if venv exists and is valid
 */
function checkExistingVenv(venvDir, venvPythonPath) {
  if (!fs.existsSync(venvDir)) {
    return false;
  }
  
  if (!fs.existsSync(venvPythonPath)) {
    log('Venv directory exists but Python executable not found', 'warn');
    return false;
  }
  
  // Test if Python works
  try {
    const result = spawnSync(venvPythonPath, ['--version'], { encoding: 'utf8' });
    if (result.status === 0) {
      log('Existing venv found and validated');
      return true;
    }
  } catch (error) {
    log('Existing venv found but Python is corrupted', 'warn');
    return false;
  }
  
  return false;
}

/**
 * Create virtual environment
 */
function createVenv(pythonPath, venvDir, config) {
  log('Creating Python virtual environment...');
  logVerbose(`Using Python: ${pythonPath}`);
  logVerbose(`Venv location: ${venvDir}`);
  
  // Create parent directory if needed
  const parentDir = path.dirname(venvDir);
  if (!fs.existsSync(parentDir)) {
    fs.mkdirSync(parentDir, { recursive: true });
  }
  
  const args = ['-m', 'venv', venvDir];
  if (config.python.venv.create_options) {
    args.push(...config.python.venv.create_options);
  }
  
  const result = spawnSync(pythonPath, args, {
    stdio: verbose ? 'inherit' : 'pipe',
    encoding: 'utf8'
  });
  
  if (result.error) {
    throw new Error(`Failed to create virtual environment: ${result.error.message}`);
  }
  
  if (result.status !== 0) {
    throw new Error(`Python venv creation failed with exit code ${result.status}`);
  }
  
  log('Virtual environment created successfully');
}

/**
 * Upgrade pip and tools
 */
function upgradePip(venvPipPath, config) {
  if (!config.python.venv.upgrade_pip) {
    return;
  }
  
  log('Upgrading pip, setuptools, wheel...');
  
  const tools = config.python.venv.upgrade_tools || ['pip', 'setuptools', 'wheel'];
  const args = ['install', '--upgrade', ...tools];
  if (quiet) args.push('--quiet');
  
  const result = spawnSync(venvPipPath, args, {
    stdio: verbose ? 'inherit' : 'pipe',
    encoding: 'utf8'
  });
  
  if (result.error) {
    throw new Error(`Failed to upgrade pip: ${result.error.message}`);
  }
  
  if (result.status !== 0) {
    throw new Error(`pip upgrade failed with exit code ${result.status}`);
  }
  
  log('pip upgraded successfully');
}

/**
 * Install packages from requirements file
 */
function installPackages(venvPipPath, requirementsPath, packageConfig) {
  log(`Installing Python packages from ${requirementsPath}...`);
  logVerbose(`This may take 30-60 minutes on slow networks`);
  
  if (!fs.existsSync(requirementsPath)) {
    throw new Error(`Requirements file not found: ${requirementsPath}`);
  }
  
  const args = ['install', '--no-cache-dir', '-r', requirementsPath];
  if (quiet) args.push('--quiet');
  if (upgrade) args.push('--upgrade');
  
  const result = spawnSync(venvPipPath, args, {
    stdio: verbose ? 'inherit' : 'pipe',
    encoding: 'utf8'
  });
  
  if (result.error) {
    throw new Error(`Failed to install packages: ${result.error.message}`);
  }
  
  if (result.status !== 0) {
    const errorOutput = result.stderr || result.stdout || '';
    log(`Package installation failed. Error output:`, 'error');
    if (!quiet) console.error(errorOutput);
    throw new Error(`Package installation failed with exit code ${result.status}`);
  }
  
  log('Python packages installed successfully');
}

/**
 * Verify critical packages are installed
 */
function verifyPackages(venvPythonPath, criticalPackages) {
  log('Verifying critical packages...');
  
  const missingPackages = [];
  
  for (const packageSpec of criticalPackages) {
    const packageName = packageSpec.split('>=')[0].split('==')[0].trim();
    logVerbose(`Checking ${packageName}...`);
    
    try {
      const result = spawnSync(venvPythonPath, ['-c', `import ${packageName}`], {
        stdio: 'pipe',
        encoding: 'utf8'
      });
      
      if (result.status !== 0) {
        missingPackages.push(packageName);
        log(`Missing package: ${packageName}`, 'warn');
      } else {
        // Try to get version
        try {
          const versionResult = spawnSync(venvPythonPath, ['-c', `import ${packageName}; print(${packageName}.__version__)`], {
            stdio: 'pipe',
            encoding: 'utf8'
          });
          if (versionResult.status === 0) {
            const version = versionResult.stdout.trim();
            log(`✓ ${packageName} ${version} verified`);
          } else {
            log(`✓ ${packageName} verified`);
          }
        } catch (error) {
          log(`✓ ${packageName} verified`);
        }
      }
    } catch (error) {
      missingPackages.push(packageName);
      log(`Failed to verify ${packageName}: ${error.message}`, 'warn');
    }
  }
  
  if (missingPackages.length > 0) {
    log(`Warning: Some critical packages are missing: ${missingPackages.join(', ')}`, 'warn');
    return false;
  }
  
  log('All critical packages verified');
  return true;
}

/**
 * Main execution function
 */
function main() {
  try {
    log('========================================');
    log('cudaweb Python Environment Setup');
    log('========================================');
    log('');
    
    // Load configuration
    log('Loading configuration...');
    const config = loadConfig();
    logVerbose(`Configuration loaded from: ${configPath}`);
    
    // Get platform configuration
    const { platformKey, platformConfig } = getPlatformConfig(config);
    logVerbose(`Platform: ${platformKey}`);
    
    // Validate only mode - verify packages are installed
    if (validateOnly) {
      log('Validating configuration and verifying packages...');
      log(`Platform: ${platformKey}`);
      log(`Python command: ${platformConfig.python_cmd}`);
      log(`Venv path: ${config.python.venv.path}`);
      log(`Build type: ${buildType}`);
      
      // Get package configuration
      const packageConfig = config.packages[buildType];
      if (!packageConfig) {
        throw new Error(`No package configuration found for build type: ${buildType}`);
      }
      
      // Get venv paths
      const venvDir = getVenvPath(config, platformConfig);
      const venvPythonPath = getVenvPythonPath(venvDir, platformConfig);
      
      // Verify packages are installed
      const allVerified = verifyPackages(venvPythonPath, packageConfig.critical_packages);
      if (!allVerified) {
        throw new Error('Package verification failed - some critical packages are missing');
      }
      
      log('Configuration and package verification passed');
      return;
    }
    
    // Find Python
    const pythonPath = findPython(config, platformConfig);
    
    // Get build type configuration
    const buildTypeConfig = config.build.types.find(t => t.name === buildType);
    if (!buildTypeConfig) {
      throw new Error(`Invalid build type: ${buildType}. Available: ${config.build.types.map(t => t.name).join(', ')}`);
    }
    
    log(`Build type: ${buildTypeConfig.description}`);
    
    // Get package configuration
    const packageConfig = config.packages[buildType];
    if (!packageConfig) {
      throw new Error(`No package configuration found for build type: ${buildType}`);
    }
    
    // Get venv paths
    const venvDir = getVenvPath(config, platformConfig);
    const venvPythonPath = getVenvPythonPath(venvDir, platformConfig);
    const venvPipPath = getVenvPipPath(venvDir, platformConfig);
    
    // Check existing venv
    const venvExists = checkExistingVenv(venvDir, venvPythonPath);
    
    if (venvExists && !force) {
      log('Using existing virtual environment');
      if (upgrade) {
        upgradePip(venvPipPath, config);
        const requirementsPath = path.resolve(__dirname, '..', packageConfig.requirements_file);
        installPackages(venvPipPath, requirementsPath, packageConfig);
      }
    } else {
      if (venvExists && force) {
        log('Removing existing venv (--force flag)...');
        fs.rmSync(venvDir, { recursive: true, force: true });
      }
      
      // Create venv
      createVenv(pythonPath, venvDir, config);
      
      // Upgrade pip
      upgradePip(venvPipPath, config);
      
      // Install packages
      const requirementsPath = path.resolve(__dirname, '..', packageConfig.requirements_file);
      installPackages(venvPipPath, requirementsPath, packageConfig);
    }
    
    // Verify packages
    verifyPackages(venvPythonPath, packageConfig.critical_packages);
    
    log('');
    log('========================================');
    log('Setup Complete!');
    log('========================================');
    log('');
    log(`Python virtual environment is ready at: ${venvDir}`);
    log('');
    log('Next steps:');
    log('1. Install Node.js dependencies: pnpm install');
    log('2. Setup database: pnpm db:template && pnpm db:push');
    log('3. Start development: pnpm dev');
    log('');
    
  } catch (error) {
    log(`Setup failed: ${error.message}`, 'error');
    if (verbose && error.stack) {
      console.error(error.stack);
    }
    process.exit(1);
  }
}

// Run main function
if (require.main === module) {
  main();
}

module.exports = { loadConfig, findPython, getPlatformConfig };
