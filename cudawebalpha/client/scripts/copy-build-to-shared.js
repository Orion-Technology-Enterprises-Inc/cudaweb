#!/usr/bin/env node

/**
 * Copy build artifacts to shared folder
 * Copies DMG files and app bundles to /Users/Shared/cudaweb/{version}-{timestamp}/
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const DIST_DIR = path.join(__dirname, '..', 'dist');
const SHARED_BASE = '/Users/Shared/cudaweb';

// Get version from package.json
const packageJson = require('../package.json');
const version = packageJson.version || 'unknown';

function log(message) {
  console.log(`[copy-build-to-shared] ${message}`);
}

function error(message) {
  console.error(`[copy-build-to-shared] ERROR: ${message}`);
}

function checkBuildExists() {
  if (!fs.existsSync(DIST_DIR)) {
    error(`Build directory not found: ${DIST_DIR}`);
    return false;
  }
  return true;
}

function findDMGFiles() {
  const dmgFiles = [];
  try {
    const files = fs.readdirSync(DIST_DIR);
    for (const file of files) {
      if (file.endsWith('.dmg') && !file.endsWith('.dmg.blockmap')) {
        dmgFiles.push(path.join(DIST_DIR, file));
      }
    }
  } catch (err) {
    error(`Failed to read dist directory: ${err.message}`);
  }
  return dmgFiles;
}

function findAppBundles() {
  const appBundles = [];
  const possiblePaths = [
    path.join(DIST_DIR, 'mac-arm64', 'cudaweb.app'),
    path.join(DIST_DIR, 'mac-x64', 'cudaweb.app'),
    path.join(DIST_DIR, 'mac', 'cudaweb.app'),
  ];
  
  for (const appPath of possiblePaths) {
    if (fs.existsSync(appPath)) {
      appBundles.push(appPath);
    }
  }
  
  return appBundles;
}

function createDestinationDir() {
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, -5);
  const destDir = path.join(SHARED_BASE, `${version}-${timestamp}`);
  
  try {
    // Create base shared directory if it doesn't exist
    if (!fs.existsSync(SHARED_BASE)) {
      fs.mkdirSync(SHARED_BASE, { recursive: true, mode: 0o755 });
      log(`Created shared base directory: ${SHARED_BASE}`);
    }
    
    // Create versioned destination directory
    if (!fs.existsSync(destDir)) {
      fs.mkdirSync(destDir, { recursive: true, mode: 0o755 });
      log(`Created destination directory: ${destDir}`);
    }
    
    return destDir;
  } catch (err) {
    error(`Failed to create destination directory: ${err.message}`);
    throw err;
  }
}

function copyFile(src, dest) {
  try {
    const destDir = path.dirname(dest);
    if (!fs.existsSync(destDir)) {
      fs.mkdirSync(destDir, { recursive: true });
    }
    
    // Use cp -R to preserve permissions and handle directories
    const result = spawnSync('cp', ['-R', src, dest], {
      stdio: 'pipe'
    });
    
    if (result.status !== 0) {
      const errorMsg = result.stderr?.toString() || 'Unknown error';
      throw new Error(`cp failed: ${errorMsg}`);
    }
    
    // Get file stats to show size
    const stats = fs.statSync(dest);
    const sizeMB = (stats.size / 1024 / 1024).toFixed(2);
    return { success: true, size: sizeMB };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

function main() {
  log('Starting copy operation...');
  
  // Check if build exists
  if (!checkBuildExists()) {
    process.exit(1);
  }
  
  // Find build artifacts
  const dmgFiles = findDMGFiles();
  const appBundles = findAppBundles();
  
  if (dmgFiles.length === 0 && appBundles.length === 0) {
    error('No build artifacts found (DMG files or app bundles)');
    process.exit(1);
  }
  
  log(`Found ${dmgFiles.length} DMG file(s) and ${appBundles.length} app bundle(s)`);
  
  // Create destination directory
  let destDir;
  try {
    destDir = createDestinationDir();
  } catch (err) {
    process.exit(1);
  }
  
  // Copy files
  const copied = [];
  const failed = [];
  
  // Copy DMG files
  for (const dmgFile of dmgFiles) {
    const filename = path.basename(dmgFile);
    const destPath = path.join(destDir, filename);
    log(`Copying DMG: ${filename}...`);
    
    const result = copyFile(dmgFile, destPath);
    if (result.success) {
      copied.push({ type: 'DMG', file: filename, size: `${result.size} MB` });
      log(`  ✓ Copied: ${filename} (${result.size} MB)`);
    } else {
      failed.push({ type: 'DMG', file: filename, error: result.error });
      error(`  ✗ Failed: ${filename} - ${result.error}`);
    }
  }
  
  // Copy app bundles
  for (const appBundle of appBundles) {
    // Use parent directory name to distinguish between architectures
    const parentDir = path.basename(path.dirname(appBundle));
    const appName = path.basename(appBundle);
    const destName = parentDir === 'dist' ? appName : `${parentDir}-${appName}`;
    const destPath = path.join(destDir, destName);
    log(`Copying app bundle: ${appName} (from ${parentDir})...`);
    
    const result = copyFile(appBundle, destPath);
    if (result.success) {
      // For directories, calculate total size using du command (more reliable)
      let sizeMB = 'N/A';
      try {
        const duResult = spawnSync('du', ['-sk', destPath], {
          encoding: 'utf8',
          stdio: 'pipe'
        });
        if (duResult.status === 0) {
          const sizeKB = parseInt(duResult.stdout.split('\t')[0], 10);
          sizeMB = (sizeKB / 1024).toFixed(2);
        }
      } catch (err) {
        // If size calculation fails, use "N/A"
      }
      copied.push({ type: 'App Bundle', file: destName, size: `${sizeMB} MB` });
      log(`  ✓ Copied: ${destName} (${sizeMB} MB)`);
    } else {
      failed.push({ type: 'App Bundle', file: destName, error: result.error });
      error(`  ✗ Failed: ${destName} - ${result.error}`);
    }
  }
  
  // Summary
  console.log('\n' + '='.repeat(60));
  log('Copy Summary');
  console.log('='.repeat(60));
  log(`Destination: ${destDir}`);
  log(`\nCopied (${copied.length}):`);
  copied.forEach(item => {
    console.log(`  ✓ ${item.type}: ${item.file} (${item.size})`);
  });
  
  if (failed.length > 0) {
    log(`\nFailed (${failed.length}):`);
    failed.forEach(item => {
      console.log(`  ✗ ${item.type}: ${item.file} - ${item.error}`);
    });
    process.exit(1);
  }
  
  log('\n✓ All files copied successfully!');
  console.log('='.repeat(60));
}

if (require.main === module) {
  main();
}

module.exports = { main };
