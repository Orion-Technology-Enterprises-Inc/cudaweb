#!/usr/bin/env node
/**
 * Electron launcher script for pnpm compatibility
 * This script finds and launches Electron from the pnpm store
 */

const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

// Find electron in pnpm store
function findElectron() {
  const nodeModulesPath = path.join(__dirname, '..', 'node_modules');
  
  // Try to find electron in pnpm store
  const pnpmStorePath = path.join(nodeModulesPath, '.pnpm');
  if (fs.existsSync(pnpmStorePath)) {
    try {
      const entries = fs.readdirSync(pnpmStorePath);
      // Find all electron entries (there might be multiple versions)
      const electronEntries = entries.filter(entry => entry.startsWith('electron@'));
      
      if (electronEntries.length > 0) {
        // Try each electron entry (prefer latest version if multiple)
        for (const electronEntry of electronEntries) {
          const electronPath = path.join(
            pnpmStorePath,
            electronEntry,
            'node_modules',
            'electron',
            'cli.js'
          );
          
          if (fs.existsSync(electronPath)) {
            console.log(`[Electron Launcher] Found Electron in pnpm store: ${electronEntry}`);
            return electronPath;
          }
        }
        
        console.warn(
          `[Electron Launcher] Found electron entries in pnpm store but cli.js not found:`,
          electronEntries
        );
      }
    } catch (error) {
      console.warn(`[Electron Launcher] Error reading pnpm store:`, error.message);
    }
  }
  
  // Fallback: try node_modules/electron (if hoisted)
  const electronPath = path.join(nodeModulesPath, 'electron', 'cli.js');
  if (fs.existsSync(electronPath)) {
    console.log(`[Electron Launcher] Found Electron in node_modules (hoisted)`);
    return electronPath;
  }
  
  // Additional fallback: try to find electron binary directly
  const electronBinPath = path.join(nodeModulesPath, 'electron', 'dist', 'Electron.app', 'Contents', 'MacOS', 'Electron');
  if (fs.existsSync(electronBinPath)) {
    console.log(`[Electron Launcher] Found Electron binary directly`);
    return electronBinPath;
  }
  
  // Last resort: try to use electron from PATH
  console.error('[Electron Launcher] Electron not found in node_modules or pnpm store');
  console.error('[Electron Launcher] Searched locations:');
  console.error(`  - ${pnpmStorePath}`);
  console.error(`  - ${electronPath}`);
  console.error(`  - ${electronBinPath}`);
  throw new Error(
    'Electron not found. Please run: pnpm install\n' +
    'If the issue persists, try: pnpm add -D electron'
  );
}

try {
  const electronPath = findElectron();
  const args = process.argv.slice(2);
  
  console.log(`[Electron Launcher] Starting Electron from: ${electronPath}`);
  console.log(`[Electron Launcher] Arguments: ${args.join(' ')}`);
  console.log(`[Electron Launcher] Launcher PID: ${process.pid}`);
  
  // Spawn electron process
  const electronProcess = spawn('node', [electronPath, ...args], {
    stdio: 'inherit',
    cwd: path.join(__dirname, '..'),
    env: {
      ...process.env,
      NODE_ENV: process.env.NODE_ENV || 'development'
    }
  });
  
  electronProcess.on('spawn', () => {
    console.log(`[Electron Launcher] Electron process spawned successfully (PID: ${electronProcess.pid})`);
  });
  
  electronProcess.on('error', (error) => {
    console.error('[Electron Launcher] Failed to start Electron:', error);
    console.error('[Electron Launcher] Error details:', {
      message: error.message,
      code: error.code,
      path: electronPath,
      launcherPid: process.pid
    });
    process.exit(1);
  });
  
  electronProcess.on('exit', (code, signal) => {
    if (signal) {
      console.log(`[Electron Launcher] Electron process terminated by signal: ${signal}`);
    } else if (code !== 0) {
      console.error(`[Electron Launcher] Electron process exited with code: ${code}`);
    }
    process.exit(code || 0);
  });
  
  // Handle process termination signals
  process.on('SIGINT', () => {
    console.log('[Electron Launcher] Received SIGINT, terminating Electron...');
    electronProcess.kill('SIGINT');
  });
  
  process.on('SIGTERM', () => {
    console.log('[Electron Launcher] Received SIGTERM, terminating Electron...');
    electronProcess.kill('SIGTERM');
  });
} catch (error) {
  console.error('[Electron Launcher] Fatal error:', error.message);
  process.exit(1);
}

