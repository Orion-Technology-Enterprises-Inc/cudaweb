import { NextResponse } from 'next/server';
import fs from 'fs';
import os from 'os';
import path from 'path';

// Shared utility functions
const readConfig = dirPath => {
  try {
    const configPath = path.join(dirPath, 'config.json');
    if (fs.existsSync(configPath)) {
      return JSON.parse(fs.readFileSync(configPath, 'utf-8'));
    }
  } catch {
    // Ignore errors reading config
  }
  return null;
};

const cleanModelName = nameOrPath => {
  if (!nameOrPath) return null;

  let cleaned = nameOrPath
    .replace(/\\/g, '/')
    .replace(/^.*models--/, '')
    .replace(/--/g, '/')
    .replace(/\/snapshots\/[^/]+/, '')
    .replace(/^\/+/, '')
    .trim();

  if (cleaned.includes('/') && !cleaned.startsWith('/') && cleaned.split('/').length === 2) {
    return cleaned;
  }

  const parts = cleaned.split('/').filter(p => p && p !== 'snapshots' && !/^[a-f0-9]{40}$/i.test(p));
  if (parts.length >= 2) return parts.slice(-2).join('/');
  if (parts.length === 1) return parts[0];

  if (nameOrPath && !nameOrPath.includes('ForCausalLM') && !nameOrPath.includes('ForConditional')) {
    return nameOrPath;
  }

  return cleaned || null;
};

const cleanArchitectureName = archName => {
  if (!archName) return null;
  return archName
    .replace(/ForCausalLM$/, '')
    .replace(/ForConditionalGeneration$/, '')
    .replace(/ForSequenceClassification$/, '')
    .replace(/Model$/, '')
    .trim();
};

const extractModelNameFromPath = absolutePath => {
  // Normalize path separators for cross-platform compatibility
  const normalizedPath = absolutePath.replace(/\\/g, '/');

  // Priority 1: HF cache directory structure (most reliable)
  // Handle both forward and backslashes in path
  const hfCacheMatch = normalizedPath.match(/models--([^\/\\]+)--([^\/\\]+)/);
  if (hfCacheMatch) return `${hfCacheMatch[1]}/${hfCacheMatch[2]}`;

  // Priority 2: App data downloaded structure
  const downloadedMatch = normalizedPath.match(/models[\/\\]downloaded[\/\\]([^\/\\]+)[\/\\]([^\/\\]+)(?:[\/\\]|$)/);
  if (downloadedMatch) return `${downloadedMatch[1]}/${downloadedMatch[2]}`;

  return null;
};

const getModelNameFromConfig = (dirPath, modelNameFromDir = null) => {
  const config = readConfig(dirPath);
  if (!config) return null;

  if (config._name_or_path) {
    const cleaned = cleanModelName(config._name_or_path);
    if (cleaned && !cleaned.includes('ForCausalLM') && !cleaned.includes('ForConditional')) {
      return cleaned;
    }
  }

  if (modelNameFromDir) return modelNameFromDir;

  const absolutePath = path.resolve(dirPath);
  const pathName = extractModelNameFromPath(absolutePath);
  if (pathName) return pathName;

  if (config.architectures?.length > 0) {
    const cleanedArch = cleanArchitectureName(config.architectures[0]);
    if (cleanedArch) return cleanedArch;
  }

  return config.model_type || null;
};

const isLocalHFModel = dirPath => {
  try {
    const config = readConfig(dirPath);
    if (!config) return false;

    // Check model name/path for Local HF (CUDA) indicators
    const modelName = (config._name_or_path || '').toLowerCase();
    const dirName = path.basename(dirPath).toLowerCase();
    const absolutePath = path.resolve(dirPath).toLowerCase();

    if (modelName.includes('localhf') || dirName.includes('localhf') || absolutePath.includes('localhf')) {
      return true;
    }

    // Check for CUDA-specific files
    const files = fs.readdirSync(dirPath);
    if (files.some(f => f.toLowerCase().endsWith('.localhf') || f.toLowerCase().includes('localhf'))) {
      return true;
    }

    return false;
  } catch {
    return false;
  }
};

const isTrainable = dirPath => {
  const config = readConfig(dirPath);
  if (!config) return false;

  // Local HF (CUDA) models are trainable via the Local HF (CUDA) backend (user selects in UI)
  if (isLocalHFModel(dirPath)) {
    return true;
  }

  const architectures = config.architectures || [];
  const hasCausalLM = architectures.some(
    arch =>
      arch.includes('CausalLM') ||
      arch.includes('ForCausalLM') ||
      arch.includes('GPT') ||
      arch.includes('Llama') ||
      arch.includes('Mistral') ||
      arch.includes('Phi') ||
      arch.includes('Qwen') ||
      arch.includes('Gemma') ||
      arch.includes('Bloom')
  );

  const modelType = (config.model_type || '').toLowerCase();
  const isCausalType = [
    'gpt2',
    'gpt_neo',
    'gptj',
    'gpt_neox',
    'llama',
    'mistral',
    'phi',
    'qwen',
    'gemma',
    'bloom',
    'opt',
    'falcon',
    'mpt'
  ].some(type => modelType.includes(type));

  return hasCausalLM || isCausalType;
};

const hasModelFiles = files => {
  return files.some(file => {
    const lowerFile = file.toLowerCase();
    return (
      file === 'pytorch_model.bin' ||
      file === 'model.safetensors' ||
      file.startsWith('pytorch_model') ||
      file.startsWith('model-') ||
      lowerFile.endsWith('.safetensors') ||
      lowerFile.endsWith('.bin') ||
      file.match(/^pytorch_model-\d+-of-\d+\.bin$/i) !== null ||
      file.match(/^model-\d+-of-\d+\.safetensors$/i) !== null ||
      file === 'model.safetensors.index.json' ||
      file === 'pytorch_model.bin.index.json'
    );
  });
};

const hasTokenizerFiles = files => {
  return files.some(
    file =>
      file === 'tokenizer.json' ||
      file === 'tokenizer_config.json' ||
      file === 'tokenizer.model' ||
      file.startsWith('tokenizer')
  );
};

const hasModelInSubdir = (dirPath, files) => {
  try {
    const subdirs = files.filter(f => {
      try {
        return fs.statSync(path.join(dirPath, f)).isDirectory();
      } catch {
        return false;
      }
    });

    for (const subdir of subdirs) {
      const subdirPath = path.join(dirPath, subdir);
      try {
        const subdirFiles = fs.readdirSync(subdirPath);
        if (
          subdirFiles.some(
            f =>
              f.endsWith('.safetensors') || f.endsWith('.bin') || f.startsWith('model') || f.startsWith('pytorch_model')
          )
        ) {
          return true;
        }
      } catch {
        // Ignore errors
      }
    }
  } catch {
    // Ignore errors
  }
  return false;
};

const isValidModel = dirPath => {
  try {
    // Early validation: Check config.json exists before reading directory contents
    const configPath = path.join(dirPath, 'config.json');
    if (!fs.existsSync(configPath)) {
      return false;
    }

    const files = fs.readdirSync(dirPath);
    return hasModelFiles(files) || hasTokenizerFiles(files) || hasModelInSubdir(dirPath, files);
  } catch {
    return false;
  }
};

const isCompleteModel = dirPath => {
  try {
    const files = fs.readdirSync(dirPath);

    if (
      files.some(f => f.endsWith('.tmp') || f.endsWith('.incomplete') || f.endsWith('.part') || f.includes('.tmp.'))
    ) {
      return false;
    }

    const modelFiles = files.filter(file => {
      const lowerFile = file.toLowerCase();
      return (
        file === 'pytorch_model.bin' ||
        file === 'model.safetensors' ||
        file.startsWith('pytorch_model') ||
        file.startsWith('model-') ||
        lowerFile.endsWith('.safetensors') ||
        lowerFile.endsWith('.bin')
      );
    });

    if (modelFiles.length > 0) {
      for (const file of modelFiles) {
        try {
          const stats = fs.statSync(path.join(dirPath, file));
          if (stats.size < 1024 * 1024 && !file.includes('index')) {
            return false;
          }
        } catch {
          return false;
        }
      }
    }

    const hasIndexFile = files.some(f => f === 'model.safetensors.index.json' || f === 'pytorch_model.bin.index.json');

    if (hasIndexFile) {
      try {
        const indexFile = files.find(f => f === 'model.safetensors.index.json' || f === 'pytorch_model.bin.index.json');
        const index = JSON.parse(fs.readFileSync(path.join(dirPath, indexFile), 'utf-8'));

        if (index.weight_map) {
          const weightFiles = new Set(Object.values(index.weight_map));
          for (const weightFile of weightFiles) {
            if (!fs.existsSync(path.join(dirPath, weightFile))) {
              return false;
            }
          }
        }
      } catch {
        return false;
      }
    }

    return (
      modelFiles.length > 0 ||
      files
        .filter(f => {
          try {
            return fs.statSync(path.join(dirPath, f)).isDirectory();
          } catch {
            return false;
          }
        })
        .some(subdir => {
          try {
            const subdirFiles = fs.readdirSync(path.join(dirPath, subdir));
            return subdirFiles.some(
              f => (f.endsWith('.safetensors') || f.endsWith('.bin')) && !f.includes('tokenizer')
            );
          } catch {
            return false;
          }
        })
    );
  } catch {
    return false;
  }
};

/**
 * Total bytes of weight files in a model directory.
 *
 * cudawebDC sizes the VRAM/RAM split from this: without it every downloaded
 * model that is not in the fine-tuning catalogue reports "size not known" and
 * the split can only be guessed. Only weight shards are counted - tokenizer
 * and config files are noise at this scale - and the walk is one level deep,
 * which covers both the flat layout and HF's snapshots/<sha>/ layout.
 */
const WEIGHT_EXT = /\.(safetensors|bin|gguf|pt|pth|onnx)$/i;

const modelSizeBytes = dirPath => {
  let total = 0;
  const addFrom = dir => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (_) {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      try {
        if (entry.isFile() && WEIGHT_EXT.test(entry.name)) {
          total += fs.statSync(full).size;
        } else if (entry.isSymbolicLink() && WEIGHT_EXT.test(entry.name)) {
          // HF caches materialise shards as links into blobs/.
          total += fs.statSync(full).size;
        }
      } catch (_) {
        /* a shard that vanished mid-scan */
      }
    }
  };
  addFrom(dirPath);
  return total;
};

/**
 * Is this model able to accept images?
 *
 * Every scanned model was reported as `type: 'text'`, unconditionally. The
 * image pipeline gates on `model.type === 'vision'` in half a dozen places, so
 * a downloaded VLM - SmolVLM2, PaddleOCR-VL, Qwen2.5-VL - registered as a text
 * model and every one of those checks rejected it. Nothing in the list could
 * ever count as a vision model unless the user knew to change the dropdown by
 * hand after adding it.
 *
 * `config.json` is authoritative: a vision-language model carries a
 * `vision_config` block (or an image-shaped model_type). The repo name is the
 * fallback for the handful that do not.
 */
const VISION_NAME_HINT =
  /(^|[-_/])(vl|vlm|vision|llava|pixtral|internvl|moondream|idefics|smolvlm|paddleocr|got-ocr|florence|phi-?4-multimodal)([-_/]|$)/i;

const detectIsVision = (dirPath, modelName = '') => {
  try {
    const configPath = path.join(dirPath, 'config.json');
    if (fs.existsSync(configPath)) {
      const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      if (config.vision_config || config.image_token_id !== undefined) return true;
      const modelType = String(config.model_type || '').toLowerCase();
      if (/vl|vision|image_text|llava|idefics|smolvlm|paddleocr/.test(modelType)) return true;
      const arch = (config.architectures || []).join(' ');
      if (/Vision2Seq|ImageTextToText|ConditionalGeneration|VLForCausalLM/i.test(arch)) {
        // ConditionalGeneration alone also covers seq2seq text models, so
        // require some image signal alongside it.
        if (config.vision_config || VISION_NAME_HINT.test(modelName)) return true;
      }
    }
  } catch (_) {
    // An unreadable config is not a reason to fail the scan.
  }
  return VISION_NAME_HINT.test(modelName || '');
};

const createModelEntry = (dirPath, modelNameFromDir = null) => {
  const absolutePath = path.resolve(dirPath);
  let modelName = getModelNameFromConfig(dirPath, modelNameFromDir);

  if (!modelName) {
    const dirName = path.basename(dirPath);
    if (/^[a-f0-9]{40}$/i.test(dirName)) {
      const parentName = path.basename(path.dirname(dirPath));
      modelName = parentName !== 'snapshots' ? parentName : dirName;
    } else {
      modelName = dirName;
    }
  }

  const isVision = detectIsVision(dirPath, modelName);

  return {
    id: `local-hf-${absolutePath.replace(/[^a-zA-Z0-9]/g, '-')}`,
    modelId: absolutePath,
    modelName,
    providerId: 'huggingface',
    providerName: 'Hugging Face (Local)',
    type: isVision ? 'vision' : 'text',
    isVlm: isVision,
    modality: isVision ? 'vision' : 'text',
    path: absolutePath,
    relativePath: path.relative(process.cwd(), dirPath),
    status: 1,
    trainable: isTrainable(dirPath),
    isComplete: isCompleteModel(dirPath),
    // Consumed by cudawebDC to size the VRAM/RAM split.
    sizeBytes: modelSizeBytes(dirPath)
  };
};

// App name variants: Electron may use cudaweb-client (dev) or cudaweb (packaged); legacy used cudaweb
const APP_NAME_VARIANTS = ['cudaweb-client', 'cudaweb', 'cudaweb'];

/**
 * Returns all candidate "downloaded models" directories to scan.
 * Electron sets CUDAWEB_USER_DATA to the real userData path (e.g. .../cudaweb-client);
 * the list also includes other variants so models show up on new Macs or after reinstall.
 */
const getAppDataDirCandidates = () => {
  const homeDir = os.homedir();
  const platform = process.platform;
  const candidates = [];

  if (process.env.CUDAWEB_USER_DATA) {
    candidates.push(path.join(process.env.CUDAWEB_USER_DATA, 'models', 'downloaded'));
  }
  if (platform === 'darwin') {
    const base = path.join(homeDir, 'Library', 'Application Support');
    for (const appName of APP_NAME_VARIANTS) {
      candidates.push(path.join(base, appName, 'models', 'downloaded'));
    }
  } else if (platform === 'win32') {
    const appData = process.env.APPDATA || path.join(homeDir, 'AppData', 'Roaming');
    for (const appName of APP_NAME_VARIANTS) {
      candidates.push(path.join(appData, appName, 'models', 'downloaded'));
    }
  } else {
    const xdgDataHome = process.env.XDG_DATA_HOME || path.join(homeDir, '.local', 'share');
    for (const appName of APP_NAME_VARIANTS) {
      candidates.push(path.join(xdgDataHome, appName, 'models', 'downloaded'));
    }
  }
  return [...new Set(candidates)].map(p => path.normalize(p));
};

/** @deprecated Use getAppDataDirCandidates(); kept for backward compat. */
const getAppDataDir = () => {
  const candidates = getAppDataDirCandidates();
  return candidates.length ? candidates[0] : path.join(os.homedir(), '.local', 'share', 'cudaweb', 'models', 'downloaded');
};

/**
 * Get platform-specific HuggingFace cache paths
 * @returns {string[]} Array of HuggingFace cache paths to check (normalized)
 */
function getHuggingFaceCachePaths() {
  const platform = process.platform;
  const homeDir = os.homedir();
  const paths = [];
  
  // Check environment variable first
  if (process.env.HF_HOME) {
    const hfHomePath = path.join(process.env.HF_HOME, 'hub');
    paths.push(path.normalize(hfHomePath));
  }
  
  // Standard HuggingFace cache location (used by transformers library)
  // This is the default on all platforms
  const standardCache = path.join(homeDir, '.cache', 'huggingface', 'hub');
  paths.push(path.normalize(standardCache));
  
  // Platform-specific alternative locations
  if (platform === 'win32') {
    // Windows: Check multiple possible locations
    // 1. LOCALAPPDATA (most common on Windows)
    if (process.env.LOCALAPPDATA) {
      const localAppDataPath = path.join(process.env.LOCALAPPDATA, 'huggingface', 'hub');
      paths.push(path.normalize(localAppDataPath));
    }
    
    // 2. APPDATA (Roaming) - sometimes used
    if (process.env.APPDATA) {
      const appDataPath = path.join(process.env.APPDATA, 'huggingface', 'hub');
      paths.push(path.normalize(appDataPath));
    }
    
    // 3. USERPROFILE\.cache\huggingface\hub (fallback)
    if (process.env.USERPROFILE) {
      const userProfileCache = path.join(process.env.USERPROFILE, '.cache', 'huggingface', 'hub');
      paths.push(path.normalize(userProfileCache));
    }
    
    // 4. Home directory AppData\Local (fallback)
    const homeAppDataLocal = path.join(homeDir, 'AppData', 'Local', 'huggingface', 'hub');
    paths.push(path.normalize(homeAppDataLocal));
    
    // 5. Home directory AppData\Roaming (fallback)
    const homeAppDataRoaming = path.join(homeDir, 'AppData', 'Roaming', 'huggingface', 'hub');
    paths.push(path.normalize(homeAppDataRoaming));
  } else if (platform === 'darwin') {
    // macOS also check Library/Caches
    const macCachePath = path.join(homeDir, 'Library', 'Caches', 'huggingface', 'hub');
    paths.push(path.normalize(macCachePath));
  }
  
  // Return unique normalized paths
  const uniquePaths = [...new Set(paths)];
  return uniquePaths.map(p => path.normalize(p));
}

const getScanPaths = customPath => {
  const homeDir = os.homedir();
  const platform = process.platform;
  const categorized = {
    hfCachePaths: [],
    appDataDirs: [],
    generic: []
  };

  // HF cache paths (platform-aware, multiple locations)
  const hfCachePaths = getHuggingFaceCachePaths();
  for (const hfCachePath of hfCachePaths) {
    if (fs.existsSync(hfCachePath)) {
      categorized.hfCachePaths.push(hfCachePath);
    }
  }

  // App data directories (all candidates so downloads show on new Mac / cudaweb-client)
  const appDataCandidates = getAppDataDirCandidates();
  for (const dir of appDataCandidates) {
    if (fs.existsSync(dir)) {
      categorized.appDataDirs.push(dir);
    }
  }

  // Generic paths
  if (customPath && fs.existsSync(customPath)) {
    categorized.generic.push(customPath);
  }

  // Build model directories list (remove duplicates)
  const modelDirs = [
    path.join(homeDir, 'models'),
    path.join(homeDir, '.models'),
    path.join(process.cwd(), 'models'),
  ];
  
  // Add platform-specific common locations
  if (platform === 'win32') {
    // Use USERPROFILE if available, otherwise fallback to homeDir
    // On Windows, USERPROFILE is more reliable than os.homedir() in some edge cases
    const userProfile = process.env.USERPROFILE || homeDir;
    modelDirs.push(
      path.join(userProfile, 'Documents', 'models'),
      path.join(userProfile, 'Downloads', 'models'),
      path.join(userProfile, 'Desktop', 'models') // Also check Desktop
    );
  } else if (platform === 'darwin') {
    modelDirs.push(
      path.join(homeDir, 'Documents', 'models'),
      path.join(homeDir, 'Downloads', 'models')
    );
  } else {
    // Linux
    modelDirs.push(
      path.join(homeDir, '.local', 'models')
    );
  }
  
  // Remove duplicates
  const uniqueDirs = [...new Set(modelDirs)];

  for (const modelDir of uniqueDirs) {
    if (fs.existsSync(modelDir)) {
      categorized.generic.push(modelDir);
    }
  }

  return categorized;
};

// Specialized scanner for HF cache structure: models--org--model/snapshots/hash/
const scanHFCache = (hfCachePath, seenPaths, localModels) => {
  try {
    // Normalize the cache path for Windows compatibility
    const normalizedCachePath = path.normalize(hfCachePath);
    if (!fs.existsSync(normalizedCachePath)) return;
    
    const entries = fs.readdirSync(normalizedCachePath, { withFileTypes: true });

    for (const entry of entries) {
      if (!entry.isDirectory() || !entry.name.startsWith('models--')) {
        continue; // Skip non-model directories
      }

      // Extract model name: models--org--model -> org/model
      const modelNameFromDir = entry.name.replace('models--', '').replace(/--/g, '/');

      const modelCacheDir = path.normalize(path.join(normalizedCachePath, entry.name));
      const snapshotsPath = path.normalize(path.join(modelCacheDir, 'snapshots'));
      
      // Check if snapshots directory exists — use only one snapshot per model to avoid duplicate list entries
      if (fs.existsSync(snapshotsPath)) {
        const snapshots = fs.readdirSync(snapshotsPath, { withFileTypes: true });
        for (const snapshot of snapshots) {
          if (!snapshot.isDirectory()) continue;
          const snapshotPath = path.normalize(path.join(snapshotsPath, snapshot.name));
          const absolutePath = path.normalize(path.resolve(snapshotPath));
          if (seenPaths.has(absolutePath)) continue;
          if (isValidModel(snapshotPath)) {
            seenPaths.add(absolutePath);
            localModels.push(createModelEntry(snapshotPath, modelNameFromDir));
            break; // one entry per cache model (ignore other snapshots)
          }
        }
      } else {
        // Snapshots directory doesn't exist - check if this is an incomplete download
        // Look for refs directory which indicates a download was started
        const refsPath = path.normalize(path.join(modelCacheDir, 'refs'));
        if (fs.existsSync(refsPath)) {
          // This is likely an incomplete download - check if we can find any model files directly
          // Sometimes models are downloaded directly to the cache dir without snapshots structure
          try {
            const files = fs.readdirSync(modelCacheDir);
            // Check if there are any model files in the root (incomplete download)
            if (files.some(f => f === 'config.json' || f.endsWith('.safetensors') || f.endsWith('.bin'))) {
              const absolutePath = path.normalize(path.resolve(modelCacheDir));
              if (!seenPaths.has(absolutePath) && isValidModel(modelCacheDir)) {
                seenPaths.add(absolutePath);
                const modelEntry = createModelEntry(modelCacheDir, modelNameFromDir);
                // Mark as incomplete since snapshots don't exist
                modelEntry.isComplete = false;
                localModels.push(modelEntry);
                console.log(`[Model Scanner] Found incomplete model in cache: ${modelNameFromDir} at ${modelCacheDir}`);
              }
            }
          } catch (err) {
            // Ignore errors checking for incomplete downloads
          }
        }
      }
    }
  } catch (err) {
    // Ignore errors scanning HF cache
    console.warn(`[Model Scanner] Error scanning HF cache at ${hfCachePath}:`, err.message);
  }
};

// Specialized scanner for app data directory: downloaded/org/model/
const scanAppDataDir = (appDataDir, seenPaths, localModels) => {
  try {
    // Normalize the app data directory path for Windows compatibility
    const normalizedAppDataDir = path.normalize(appDataDir);
    if (!fs.existsSync(normalizedAppDataDir)) return;

    const orgDirs = fs.readdirSync(normalizedAppDataDir, { withFileTypes: true });
    for (const orgDir of orgDirs) {
      if (!orgDir.isDirectory()) continue;

      const orgPath = path.normalize(path.join(normalizedAppDataDir, orgDir.name));
      const modelDirs = fs.readdirSync(orgPath, { withFileTypes: true });

      for (const modelDir of modelDirs) {
        if (!modelDir.isDirectory()) continue;

        const modelPath = path.normalize(path.join(orgPath, modelDir.name));
        const absolutePath = path.normalize(path.resolve(modelPath));

        // Use normalized path for comparison (Windows backslash handling)
        if (seenPaths.has(absolutePath)) continue;

        if (isValidModel(modelPath)) {
          seenPaths.add(absolutePath);
          const modelNameFromDir = `${orgDir.name}/${modelDir.name}`;
          const modelEntry = createModelEntry(modelPath, modelNameFromDir);
          localModels.push(modelEntry);
        }
      }
    }
  } catch (err) {
    // Ignore errors scanning app data directory
    console.warn(`[Model Scanner] Error scanning app data directory at ${appDataDir}:`, err.message);
  }
};

// Generic recursive scanner for unknown/custom paths
const scanGenericPath = (dirPath, seenPaths, localModels, depth = 0, maxDepth = 3) => {
  if (depth > maxDepth) return;

  try {
    // Normalize the directory path for Windows compatibility
    const normalizedDirPath = path.normalize(dirPath);
    if (!fs.existsSync(normalizedDirPath)) return;
    
    const entries = fs.readdirSync(normalizedDirPath, { withFileTypes: true });

    // Check if current directory is a model
    if (isValidModel(normalizedDirPath)) {
      const absolutePath = path.normalize(path.resolve(normalizedDirPath));

      // Skip if already seen (use normalized path for comparison)
      if (seenPaths.has(absolutePath)) return;
      seenPaths.add(absolutePath);

      // Try to extract model name from path structure
      const modelNameFromDir = extractModelNameFromPath(absolutePath);
      const modelEntry = createModelEntry(normalizedDirPath, modelNameFromDir);
      localModels.push(modelEntry);
      return; // Don't scan inside model directories
    }

    // Recursively scan subdirectories
    for (const entry of entries) {
      if (
        entry.isDirectory() &&
        !entry.name.startsWith('.') &&
        entry.name !== 'node_modules' &&
        entry.name !== '__pycache__'
      ) {
        const subPath = path.normalize(path.join(normalizedDirPath, entry.name));
        scanGenericPath(subPath, seenPaths, localModels, depth + 1, maxDepth);
      }
    }
  } catch (err) {
    // Skip directories we can't read
    console.warn(`[Model Scanner] Error scanning generic path at ${dirPath}:`, err.message);
  }
};

/**
 * Scan for locally available Hugging Face models
 * Checks common locations:
 * - ~/.cache/huggingface/hub/models--*
 * - User-specified directories
 * - Current working directory models folder
 */
export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url);
    const customPath = searchParams.get('path');
    const trainableOnly = searchParams.get('trainableOnly') !== 'false';
    const includeIncomplete = searchParams.get('includeIncomplete') === 'true';
    const diagnose = searchParams.get('diagnose');
    
    // Diagnostic mode - check for a specific model
    if (diagnose) {
      const diagnosticResults = await diagnoseModel(diagnose);
      return NextResponse.json({
        success: true,
        diagnostic: diagnosticResults
      });
    }

    const localModels = [];
    const seenPaths = new Set();
    const categorizedPaths = getScanPaths(customPath);
    
    // Debug logging: Log all cache paths that will be scanned
    console.log('[Model Scanner] Starting model scan...');
    console.log('[Model Scanner] Platform:', process.platform);
    console.log('[Model Scanner] HF Cache paths to scan:', categorizedPaths.hfCachePaths.map(p => path.normalize(p)));
    if (categorizedPaths.appDataDirs.length) {
      console.log('[Model Scanner] App data directories:', categorizedPaths.appDataDirs.map(p => path.normalize(p)));
    }
    console.log('[Model Scanner] Generic paths to scan:', categorizedPaths.generic.map(p => path.normalize(p)));

    // Phase 1: Known structures (fast path)
    // Scan all HF cache paths with specialized scanner
    const modelsBeforeHFCache = localModels.length;
    for (const hfCachePath of categorizedPaths.hfCachePaths) {
      const normalizedPath = path.normalize(hfCachePath);
      const modelsBefore = localModels.length;
      console.log(`[Model Scanner] Scanning HF cache: ${normalizedPath}`);
      scanHFCache(normalizedPath, seenPaths, localModels);
      const modelsFound = localModels.length - modelsBefore;
      console.log(`[Model Scanner] Found ${modelsFound} models in ${normalizedPath}`);
    }
    console.log(`[Model Scanner] Total models found in HF cache: ${localModels.length - modelsBeforeHFCache}`);

    // Scan all app data directories (cudaweb-client, cudaweb, etc.) with specialized scanner
    for (const appDataDir of categorizedPaths.appDataDirs) {
      const normalizedAppData = path.normalize(appDataDir);
      const modelsBefore = localModels.length;
      console.log(`[Model Scanner] Scanning app data directory: ${normalizedAppData}`);
      scanAppDataDir(normalizedAppData, seenPaths, localModels);
      const modelsFound = localModels.length - modelsBefore;
      if (modelsFound > 0) console.log(`[Model Scanner] Found ${modelsFound} models in ${normalizedAppData}`);
    }

    // Phase 2: Generic paths (fallback for custom/unknown structures)
    const modelsBeforeGeneric = localModels.length;
    for (const genericPath of categorizedPaths.generic) {
      try {
        const normalizedPath = path.normalize(genericPath);
        if (fs.existsSync(normalizedPath) && fs.statSync(normalizedPath).isDirectory()) {
          const modelsBefore = localModels.length;
          console.log(`[Model Scanner] Scanning generic path: ${normalizedPath}`);
          scanGenericPath(normalizedPath, seenPaths, localModels);
          const modelsFound = localModels.length - modelsBefore;
          console.log(`[Model Scanner] Found ${modelsFound} models in ${normalizedPath}`);
        }
      } catch (err) {
        console.warn(`[Model Scanner] Error scanning generic path ${genericPath}:`, err.message);
      }
    }
    console.log(`[Model Scanner] Total models found in generic paths: ${localModels.length - modelsBeforeGeneric}`);

    console.log(`[Model Scanner] Total models found before filtering: ${localModels.length}`);

    // Deduplicate by model name (same model can appear in app downloaded + HF cache)
    const seenNames = new Set();
    const deduped = localModels.filter((m) => {
      const key = (m.modelName || '').toLowerCase().trim();
      if (!key || seenNames.has(key)) return false;
      seenNames.add(key);
      return true;
    });

    // Filter models
    let filteredModels = deduped;
    
    // For training: enforce strict filtering (complete + trainable + Hugging Face only)
    const isTrainingRequest = trainableOnly && !includeIncomplete;
    
    if (trainableOnly) {
      const beforeFilter = filteredModels.length;
      filteredModels = filteredModels.filter(m => m.trainable === true);
      console.log(`[Model Scanner] Filtered to trainable models: ${beforeFilter} -> ${filteredModels.length}`);
    }
    
    if (!includeIncomplete) {
      const beforeFilter = filteredModels.length;
      filteredModels = filteredModels.filter(m => m.isComplete === true);
      console.log(`[Model Scanner] Filtered to complete models: ${beforeFilter} -> ${filteredModels.length}`);
    }
    
    // For training: only allow Hugging Face models
    if (isTrainingRequest) {
      const beforeFilter = filteredModels.length;
      filteredModels = filteredModels.filter(m => m.providerId === 'huggingface');
      console.log(`[Model Scanner] Filtered to Hugging Face models: ${beforeFilter} -> ${filteredModels.length}`);
    }

    // Sort models by name
    filteredModels.sort((a, b) => a.modelName.toLowerCase().localeCompare(b.modelName.toLowerCase()));

    // Log found models for debugging
    console.log(`[Model Scanner] Final model count: ${filteredModels.length}`);
    if (filteredModels.length > 0) {
      console.log('[Model Scanner] Found models:');
      filteredModels.forEach((model, idx) => {
        console.log(`  ${idx + 1}. ${model.modelName} (${model.providerName}) - Path: ${path.normalize(model.path)} - Trainable: ${model.trainable}, Complete: ${model.isComplete}`);
      });
    }

    // Build scanned paths list for response
    const scannedPaths = [];
    scannedPaths.push(...categorizedPaths.hfCachePaths.map(p => path.normalize(p)));
    scannedPaths.push(...categorizedPaths.appDataDirs.map(p => path.normalize(p)));
    scannedPaths.push(...categorizedPaths.generic.map(p => path.normalize(p)));

    return NextResponse.json({
      success: true,
      models: filteredModels,
      count: filteredModels.length,
      scannedPaths: scannedPaths.filter(p => {
        try {
          return fs.existsSync(p);
        } catch {
          return false;
        }
      }),
      debug: {
        platform: process.platform,
        hfCachePaths: categorizedPaths.hfCachePaths.map(p => path.normalize(p)),
        appDataPaths: categorizedPaths.appDataDirs.map(p => path.normalize(p)),
        genericPaths: categorizedPaths.generic.map(p => path.normalize(p)),
        totalBeforeFilter: localModels.length,
        totalAfterFilter: filteredModels.length
      }
    });
  } catch (error) {
    console.error('Failed to scan local Hugging Face models:', error);
    return NextResponse.json(
      {
        success: false,
        error: error.message || 'Failed to scan local models',
        models: []
      },
      { status: 500 }
    );
  }
}

/**
 * Diagnostic endpoint to check for a specific model
 * GET /api/models/local-huggingface?diagnose=Qwen/Qwen2.5-1.5B-Instruct
 */
async function diagnoseModel(modelName) {
  const results = {
    modelName,
    platform: process.platform,
    searchPaths: [],
    foundLocations: [],
    hfCachePaths: [],
    appDataPaths: [],
    errors: []
  };

  try {
    // Get all scan paths
    const categorizedPaths = getScanPaths(null);
    results.hfCachePaths = categorizedPaths.hfCachePaths.map(p => ({
      path: path.normalize(p),
      exists: fs.existsSync(p)
    }));
    results.appDataPaths = categorizedPaths.appDataDirs.map(p => ({
      path: path.normalize(p),
      exists: fs.existsSync(p)
    }));

    // Search in HF cache
    for (const hfCachePath of categorizedPaths.hfCachePaths) {
      const normalizedPath = path.normalize(hfCachePath);
      if (!fs.existsSync(normalizedPath)) continue;

      try {
        const entries = fs.readdirSync(normalizedPath, { withFileTypes: true });
        for (const entry of entries) {
          if (!entry.isDirectory() || !entry.name.startsWith('models--')) continue;

          const modelNameFromDir = entry.name.replace('models--', '').replace(/--/g, '/');
          if (modelNameFromDir.toLowerCase().includes(modelName.toLowerCase()) ||
              entry.name.toLowerCase().includes(modelName.toLowerCase().replace('/', '--'))) {
            
            const snapshotsPath = path.join(normalizedPath, entry.name, 'snapshots');
            if (fs.existsSync(snapshotsPath)) {
              const snapshots = fs.readdirSync(snapshotsPath, { withFileTypes: true });
              for (const snapshot of snapshots) {
                if (!snapshot.isDirectory()) continue;
                const snapshotPath = path.join(snapshotsPath, snapshot.name);
                if (isValidModel(snapshotPath)) {
                  const modelEntry = createModelEntry(snapshotPath, modelNameFromDir);
                  results.foundLocations.push({
                    type: 'hf_cache',
                    path: path.normalize(snapshotPath),
                    modelEntry: {
                      modelName: modelEntry.modelName,
                      trainable: modelEntry.trainable,
                      isComplete: modelEntry.isComplete,
                      path: modelEntry.path
                    }
                  });
                }
              }
            }
          }
        }
      } catch (err) {
        results.errors.push(`Error scanning ${normalizedPath}: ${err.message}`);
      }
    }

    // Search in all app data directories
    for (const appDataDir of categorizedPaths.appDataDirs) {
      const normalizedAppData = path.normalize(appDataDir);
      if (!fs.existsSync(normalizedAppData)) continue;
      try {
        const orgDirs = fs.readdirSync(normalizedAppData, { withFileTypes: true });
        for (const orgDir of orgDirs) {
          if (!orgDir.isDirectory()) continue;
          const orgPath = path.join(normalizedAppData, orgDir.name);
          const modelDirs = fs.readdirSync(orgPath, { withFileTypes: true });

          for (const modelDir of modelDirs) {
            if (!modelDir.isDirectory()) continue;
            const modelPath = path.join(orgPath, modelDir.name);

            if (modelDir.name.toLowerCase().includes(modelName.toLowerCase()) ||
                orgDir.name.toLowerCase().includes(modelName.toLowerCase())) {
              if (isValidModel(modelPath)) {
                const modelNameFromDir = `${orgDir.name}/${modelDir.name}`;
                const modelEntry = createModelEntry(modelPath, modelNameFromDir);
                results.foundLocations.push({
                  type: 'app_data',
                  path: path.normalize(modelPath),
                  modelEntry: {
                      modelName: modelEntry.modelName,
                      trainable: modelEntry.trainable,
                      isComplete: modelEntry.isComplete,
                      path: modelEntry.path
                    }
                  });
                }
              }
            }
          }
        } catch (err) {
          results.errors.push(`Error scanning app data: ${err.message}`);
        }
    }
  } catch (err) {
    results.errors.push(`Diagnostic error: ${err.message}`);
  }

  return results;
}

/**
 * Validate a specific path as a Hugging Face model
 */
export async function POST(request) {
  try {
    const { path: modelPath } = await request.json();

    if (!modelPath) {
      return NextResponse.json({ success: false, error: 'Path is required' }, { status: 400 });
    }

    // Resolve path
    let absolutePath = null;
    const homeDir = os.homedir();
    // On Windows, prefer USERPROFILE for better compatibility
    const userProfile = process.platform === 'win32' 
      ? (process.env.USERPROFILE || homeDir)
      : homeDir;

    if (path.isAbsolute(modelPath)) {
      absolutePath = path.normalize(modelPath);
    } else if (modelPath.startsWith('~')) {
      absolutePath = path.normalize(modelPath.replace('~', userProfile));
    } else {
      absolutePath = path.resolve(process.cwd(), modelPath);
      if (!fs.existsSync(absolutePath)) {
        // Try user profile directory first (Windows-friendly)
        const userProfilePath = path.join(userProfile, modelPath);
        if (fs.existsSync(userProfilePath)) {
          absolutePath = path.normalize(userProfilePath);
        } else {
          // Fallback to home directory
          const homePath = path.join(homeDir, modelPath);
          if (fs.existsSync(homePath)) {
            absolutePath = path.normalize(homePath);
          }
        }
      }
    }

    // Validate path exists
    if (!absolutePath || !fs.existsSync(absolutePath)) {
      return NextResponse.json({
        success: false,
        valid: false,
        error: `Path does not exist: ${absolutePath || modelPath}`,
        attemptedPath: absolutePath,
        originalPath: modelPath
      });
    }

    // Validate it's a directory
    if (!fs.statSync(absolutePath).isDirectory()) {
      return NextResponse.json({
        success: false,
        valid: false,
        error: 'Path is not a directory'
      });
    }

    // Validate it's a model using shared function
    if (!isValidModel(absolutePath)) {
      return NextResponse.json({
        success: false,
        valid: false,
        error: 'Not a valid Hugging Face model (missing config.json or model files)'
      });
    }

    // Create model entry using shared function
    const modelEntry = createModelEntry(absolutePath);

    return NextResponse.json({
      success: true,
      valid: true,
      model: {
        ...modelEntry,
        status: 1
      }
    });
  } catch (error) {
    return NextResponse.json(
      {
        success: false,
        error: error.message || 'Failed to validate path'
      },
      { status: 500 }
    );
  }
}

