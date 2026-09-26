#!/usr/bin/env node

/**
 * Download Python binaries for bundling with the app
 * Simple script to download Python per platform
 */

const fs = require('fs');
const path = require('path');
const https = require('https');
const { spawnSync } = require('child_process');

const PYTHON_VERSION = '3.11.9'; // Version for Windows (Python.org)
const PYTHON_VERSION_STANDALONE = '3.11.8'; // Version for macOS/Linux (python-build-standalone - 3.11.9 not available)
const BUNDLE_DIR = path.join(__dirname, '..', 'python', 'bundled');
const ARCHIVES_DIR = path.join(BUNDLE_DIR, 'archives');

// Python download URLs per platform
// Note: python-build-standalone moved from indygreg to astral-sh
// Release tags are date-based (e.g., 20240224), not version-based
// install_only variants use .tar.gz format, not .tar.zst
// Using release 20240224 which contains Python 3.11.8 (3.11.9 may not be available)
const RELEASE_TAG = '20240224';
const PYTHON_URLS = {
  'darwin-arm64': {
    // python-build-standalone provides standalone Python builds for macOS
    // Format: cpython-{version}+{date}-{platform}-{arch}-install_only.tar.gz
    url: `https://github.com/astral-sh/python-build-standalone/releases/download/${RELEASE_TAG}/cpython-${PYTHON_VERSION_STANDALONE}+${RELEASE_TAG}-aarch64-apple-darwin-install_only.tar.gz`,
    type: 'tgz',
    extract: false
  },
  'darwin-x64': {
    url: `https://github.com/astral-sh/python-build-standalone/releases/download/${RELEASE_TAG}/cpython-${PYTHON_VERSION_STANDALONE}+${RELEASE_TAG}-x86_64-apple-darwin-install_only.tar.gz`,
    type: 'tgz',
    extract: false
  },
  'win32-x64': {
    url: `https://www.python.org/ftp/python/${PYTHON_VERSION}/python-${PYTHON_VERSION}-embed-amd64.zip`,
    type: 'zip',
    extract: false
  },
  'linux-x64': {
    // Use python-build-standalone for Linux too
    url: `https://github.com/astral-sh/python-build-standalone/releases/download/${RELEASE_TAG}/cpython-${PYTHON_VERSION_STANDALONE}+${RELEASE_TAG}-x86_64-unknown-linux-gnu-install_only.tar.gz`,
    type: 'tgz',
    extract: false
  }
};

function log(message) {
  console.log(`[download-python] ${message}`);
}

function downloadFile(url, dest) {
  return new Promise((resolve, reject) => {
    log(`Downloading ${url}...`);
    const file = fs.createWriteStream(dest);
    
    https.get(url, (response) => {
      if (response.statusCode === 302 || response.statusCode === 301) {
        // Follow redirect
        return downloadFile(response.headers.location, dest).then(resolve).catch(reject);
      }
      
      if (response.statusCode !== 200) {
        reject(new Error(`Failed to download: ${response.statusCode}`));
        return;
      }
      
      response.pipe(file);
      file.on('finish', () => {
        file.close();
        log(`Downloaded to ${dest}`);
        resolve();
      });
    }).on('error', (err) => {
      fs.unlinkSync(dest);
      reject(err);
    });
  });
}

// Extraction functions removed - extraction happens at runtime, not during build

/**
 * Download Python archive only (no extraction during build)
 * Archives will be extracted at runtime
 */
async function downloadPython(platform, arch) {
  const platformKey = `${platform}-${arch}`;
  const baseConfig = PYTHON_URLS[platformKey];
  
  if (!baseConfig) {
    throw new Error(`Unsupported platform: ${platformKey}`);
  }
  
  if (!baseConfig.url) {
    log(`No download URL for ${platformKey}`);
    return null;
  }
  
  // Create archives directory
  if (!fs.existsSync(ARCHIVES_DIR)) {
    fs.mkdirSync(ARCHIVES_DIR, { recursive: true });
  }
  
  // Archive filename: {platform}-{arch}.{ext}
  const archiveFilename = `${platformKey}.${baseConfig.type}`;
  const archivePath = path.join(ARCHIVES_DIR, archiveFilename);
  
  // Check if archive already exists
  if (fs.existsSync(archivePath)) {
    log(`Archive already exists at ${archivePath}`);
    return archivePath;
  }
  
  // Download archive
  log(`Downloading Python archive for ${platformKey}...`);
  await downloadFile(baseConfig.url, archivePath);
  
  // Verify archive exists
  if (fs.existsSync(archivePath)) {
    const stats = fs.statSync(archivePath);
    log(`Archive downloaded: ${archivePath} (${(stats.size / 1024 / 1024).toFixed(2)} MB)`);
    return archivePath;
  }
  
  return null;
}

// Main
const platform = process.platform;
const arch = process.arch === 'arm64' ? 'arm64' : 'x64';

if (require.main === module) {
  downloadPython(platform, arch)
    .then((archivePath) => {
      if (archivePath) {
        log(`Success! Archive downloaded: ${archivePath}`);
        log(`Archive will be extracted at runtime on first app launch.`);
        process.exit(0);
      } else {
        log(`Archive download incomplete.`);
        process.exit(1);
      }
    })
    .catch((err) => {
      console.error(`Error: ${err.message}`);
      process.exit(1);
    });
}

module.exports = { downloadPython, PYTHON_VERSION };
