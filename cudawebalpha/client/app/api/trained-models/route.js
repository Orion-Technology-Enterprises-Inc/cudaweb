import { NextResponse } from 'next/server';
import { exec } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { promisify } from 'util';
import { findPythonExecutable } from '../../../lib/utils/python-detection';
import { OLLAMA_ENDPOINT, checkOllamaAvailable } from '../../../lib/utils/platform-config';
import { getPythonServicesPath } from '../../../lib/utils/platform-paths';

const execAsync = promisify(exec);

// Disable caching for this API route - models can change at any time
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
  
  // Platform-specific fallback
  if (process.platform === 'win32') {
    // Windows: Try 'python' first, then 'py' launcher
    const { execSync } = require('child_process');
    const winCandidates = ['python', 'py'];
    for (const cmd of winCandidates) {
      try {
        execSync(`"${cmd}" --version`, { 
          stdio: 'ignore', 
          timeout: 2000,
          shell: true
        });
        return cmd;
      } catch (e) {
        continue;
      }
    }
    throw new Error('Python not found. Please install Python 3.8+ from python.org');
  } else {
    // Unix-like: Use python3
    return 'python3';
  }
}

/**
 * GET /api/trained-models
 * Scan for all trained GGUF models
 */
export async function GET(request) {
  try {
    const pythonServicesPath = getPythonServicesPath();

    // Verify the path exists (helps debug path issues)
    if (!fs.existsSync(pythonServicesPath)) {
      console.error(`Python services path not found: ${pythonServicesPath}`);
      console.error(`Current working directory: ${process.cwd()}`);
      return NextResponse.json({
        success: false,
        error: `Python services directory not found at ${pythonServicesPath}`,
        models: []
      }, { status: 500 });
    }
    
    // Create a Python script that outputs JSON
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
    from test_trained_models import scan_trained_models
    
    models = scan_trained_models()
    # Convert Path objects to strings and handle None values
    result = []
    for model in models:
        model_dict = {}
        for key, value in model.items():
            if isinstance(value, Path):
                model_dict[key] = str(value)
            elif value is None:
                model_dict[key] = None
            elif hasattr(value, '__dict__'):
                # Handle complex objects
                model_dict[key] = str(value)
            else:
                model_dict[key] = value
        result.append(model_dict)
    print(json.dumps(result))
except Exception as e:
    import traceback
    error_msg = f"{str(e)}\\n{traceback.format_exc()}"
    print(json.dumps({"error": error_msg}), file=sys.stderr)
    sys.exit(1)
`;

    // Write temporary script to OS temp directory (process.cwd() may be read-only in Electron)
    const tempScriptPath = path.join(os.tmpdir(), `tmp_scan_models_${Date.now()}.py`);
    fs.writeFileSync(tempScriptPath, pythonScript);

    // Find Python executable
    const pythonCmd = getPythonExecutable();
    
    // Run Python script
    const { stdout, stderr } = await execAsync(
      `"${pythonCmd}" "${tempScriptPath}"`,
      { cwd: process.cwd(), maxBuffer: 10 * 1024 * 1024 }
    );

    // Clean up temp script
    try {
      fs.unlinkSync(tempScriptPath);
    } catch (e) {
      // Ignore cleanup errors
    }

    // Filter out expected debug/info messages from stderr
    // Only log actual errors
    if (stderr) {
      const isExpectedOutput = ['INFO', 'WARN', 'DEBUG', 'OKCYAN', 'OKGREEN', 'path_utils'].some(
        tag => stderr.includes(tag)
      );
      if (!isExpectedOutput) {
        console.error('Scan models script error:', stderr);
      }
    }

    // Parse JSON output - look for JSON in stdout
    const lines = stdout.trim().split('\n');
    let jsonLine = null;
    
    // Find the JSON line (should be the last valid JSON)
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i].trim();
      if ((line.startsWith('[') || line.startsWith('{')) && (line.endsWith(']') || line.endsWith('}'))) {
        jsonLine = line;
        break;
      }
    }
    
    if (!jsonLine) {
      // Check if there's an error in stderr
      if (stderr) {
        try {
          const errorMatch = stderr.match(/\{"error":\s*"([^"]+)"\}/);
          if (errorMatch) {
            throw new Error(errorMatch[1]);
          }
        } catch (e) {
          // Ignore parse errors
        }
      }
      throw new Error('No JSON output from scan models script');
    }

    const models = JSON.parse(jsonLine);
    
    // Check if it's an error response
    if (models.error) {
      throw new Error(models.error);
    }

    // Fetch Ollama models to add sync status
    let ollamaModels = [];
    try {
      // Check if Ollama is available before fetching
      const ollamaAvailable = await checkOllamaAvailable();
      if (!ollamaAvailable) {
        console.warn('Ollama not available, skipping Ollama model sync');
      } else {
        const ollamaResponse = await fetch(`${OLLAMA_ENDPOINT}/api/tags`, {
        signal: AbortSignal.timeout(5000) // 5 second timeout
      });
      if (ollamaResponse.ok) {
        const ollamaData = await ollamaResponse.json();
        ollamaModels = (ollamaData.models || []).map(m => m.name.toLowerCase().replace(/:latest$/, ''));
      }
      }
    } catch (ollamaError) {
      console.warn('Failed to fetch Ollama models for sync status:', ollamaError.message);
    }

    // Add sync status to each model
    const modelsWithStatus = (Array.isArray(models) ? models : []).map(model => {
      const modelId = (model.model_id || '').toLowerCase().replace(/:latest$/, '');
      const taskId = (model.task_id || '').toLowerCase();
      
      // Check if loaded in Ollama (by model_id or task_id pattern)
      const inOllama = ollamaModels.some(ollamaName => {
        if (ollamaName === modelId) return true;
        if (ollamaName.includes(taskId)) return true;
        if (modelId && ollamaName.includes(modelId.substring(0, 20))) return true;
        return false;
      });
      
      // Check if GGUF file exists on disk
      const onDisk = model.gguf_path && fs.existsSync(model.gguf_path);
      
      return {
        ...model,
        syncStatus: {
          onDisk,
          inOllama
        }
      };
    });

    return NextResponse.json({
      success: true,
      models: modelsWithStatus
    });
  } catch (error) {
    console.error('Failed to scan trained models:', error);
    return NextResponse.json(
      { 
        success: false, 
        error: error.message,
        models: []
      },
      { status: 500 }
    );
  }
}

