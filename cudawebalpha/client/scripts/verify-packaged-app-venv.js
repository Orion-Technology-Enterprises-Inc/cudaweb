#!/usr/bin/env node

/**
 * Verify Python/venv state for an installed cudaweb app (e.g. from .dmg).
 * Run from project root or pass path to .app:
 *   node scripts/verify-packaged-app-venv.js
 *   node scripts/verify-packaged-app-venv.js /Applications/cudaweb.app
 *
 * The .dmg does NOT bundle python/venv (see package.json extraResources).
 * Local HF (CUDA) uses the runtime venv at ~/Library/Application Support/cudaweb/runtime/venv,
 * which is created by bootstrap on first launch and installs from python/requirements.txt (includes transformers).
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync } = require('child_process');

const appPath = process.argv[2] || path.join('/Applications', 'cudaweb.app');
const isMac = process.platform === 'darwin';

function report(name, ok, detail) {
  const icon = ok ? '✅' : '❌';
  console.log(`${icon} ${name}${detail ? `: ${detail}` : ''}`);
}

function main() {
  console.log('cudaweb packaged app venv verification\n');
  console.log(`App path: ${appPath}\n`);

  // 1. App bundle: Resources
  const resourcesPath = isMac && appPath.endsWith('.app')
    ? path.join(appPath, 'Contents', 'Resources')
    : path.join(path.dirname(appPath), 'resources');
  const resourcesExists = fs.existsSync(resourcesPath);
  report('App Resources dir exists', resourcesExists, resourcesPath);

  if (resourcesExists) {
    const pythonServices = path.join(resourcesPath, 'python', 'services');
    const workerPy = path.join(resourcesPath, 'python', 'services', 'cuda_llm_worker.py');
    const bundleVenvPython = path.join(resourcesPath, 'python', 'venv', 'bin', 'python3');
    const bundleVenvPythonWin = path.join(resourcesPath, 'python', 'venv', 'Scripts', 'python.exe');
    const isWin = process.platform === 'win32';
    const bundlePython = isWin ? bundleVenvPythonWin : bundleVenvPython;

    report('  python/services exists', fs.existsSync(pythonServices));
    report('  cuda_llm_worker.py in bundle', fs.existsSync(workerPy));
    report('  python/venv in bundle (optional)', fs.existsSync(bundlePython), bundlePython);
    if (!fs.existsSync(bundlePython)) {
      console.log('     (The .dmg build does not include python/venv; Local HF (CUDA) uses runtime venv instead.)');
    }
  }

  // 2. Runtime venv (where bootstrap installs; has requirements.txt including transformers)
  const appName = 'cudaweb';
  let runtimeDir;
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    runtimeDir = path.join(appData, appName, 'runtime');
  } else if (process.platform === 'darwin') {
    runtimeDir = path.join(os.homedir(), 'Library', 'Application Support', appName, 'runtime');
  } else {
    const xdg = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
    runtimeDir = path.join(xdg, appName, 'runtime');
  }
  const runtimeVenvPython = path.join(runtimeDir, 'venv', process.platform === 'win32' ? 'Scripts' : 'bin', process.platform === 'win32' ? 'python.exe' : 'python3');
  const runtimeVenvExists = fs.existsSync(runtimeVenvPython);
  report('Runtime venv Python exists', runtimeVenvExists, runtimeVenvPython);

  if (runtimeVenvExists) {
    const check = spawnSync(runtimeVenvPython, ['-c', 'import transformers; print("ok")'], { encoding: 'utf8', timeout: 10000 });
    const hasTransformers = check.status === 0 && (check.stdout || '').trim() === 'ok';
    report('  transformers importable in runtime venv', hasTransformers);
    if (!hasTransformers && check.stderr) {
      console.log('     stderr:', check.stderr.trim().split('\n')[0]);
    }
  } else {
    console.log('     (Run the app once and wait for setup to finish; bootstrap creates this venv and installs transformers.)');
  }

  console.log('');
}

main();
