import { NextResponse } from 'next/server';
import { exec } from 'child_process';
import { promisify } from 'util';
import os from 'os';
import path from 'path';
import fs from 'fs';
import { findPythonExecutable } from '../../../../lib/utils/python-detection';
import { getPythonServicesPath } from '../../../../lib/utils/platform-paths';
import { OLLAMA_ENDPOINT, checkOllamaAvailable } from '../../../../lib/utils/platform-config';
import pair from '@/lib/pair/pair';

const { localOllamaEngineUrl } = pair.default || pair;

const execAsync = promisify(exec);

// Disable caching for this API route
export const dynamic = 'force-dynamic';
export const revalidate = 0;

// Find Python executable using unified utility
function getPythonExecutable() {
  const backendPath = path.join(process.cwd(), '..', 'backend');
  const clientPythonPath = path.join(process.cwd(), 'python');
  
  // Check backend venv first
  const backendVenvPython = path.join(backendPath, 'venv', 'bin', 'python3');
  const backendVenvPythonWin = path.join(backendPath, 'venv', 'Scripts', 'python.exe');
  
  // Check client python venv
  const clientVenvPython = path.join(clientPythonPath, 'venv', 'bin', 'python3');
  const clientVenvPythonWin = path.join(clientPythonPath, 'venv', 'Scripts', 'python.exe');
  
  // Use unified Python detection
  const pythonInfo = findPythonExecutable(
    clientVenvPython || backendVenvPython,
    clientVenvPythonWin || backendVenvPythonWin
  );
  
  if (pythonInfo.cmd && !pythonInfo.error) {
    return pythonInfo.cmd;
  }
  
  // Fallback to system python3 (will be validated by execAsync)
  return 'python3';
}

/**
 * Is this directory a Hugging Face model the Local HF worker can actually load?
 *
 * Checked rather than assumed: an interrupted merge can leave a config.json
 * with no weights beside it, and offering that as a loadable model turns an
 * obvious failure here into an obscure one inside the worker minutes later.
 */
function isLoadableHfDir(dirPath) {
  try {
    if (!dirPath || !fs.existsSync(dirPath) || !fs.statSync(dirPath).isDirectory()) {
      return false;
    }
    if (!fs.existsSync(path.join(dirPath, 'config.json'))) return false;

    const entries = fs.readdirSync(dirPath);
    const hasWeights = entries.some(f => f.endsWith('.safetensors') || f.endsWith('.bin'));
    if (!hasWeights) return false;

    return entries.some(f =>
      ['tokenizer.json', 'tokenizer_config.json', 'tokenizer.model', 'vocab.json'].includes(f)
    );
  } catch {
    return false;
  }
}

/**
 * Pull the reason out of a failed `exec`.
 *
 * error.message for a non-zero exit begins "Command failed: <python> <a temp
 * file the user has never heard of>" and then dumps every log line the script
 * printed. Shown verbatim in a toast, the one sentence that matters ends up
 * below the fold. The child marks its real failures with [ERROR], so prefer
 * those; fall back to the last non-empty line, and only then to exit codes.
 */
function reasonFromExecError(error) {
  const stderr = (error && error.stderr) || '';
  const errorLines = stderr
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(l => l.startsWith('[ERROR]'))
    .map(l => l.replace(/^\[ERROR\]\s*/, ''));
  if (errorLines.length) return errorLines.join(' ');

  const lastLine = stderr
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(Boolean)
    .pop();
  if (lastLine && !lastLine.startsWith('{')) return lastLine;

  return (error && error.message) || 'Unknown error';
}

/**
 * A name a person can read.
 *
 * base_model is often an absolute path to a downloaded checkpoint, so the
 * scanner's model_name comes out as
 * "C:\Users\...\models\downloaded\HuggingFaceTB\SmolLM2-135M-Instruct (Trained)".
 * In a model picker that is unreadable, and every trained model looks alike
 * until the last few characters.
 */
function displayNameFor({ model_id, base_model, model_name }) {
  const shorten = (value) => {
    if (!value) return null;
    const trimmed = String(value).trim();
    if (!/[\\/]/.test(trimmed)) return trimmed;
    const segments = trimmed.replace(/\\/g, '/').split('/').filter(Boolean);
    return segments[segments.length - 1] || trimmed;
  };

  if (model_name && !/[\\/]/.test(model_name)) return model_name;
  const base = shorten(base_model);
  if (base) return `${base} (Trained)`;
  return shorten(model_name) || model_id;
}

/** The model entry the app uses to talk to a merged HF model through the Local HF worker. */
function localHfModelEntry({ model_id, merged_path, base_model, model_name, task_id }) {
  return {
    id: model_id,
    modelId: merged_path,
    modelName: displayNameFor({ model_id, base_model, model_name }),
    providerId: 'localhf',
    providerName: 'Local HF',
    type: 'text',
    endpoint: '',
    apiKey: '',
    status: 1,
    isTrained: true,
    taskId: task_id || null,
    baseModel: base_model || null,
    modelPath: merged_path
  };
}

/**
 * POST /api/trained-models/load
 *
 * Makes a trained model usable in the playground. Two backends, in order:
 *
 *   ollama  - import the GGUF, when Ollama is running. What this route always did.
 *   localhf - point the app's own Local HF worker at the merged Hugging Face
 *             model the GGUF export leaves behind.
 *
 * The fallback exists because Ollama is a separate product cudaweb does not
 * install. Without it, finishing a training run produced a model the app could
 * see, describe, and refuse to load - and said so as
 * `Command failed: "python" "C:\...\tmp_load_model_1787882285262.py"`.
 */
export async function POST(request) {
  // Parse in its own block: the main catch below blames Ollama, and a malformed
  // request body is not Ollama's fault. `fallbackBody` lives outside the try so
  // that catch can still reach the merged-model fallback.
  let fallbackBody = null;
  try {
    fallbackBody = await request.json();
  } catch (parseError) {
    return NextResponse.json(
      { success: false, error: 'Malformed request body', detail: parseError.message },
      { status: 400 }
    );
  }

  try {
    const body = fallbackBody;
    const { model_id, gguf_path, task_id, base_model, model_name, merged_path } = body;

    if (!model_id) {
      return NextResponse.json(
        { success: false, error: 'model_id is required' },
        { status: 400 }
      );
    }

    const ollamaReady = await checkOllamaAvailable();
    const mergedUsable = isLoadableHfDir(merged_path);

    // No Ollama: serve the merged Hugging Face model through the Local HF
    // worker instead. No subprocess, no Modelfile - the worker loads it on the
    // first message, so "loaded" here means "registered and ready to select".
    if (!ollamaReady && mergedUsable) {
      console.log(`[Load Model API] Ollama unavailable; using Local HF for ${model_id}: ${merged_path}`);
      return NextResponse.json({
        success: true,
        backend: 'localhf',
        model_id,
        model: localHfModelEntry({ model_id, merged_path, base_model, model_name, task_id })
      });
    }

    // Neither backend can serve this model. Say which one is missing and why,
    // because "failed to load" sends people to re-run a training job that was
    // never the problem.
    if (!ollamaReady && !mergedUsable) {
      const detail = merged_path
        ? `Ollama is not running, and the merged model at ${merged_path} is missing or incomplete.`
        : 'Ollama is not running, and this model has no merged Hugging Face copy to fall back on.';
      return NextResponse.json(
        {
          success: false,
          error: 'No way to run this model on this machine',
          detail:
            `${detail}\n\n` +
            'Either start Ollama (https://ollama.com/download), or re-run the GGUF ' +
            'export for this model - it writes the merged copy that cudaweb can ' +
            'serve on its own.',
          backend: null,
          ollamaEndpoint: OLLAMA_ENDPOINT
        },
        { status: 503 }
      );
    }

    // Ollama is up: the original path, which needs the GGUF.
    if (!gguf_path) {
      console.error('[Load Model API] Missing gguf_path:', { model_id, task_id, base_model });
      return NextResponse.json(
        {
          success: false,
          error: 'This model has no GGUF file yet',
          detail: task_id
            ? `Ollama loads models from a .gguf file, and none was found for task ${task_id}. Convert the model to GGUF first.`
            : 'Ollama loads models from a .gguf file. Convert the model to GGUF first.'
        },
        { status: 400 }
      );
    }

    const pythonServicesPath = getPythonServicesPath();
    
    // Create a Python script that loads the model
    const pythonScript = `
import sys
import json
import os
from pathlib import Path

# Add Python services directory to path - use absolute path
services_path = Path(${JSON.stringify(pythonServicesPath)}).resolve()
if str(services_path) not in sys.path:
    sys.path.insert(0, str(services_path))

# Also add parent directory (python) in case needed for other imports
python_path = services_path.parent
if str(python_path) not in sys.path:
    sys.path.insert(0, str(python_path))

try:
    from test_trained_models import load_model_into_ollama
    
    model_dict = {
        'model_id': ${JSON.stringify(model_id)},
        'gguf_path': ${JSON.stringify(gguf_path)},
        'task_id': ${JSON.stringify(task_id || '')},
        'base_model': ${JSON.stringify(base_model || 'model')}
    }
    
    result = load_model_into_ollama(model_dict)
    
    if result:
        print(json.dumps({"success": True, "model_id": ${JSON.stringify(model_id)}}))
    else:
        print(json.dumps({"success": False, "error": "Failed to load model into Ollama"}), file=sys.stderr)
        sys.exit(1)
except Exception as e:
    import traceback
    error_msg = f"{str(e)}\\n{traceback.format_exc()}"
    print(json.dumps({"error": error_msg}), file=sys.stderr)
    sys.exit(1)
`;

    // Write temporary script to OS temp directory (process.cwd() may be read-only in Electron)
    const tempScriptPath = path.join(os.tmpdir(), `tmp_load_model_${Date.now()}.py`);
    fs.writeFileSync(tempScriptPath, pythonScript);

    // Find Python executable
    const pythonCmd = getPythonExecutable();
    
    // Run Python script with timeout
    const timeout = 300000; // 5 minutes
    let timeoutId;
    // Publishing (/api/create) goes to THIS machine's Ollama engine. With
    // NVIDIA PAIR installed, 11434 is PAIR's router, and with more than one
    // paired machine it may send the create to a different computer.
    const ollamaEngine = await localOllamaEngineUrl();
    const execPromise = execAsync(
      `"${pythonCmd}" "${tempScriptPath}"`,
      {
        cwd: process.cwd(),
        maxBuffer: 10 * 1024 * 1024, // 10MB buffer
        env: { ...process.env, OLLAMA_ENGINE_ENDPOINT: ollamaEngine }
      }
    );

    const timeoutPromise = new Promise((_, reject) => {
      timeoutId = setTimeout(() => {
        reject(new Error('Loading model timed out after 5 minutes'));
      }, timeout);
    });

    let result;
    try {
      result = await Promise.race([execPromise, timeoutPromise]);
      clearTimeout(timeoutId);
    } catch (error) {
      clearTimeout(timeoutId);
      throw error;
    }

    // Clean up temp script
    try {
      fs.unlinkSync(tempScriptPath);
    } catch (e) {
      // Ignore cleanup errors
    }

    const { stdout, stderr } = result;

    if (stderr && !stderr.includes('INFO') && !stderr.includes('WARN') && !stderr.includes('OKCYAN') && !stderr.includes('OKGREEN')) {
      console.error('Load model script error:', stderr);
    }

    // Parse JSON output
    const lines = stdout.trim().split('\n');
    const jsonLine = lines.find(line => line.startsWith('{'));
    
    if (!jsonLine) {
      // Check if there's an error in stderr
      if (stderr) {
        const errorMatch = stderr.match(/\{"error":\s*"([^"]+)"\}/);
        if (errorMatch) {
          throw new Error(errorMatch[1]);
        }
        const errorMatch2 = stderr.match(/\{"success":\s*false,\s*"error":\s*"([^"]+)"\}/);
        if (errorMatch2) {
          throw new Error(errorMatch2[1]);
        }
      }
      throw new Error('No JSON output from load model script');
    }

    const response = JSON.parse(jsonLine);
    
    // Check if it's an error response
    if (response.error) {
      throw new Error(response.error);
    }

    if (!response.success) {
      throw new Error(response.error || 'Failed to load model into Ollama');
    }

    return NextResponse.json({
      success: true,
      backend: 'ollama',
      model_id: response.model_id || model_id
    });
  } catch (error) {
    console.error('Failed to load model into Ollama:', error);

    // The Ollama import failed, but a merged HF copy may still be sitting there.
    // Falling back is better than telling somebody their model is unusable
    // because a second program they did not install misbehaved.
    let merged;
    try {
      merged = fallbackBody && fallbackBody.merged_path;
    } catch {
      merged = null;
    }
    if (isLoadableHfDir(merged)) {
      console.log('[Load Model API] Ollama load failed; falling back to Local HF');
      return NextResponse.json({
        success: true,
        backend: 'localhf',
        model_id: fallbackBody.model_id,
        model: localHfModelEntry(fallbackBody),
        warning: `Ollama could not load this model (${reasonFromExecError(error)}). Using the Local HF runtime instead.`
      });
    }

    return NextResponse.json(
      {
        success: false,
        error: 'Ollama could not load this model',
        detail: reasonFromExecError(error)
      },
      { status: 500 }
    );
  }
}

