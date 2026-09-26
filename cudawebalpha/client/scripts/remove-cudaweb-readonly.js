#!/usr/bin/env node

/**
 * Remove cudaweb installation from readonly locations
 * Handles readonly files and directories by changing permissions first
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

// Common installation locations to check
const COMMON_PATHS = [
  '/Applications/cudaweb.app',
  '/Users/uzi/Applications/cudaweb.app',
  '/Users/uzi/Library/Application Support/cudaweb',
  '/Users/uzi/Library/Application Support/cudaweb',
];

function log(message) {
  console.log(`[remove-cudaweb-readonly] ${message}`);
}

function error(message) {
  console.error(`[remove-cudaweb-readonly] ERROR: ${message}`);
}

function checkPathExists(targetPath) {
  try {
    return fs.existsSync(targetPath);
  } catch (err) {
    return false;
  }
}

function getPathPermissions(targetPath) {
  try {
    const stats = fs.statSync(targetPath);
    return {
      mode: stats.mode,
      isReadonly: !(stats.mode & parseInt('222', 8)), // Check if writable
      isDirectory: stats.isDirectory(),
    };
  } catch (err) {
    return null;
  }
}

function removeReadonlyRecursive(targetPath) {
  log(`Processing: ${targetPath}`);
  
  if (!checkPathExists(targetPath)) {
    log(`Path does not exist: ${targetPath}`);
    return { success: false, reason: 'not_found' };
  }

  const perms = getPathPermissions(targetPath);
  if (!perms) {
    error(`Cannot access: ${targetPath}`);
    return { success: false, reason: 'access_denied' };
  }

  log(`Found ${perms.isDirectory ? 'directory' : 'file'}, readonly: ${perms.isReadonly}`);

  try {
    // First, make it writable using chmod with sudo
    if (perms.isReadonly) {
      log(`Making writable: ${targetPath}`);
      const chmodResult = spawnSync('sudo', ['chmod', '-R', 'u+w', targetPath], {
        stdio: 'pipe',
        encoding: 'utf8'
      });
      
      if (chmodResult.status !== 0) {
        error(`Failed to make writable: ${chmodResult.stderr || 'Unknown error'}`);
        return { success: false, reason: 'chmod_failed' };
      }
      log(`✓ Made writable`);
    }

    // Remove using rm with sudo
    log(`Removing: ${targetPath}`);
    const rmResult = spawnSync('sudo', ['rm', '-rf', targetPath], {
      stdio: 'pipe',
      encoding: 'utf8'
    });

    if (rmResult.status !== 0) {
      error(`Failed to remove: ${rmResult.stderr || 'Unknown error'}`);
      return { success: false, reason: 'rm_failed' };
    }

    // Verify it's gone
    if (checkPathExists(targetPath)) {
      error(`Path still exists after removal: ${targetPath}`);
      return { success: false, reason: 'still_exists' };
    }

    log(`✓ Successfully removed: ${targetPath}`);
    return { success: true };
  } catch (err) {
    error(`Exception during removal: ${err.message}`);
    return { success: false, reason: 'exception', error: err.message };
  }
}

function main() {
  const args = process.argv.slice(2);
  let pathsToRemove = [];

  if (args.length > 0) {
    // Use provided paths
    pathsToRemove = args;
    log(`Using provided paths: ${pathsToRemove.join(', ')}`);
  } else {
    // Check common paths
    log('No paths provided, checking common installation locations...');
    for (const commonPath of COMMON_PATHS) {
      if (checkPathExists(commonPath)) {
        pathsToRemove.push(commonPath);
        log(`Found: ${commonPath}`);
      }
    }

    if (pathsToRemove.length === 0) {
      error('No cudaweb installations found in common locations.');
      console.log('\nUsage: node remove-cudaweb-readonly.js [path1] [path2] ...');
      console.log('Example: node remove-cudaweb-readonly.js /Users/uzi/Applications/cudaweb.app');
      process.exit(1);
    }
  }

  log(`\nFound ${pathsToRemove.length} path(s) to remove:\n`);
  pathsToRemove.forEach(p => console.log(`  - ${p}`));
  console.log('');

  const results = [];
  for (const targetPath of pathsToRemove) {
    const result = removeReadonlyRecursive(targetPath);
    results.push({ path: targetPath, ...result });
    console.log('');
  }

  // Summary
  console.log('='.repeat(60));
  log('Removal Summary');
  console.log('='.repeat(60));
  
  const successful = results.filter(r => r.success);
  const failed = results.filter(r => !r.success);

  if (successful.length > 0) {
    log(`\nSuccessfully removed (${successful.length}):`);
    successful.forEach(r => console.log(`  ✓ ${r.path}`));
  }

  if (failed.length > 0) {
    log(`\nFailed (${failed.length}):`);
    failed.forEach(r => console.log(`  ✗ ${r.path} - ${r.reason || 'Unknown error'}`));
    process.exit(1);
  }

  log('\n✓ All paths removed successfully!');
  console.log('='.repeat(60));
}

if (require.main === module) {
  main();
}

module.exports = { removeReadonlyRecursive, main };
