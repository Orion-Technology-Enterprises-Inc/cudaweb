/**
 * Debug script to check if a specific model is being scanned correctly
 * Run this in Node.js to test model scanning
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

// Model to search for
const MODEL_NAME = 'Qwen2.5-1.5B-Instruct';
const MODEL_ID_PATTERNS = [
  'Qwen/Qwen2.5-1.5B-Instruct',
  'qwen/Qwen2.5-1.5B-Instruct',
  'Qwen2.5-1.5B-Instruct'
];

function getHuggingFaceCachePaths() {
  const platform = process.platform;
  const homeDir = os.homedir();
  const paths = [];
  
  if (process.env.HF_HOME) {
    paths.push(path.join(process.env.HF_HOME, 'hub'));
  }
  
  const standardCache = path.join(homeDir, '.cache', 'huggingface', 'hub');
  paths.push(standardCache);
  
  if (platform === 'win32') {
    if (process.env.LOCALAPPDATA) {
      paths.push(path.join(process.env.LOCALAPPDATA, 'huggingface', 'hub'));
    }
    if (process.env.APPDATA) {
      paths.push(path.join(process.env.APPDATA, 'huggingface', 'hub'));
    }
    if (process.env.USERPROFILE) {
      paths.push(path.join(process.env.USERPROFILE, '.cache', 'huggingface', 'hub'));
    }
    paths.push(path.join(homeDir, 'AppData', 'Local', 'huggingface', 'hub'));
    paths.push(path.join(homeDir, 'AppData', 'Roaming', 'huggingface', 'hub'));
  } else if (platform === 'darwin') {
    paths.push(path.join(homeDir, 'Library', 'Caches', 'huggingface', 'hub'));
  }
  
  return [...new Set(paths)].map(p => path.normalize(p));
}

function getAppDataDir() {
  const homeDir = os.homedir();
  const platform = process.platform;

  if (platform === 'darwin') {
    return path.join(homeDir, 'Library', 'Application Support', 'cudaweb', 'models', 'downloaded');
  } else if (platform === 'win32') {
    const appData = process.env.APPDATA || path.join(homeDir, 'AppData', 'Roaming');
    return path.join(appData, 'cudaweb', 'models', 'downloaded');
  } else {
    const xdgDataHome = process.env.XDG_DATA_HOME || path.join(homeDir, '.local', 'share');
    return path.join(xdgDataHome, 'cudaweb', 'models', 'downloaded');
  }
}

function searchForModel(dirPath, modelName, depth = 0, maxDepth = 3) {
  const results = [];
  
  if (depth > maxDepth) return results;
  if (!fs.existsSync(dirPath)) return results;
  
  try {
    const entries = fs.readdirSync(dirPath, { withFileTypes: true });
    
    // Check if current directory contains the model
    const configPath = path.join(dirPath, 'config.json');
    if (fs.existsSync(configPath)) {
      try {
        const config = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
        const modelNameFromConfig = config._name_or_path || '';
        const dirName = path.basename(dirPath);
        
        // Check if this matches our model
        if (modelNameFromConfig.includes(modelName) || 
            dirName.includes(modelName) ||
            dirPath.includes(modelName)) {
          results.push({
            path: dirPath,
            config: {
              _name_or_path: config._name_or_path,
              model_type: config.model_type,
              architectures: config.architectures
            },
            dirName: dirName
          });
        }
      } catch (e) {
        // Not a valid config
      }
    }
    
    // Recursively search subdirectories
    for (const entry of entries) {
      if (entry.isDirectory() && !entry.name.startsWith('.') && 
          entry.name !== 'node_modules' && entry.name !== '__pycache__') {
        const subPath = path.join(dirPath, entry.name);
        const subResults = searchForModel(subPath, modelName, depth + 1, maxDepth);
        results.push(...subResults);
      }
    }
  } catch (e) {
    // Skip directories we can't read
  }
  
  return results;
}

console.log('=== Model Scanner Debug ===');
console.log('Searching for:', MODEL_NAME);
console.log('Platform:', process.platform);
console.log('');

// Check HF cache paths
console.log('--- Checking Hugging Face Cache Paths ---');
const hfCachePaths = getHuggingFaceCachePaths();
for (const cachePath of hfCachePaths) {
  console.log(`Checking: ${cachePath}`);
  if (fs.existsSync(cachePath)) {
    console.log('  ✓ Path exists');
    const results = searchForModel(cachePath, MODEL_NAME, 0, 2);
    if (results.length > 0) {
      console.log(`  ✓ Found ${results.length} potential match(es):`);
      results.forEach((r, i) => {
        console.log(`    ${i + 1}. ${r.path}`);
        console.log(`       Config name: ${r.config._name_or_path || 'N/A'}`);
        console.log(`       Dir name: ${r.dirName}`);
      });
    } else {
      console.log('  ✗ No matches found');
    }
  } else {
    console.log('  ✗ Path does not exist');
  }
  console.log('');
}

// Check app data directory
console.log('--- Checking App Data Directory ---');
const appDataDir = getAppDataDir();
console.log(`Checking: ${appDataDir}`);
if (fs.existsSync(appDataDir)) {
  console.log('  ✓ Path exists');
  const results = searchForModel(appDataDir, MODEL_NAME, 0, 2);
  if (results.length > 0) {
    console.log(`  ✓ Found ${results.length} potential match(es):`);
    results.forEach((r, i) => {
      console.log(`    ${i + 1}. ${r.path}`);
      console.log(`       Config name: ${r.config._name_or_path || 'N/A'}`);
      console.log(`       Dir name: ${r.dirName}`);
    });
  } else {
    console.log('  ✗ No matches found');
    // List what's actually there
    try {
      const entries = fs.readdirSync(appDataDir);
      console.log(`  Directory contents: ${entries.join(', ')}`);
    } catch (e) {
      console.log('  Could not read directory');
    }
  }
} else {
  console.log('  ✗ Path does not exist');
}
console.log('');

// Check for models-- pattern in HF cache
console.log('--- Checking HF Cache models-- directories ---');
for (const cachePath of hfCachePaths) {
  if (!fs.existsSync(cachePath)) continue;
  
  try {
    const entries = fs.readdirSync(cachePath, { withFileTypes: true });
    const modelDirs = entries.filter(e => e.isDirectory() && e.name.startsWith('models--'));
    
    console.log(`In ${cachePath}:`);
    for (const modelDir of modelDirs) {
      const modelNameFromDir = modelDir.name.replace('models--', '').replace(/--/g, '/');
      if (modelNameFromDir.toLowerCase().includes(MODEL_NAME.toLowerCase())) {
        console.log(`  ✓ Found: ${modelDir.name} -> ${modelNameFromDir}`);
        
        // Check snapshots
        const snapshotsPath = path.join(cachePath, modelDir.name, 'snapshots');
        if (fs.existsSync(snapshotsPath)) {
          const snapshots = fs.readdirSync(snapshotsPath, { withFileTypes: true });
          console.log(`    Snapshots: ${snapshots.length}`);
          for (const snapshot of snapshots) {
            if (snapshot.isDirectory()) {
              const snapshotPath = path.join(snapshotsPath, snapshot.name);
              const configPath = path.join(snapshotPath, 'config.json');
              if (fs.existsSync(configPath)) {
                console.log(`      - ${snapshot.name}: has config.json`);
              }
            }
          }
        }
      }
    }
  } catch (e) {
    console.log(`  Error reading ${cachePath}: ${e.message}`);
  }
}

console.log('');
console.log('=== Debug Complete ===');
