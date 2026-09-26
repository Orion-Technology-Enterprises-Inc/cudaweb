#!/usr/bin/env node

/**
 * Setup Python bundle - verify it exists or download it
 * Simple check and setup script
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { downloadPython } = require('./download-python');

const BUNDLE_DIR = path.join(__dirname, '..', 'python', 'bundled');
const ARCHIVES_DIR = path.join(BUNDLE_DIR, 'archives');

/**
 * Check if Python archive exists (not extracted Python)
 */
function checkPythonArchive(platform, arch) {
  const platformKey = `${platform}-${arch}`;
  
  // Determine archive extension based on platform
  let ext;
  if (platform === 'win32') {
    ext = 'zip';
  } else {
    ext = 'tgz'; // macOS and Linux use tar.gz (install_only variants)
  }
  
  const archivePath = path.join(ARCHIVES_DIR, `${platformKey}.${ext}`);
  return fs.existsSync(archivePath);
}

/**
 * Get archive path for a platform
 */
function getArchivePath(platform, arch) {
  const platformKey = `${platform}-${arch}`;
  let ext;
  if (platform === 'win32') {
    ext = 'zip';
  } else {
    // Check for both .tgz and .zst extensions
    const tgzPath = path.join(ARCHIVES_DIR, `${platformKey}.tgz`);
    const zstPath = path.join(ARCHIVES_DIR, `${platformKey}.zst`);
    if (fs.existsSync(tgzPath)) {
      return tgzPath;
    }
    if (fs.existsSync(zstPath)) {
      return zstPath;
    }
    ext = 'tgz'; // Default
  }
  return path.join(ARCHIVES_DIR, `${platformKey}.${ext}`);
}

/**
 * Check if Python is already extracted
 */
function checkExtractedPython(platform, arch) {
  const platformKey = `${platform}-${arch}`;
  const extractedDir = path.join(BUNDLE_DIR, platformKey);
  
  if (!fs.existsSync(extractedDir)) {
    return false;
  }
  
  // Check if Python executable exists
  let pythonExe;
  if (platform === 'win32') {
    pythonExe = path.join(extractedDir, 'python.exe');
  } else {
    pythonExe = path.join(extractedDir, 'bin', 'python3');
  }
  
  return fs.existsSync(pythonExe);
}

/**
 * Extract Python archive to bundled directory
 * Supports .zip (Windows), .tgz/.tar.gz (macOS/Linux), and .zst (compressed)
 */
function extractPythonArchive(platform, arch) {
  const platformKey = `${platform}-${arch}`;
  const archivePath = getArchivePath(platform, arch);
  const targetDir = path.join(BUNDLE_DIR, platformKey);
  
  if (!fs.existsSync(archivePath)) {
    throw new Error(`Archive not found: ${archivePath}`);
  }
  
  console.log(`[setup-python-bundle] Extracting Python archive: ${archivePath}`);
  console.log(`[setup-python-bundle] Target directory: ${targetDir}`);
  
  // Remove existing extraction if it exists
  if (fs.existsSync(targetDir)) {
    console.log(`[setup-python-bundle] Removing existing extraction...`);
    fs.rmSync(targetDir, { recursive: true, force: true });
  }
  
  // Create target directory
  fs.mkdirSync(targetDir, { recursive: true });
  
  if (platform === 'win32') {
    // Windows: Extract ZIP using adm-zip
    try {
      const AdmZip = require('adm-zip');
      const zip = new AdmZip(archivePath);
      zip.extractAllTo(targetDir, true);
      console.log(`[setup-python-bundle] ✓ ZIP extraction completed`);
    } catch (error) {
      throw new Error(`Failed to extract ZIP archive: ${error.message}`);
    }
  } else {
    // Unix: Extract tar.gz or tar.zst using tar command
    const archiveExt = path.extname(archivePath);
    let tarArgs;
    
    if (archiveExt === '.zst' || archivePath.endsWith('.tar.zst')) {
      // Use zstd for .zst files (requires zstd command)
      tarArgs = ['--use-compress-program=zstd', '-xf', archivePath, '-C', targetDir];
    } else {
      // Standard tar.gz
      tarArgs = ['-xzf', archivePath, '-C', targetDir];
    }
    
    const result = spawnSync('tar', tarArgs, {
      stdio: 'inherit',
      encoding: 'utf8',
    });
    
    if (result.status !== 0) {
      throw new Error(`tar extraction failed with exit code ${result.status}`);
    }
    
    console.log(`[setup-python-bundle] ✓ tar extraction completed`);
  }
  
  // Unix archives often have a single top-level dir (e.g. "python/") - flatten if needed
  let pythonExe;
  if (platform === 'win32') {
    pythonExe = path.join(targetDir, 'python.exe');
  } else {
    pythonExe = path.join(targetDir, 'bin', 'python3');
    if (!fs.existsSync(pythonExe)) {
      const entries = fs.readdirSync(targetDir);
      const singleSubdir = entries.length === 1 && entries[0] !== 'bin' && entries[0] !== 'lib';
      const subdirPath = singleSubdir ? path.join(targetDir, entries[0]) : null;
      const subdirHasPython = subdirPath && fs.statSync(subdirPath).isDirectory() &&
        fs.existsSync(path.join(subdirPath, 'bin', 'python3'));
      if (subdirHasPython) {
        console.log(`[setup-python-bundle] Flattening archive layout (top-level "${entries[0]}/")...`);
        for (const name of fs.readdirSync(subdirPath)) {
          const src = path.join(subdirPath, name);
          const dest = path.join(targetDir, name);
          if (fs.existsSync(dest)) {
            fs.rmSync(dest, { recursive: true, force: true });
          }
          fs.renameSync(src, dest);
        }
        fs.rmdirSync(subdirPath);
        pythonExe = path.join(targetDir, 'bin', 'python3');
      }
    }
  }
  
  if (!fs.existsSync(pythonExe)) {
    throw new Error(`Python executable not found after extraction: ${pythonExe}`);
  }
  
  // Set executable permissions (Unix)
  if (platform !== 'win32') {
    try {
      fs.chmodSync(pythonExe, 0o755);
      // Also set permissions for bin directory files
      const binDir = path.join(targetDir, 'bin');
      if (fs.existsSync(binDir)) {
        const binFiles = fs.readdirSync(binDir);
        for (const file of binFiles) {
          const filePath = path.join(binDir, file);
          try {
            const stats = fs.statSync(filePath);
            if (stats.isFile()) {
              fs.chmodSync(filePath, 0o755);
            }
          } catch (err) {
            // Ignore errors for individual files
          }
        }
      }
    } catch (err) {
      console.warn(`[setup-python-bundle] Warning: Failed to set executable permissions: ${err.message}`);
    }
  }
  
  console.log(`[setup-python-bundle] ✓ Python extracted successfully to: ${targetDir}`);
  return true;
}

async function setupPythonBundle(forceInstall = false, extract = true) {
  const platform = process.platform;
  const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
  const platformKey = `${platform}-${arch}`;
  
  console.log(`[setup-python-bundle] Checking for Python (${platformKey})...`);
  
  // Check if Python is already extracted (pre-extracted strategy)
  if (!forceInstall && checkExtractedPython(platform, arch)) {
    const extractedDir = path.join(BUNDLE_DIR, platformKey);
    console.log(`[setup-python-bundle] ✓ Pre-extracted Python found at: ${extractedDir}`);
    return true;
  }
  
  // Check if archive exists
  const archiveExists = checkPythonArchive(platform, arch);
  let archivePath = null;
  
  if (!archiveExists) {
    console.log(`[setup-python-bundle] Python archive not found. Downloading...`);
    try {
      archivePath = await downloadPython(platform, arch);
      if (!archivePath || !fs.existsSync(archivePath)) {
        console.log(`[setup-python-bundle] ⚠️  Python archive download incomplete. Will use system Python as fallback.`);
        return false;
      }
      const stats = fs.statSync(archivePath);
      console.log(`[setup-python-bundle] ✓ Python archive downloaded: ${archivePath} (${(stats.size / 1024 / 1024).toFixed(2)} MB)`);
    } catch (error) {
      console.error(`[setup-python-bundle] Error downloading archive: ${error.message}`);
      console.log(`[setup-python-bundle] ⚠️  Will use system Python as fallback.`);
      return false;
    }
  } else {
    archivePath = getArchivePath(platform, arch);
    const stats = fs.statSync(archivePath);
    console.log(`[setup-python-bundle] ✓ Python archive exists: ${archivePath} (${(stats.size / 1024 / 1024).toFixed(2)} MB)`);
  }
  
  // Extract Python archive (pre-extracted strategy for reliability)
  if (extract) {
    try {
      extractPythonArchive(platform, arch);
      console.log(`[setup-python-bundle] ✓ Python pre-extracted successfully. Ready for bundling.`);
      return true;
    } catch (error) {
      console.error(`[setup-python-bundle] Error extracting Python: ${error.message}`);
      console.log(`[setup-python-bundle] ⚠️  Extraction failed. Archive will be extracted at runtime.`);
      // Don't fail - runtime extraction can still work
      return true;
    }
  } else {
    console.log(`[setup-python-bundle] Extraction skipped. Archive will be extracted at runtime.`);
    return true;
  }
}

/**
 * Legacy function - kept for backward compatibility but not used in new flow
 * Archives are downloaded and extracted at runtime
 */
async function installMacOSPython(arch) {
  const { spawnSync } = require('child_process');
  const platformKey = `darwin-${arch}`;
  const targetDir = path.join(BUNDLE_DIR, platformKey);
  const pythonExe = path.join(targetDir, 'bin', 'python3');
  
  // Create bundle directory
  if (!fs.existsSync(BUNDLE_DIR)) {
    fs.mkdirSync(BUNDLE_DIR, { recursive: true });
  }
  
  // Find system Python
  let systemPython = null;
  const candidates = [
    '/opt/homebrew/bin/python3',  // Apple Silicon Homebrew
    '/usr/local/bin/python3',     // Intel Homebrew
    '/usr/bin/python3',            // System Python
  ];
  
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      const result = spawnSync(candidate, ['--version'], { encoding: 'utf8' });
      if (result.status === 0) {
        systemPython = candidate;
        console.log(`[setup-python-bundle] Found system Python: ${systemPython}`);
        break;
      }
    }
  }
  
  if (!systemPython) {
    console.error(`[setup-python-bundle] No system Python found. Please install Python first.`);
    return false;
  }
  
  // Get Python directory (resolve symlinks to get actual Python installation)
  const resolvedPythonExe = fs.realpathSync(systemPython);
  const resolvedPythonDir = path.dirname(path.dirname(resolvedPythonExe)); // Go up from bin/python3
  
  console.log(`[setup-python-bundle] Found Python at: ${systemPython}`);
  console.log(`[setup-python-bundle] Resolved to: ${resolvedPythonExe}`);
  console.log(`[setup-python-bundle] Copying Python from ${resolvedPythonDir} to ${targetDir}...`);
  
  // Copy Python directory structure
  if (!fs.existsSync(targetDir)) {
    fs.mkdirSync(targetDir, { recursive: true });
  }
  
  // Copy key directories using cp with -L to follow symlinks (resolve them)
  // Ignore errors from broken symlinks (they're not Python-related)
  const dirsToCopy = ['bin', 'lib', 'include', 'share'];
  for (const dir of dirsToCopy) {
    const srcDir = path.join(resolvedPythonDir, dir);
    const destDir = path.join(targetDir, dir);
    if (fs.existsSync(srcDir)) {
      console.log(`[setup-python-bundle] Copying ${dir} (resolving symlinks)...`);
      // Remove destination if exists
      if (fs.existsSync(destDir)) {
        fs.rmSync(destDir, { recursive: true, force: true });
      }
      // Use -L flag to follow symlinks and copy actual files
      // Redirect stderr to suppress warnings about broken symlinks
      const result = spawnSync('cp', ['-RL', srcDir, targetDir], {
        stdio: ['ignore', 'inherit', 'pipe'] // Suppress stderr warnings
      });
      // Check if Python executable was copied (most important)
      if (dir === 'bin') {
        const pythonExe = path.join(targetDir, 'bin', 'python3');
        if (!fs.existsSync(pythonExe)) {
          console.error(`[setup-python-bundle] Error: Python executable not found after copying bin`);
          return false;
        }
      }
      // Warnings about broken symlinks are OK - they're not Python-related
    }
  }
  
  // Verify Python executable exists
  if (fs.existsSync(pythonExe)) {
    fs.chmodSync(pythonExe, 0o755);
    console.log(`[setup-python-bundle] ✓ Python installed at: ${pythonExe}`);
    return true;
  } else {
    console.error(`[setup-python-bundle] Python executable not found after copy`);
    return false;
  }
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const forceInstall = args.includes('--force') || args.includes('--install');
  
  setupPythonBundle(forceInstall)
    .then((success) => {
      process.exit(success ? 0 : 1);
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}

module.exports = { 
  setupPythonBundle, 
  checkPythonArchive, 
  getArchivePath,
  checkExtractedPython,
  extractPythonArchive
};
