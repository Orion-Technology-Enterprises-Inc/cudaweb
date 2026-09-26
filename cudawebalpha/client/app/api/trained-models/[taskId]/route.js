import { NextResponse } from 'next/server';
import { exec } from 'child_process';
import { promisify } from 'util';
import path from 'path';
import fs from 'fs';
import { findTaskModelsDir, getCandidateTrainedModelsDirs } from '@/lib/utils/user-data-path';

const execAsync = promisify(exec);

/**
 * Recursively delete a directory
 */
async function deleteDirectory(dirPath) {
  if (fs.existsSync(dirPath)) {
    const entries = fs.readdirSync(dirPath, { withFileTypes: true });
    
    for (const entry of entries) {
      const fullPath = path.join(dirPath, entry.name);
      if (entry.isDirectory()) {
        await deleteDirectory(fullPath);
      } else {
        fs.unlinkSync(fullPath);
      }
    }
    
    fs.rmdirSync(dirPath);
  }
}

/**
 * Get all possible Ollama model names for a task
 */
function getPossibleOllamaNames(taskId, baseModel) {
  const names = [];
  const taskIdLower = taskId.toLowerCase();
  
  // Common patterns for model names
  names.push(`trained-${taskIdLower}`);
  names.push(`trained-${taskIdLower}:latest`);
  
  // With base model info
  if (baseModel) {
    const baseModelClean = baseModel
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '-')
      .replace(/--+/g, '-')
      .replace(/^-|-$/g, '');
    
    names.push(`trained-${taskIdLower}-${baseModelClean}`);
    names.push(`trained-${taskIdLower}-${baseModelClean}:latest`);
  }
  
  // Short hash version (first 8 chars)
  if (taskIdLower.length > 8) {
    const shortId = taskIdLower.substring(0, 8);
    names.push(`trained-${shortId}`);
    names.push(`trained-${shortId}:latest`);
  }
  
  return names;
}

/**
 * DELETE /api/trained-models/[taskId]
 * Delete a trained model from Ollama, file system, and optionally update DB
 */
export async function DELETE(request, { params }) {
  const { taskId } = await params;
  
  if (!taskId) {
    return NextResponse.json(
      { success: false, error: 'taskId is required' },
      { status: 400 }
    );
  }
  
  const results = {
    ollama: { success: false, message: '' },
    files: { success: false, message: '' },
    modelNames: []
  };
  
  try {
    // Get request body for additional info (model_id, base_model, model_path)
    let modelId = null;
    let baseModel = null;
    /** @type {string|null} path to task directory (parent of GGUF) - use this when set to avoid path resolution mismatch with scanner */
    let modelPath = null;
    
    try {
      const body = await request.json();
      modelId = body.model_id;
      baseModel = body.base_model;
      modelPath = body.model_path ?? null;
    } catch (e) {
      // Body is optional
    }
    
    // Step 1: Remove from Ollama
    // First, get list of all Ollama models to find matches
    try {
      const { stdout: ollamaListOutput } = await execAsync('ollama list', { timeout: 30000 });
      const ollamaModels = ollamaListOutput
        .split('\n')
        .slice(1) // Skip header
        .map(line => line.split(/\s+/)[0])
        .filter(name => name && name.length > 0);
      
      // Find models that match this task
      const possibleNames = getPossibleOllamaNames(taskId, baseModel);
      
      // Also add the exact model_id if provided
      if (modelId) {
        possibleNames.push(modelId);
        possibleNames.push(`${modelId}:latest`);
      }
      
      // Find matching models in Ollama
      const modelsToDelete = ollamaModels.filter(ollamaModel => {
        const ollamaLower = ollamaModel.toLowerCase().replace(/:latest$/, '');
        return possibleNames.some(name => {
          const nameLower = name.toLowerCase().replace(/:latest$/, '');
          return ollamaLower === nameLower || 
                 ollamaLower.includes(taskId.toLowerCase()) ||
                 (modelId && ollamaLower === modelId.toLowerCase().replace(/:latest$/, ''));
        });
      });
      
      results.modelNames = modelsToDelete;
      
      if (modelsToDelete.length > 0) {
        // Delete each matching model
        for (const modelName of modelsToDelete) {
          try {
            await execAsync(`ollama rm "${modelName}"`, { timeout: 60000 });
            console.log(`Deleted Ollama model: ${modelName}`);
          } catch (rmError) {
            console.warn(`Failed to delete Ollama model ${modelName}:`, rmError.message);
          }
        }
        results.ollama = { 
          success: true, 
          message: `Removed ${modelsToDelete.length} model(s) from Ollama: ${modelsToDelete.join(', ')}` 
        };
      } else {
        results.ollama = { 
          success: true, 
          message: 'No matching models found in Ollama' 
        };
      }
    } catch (ollamaError) {
      console.error('Error removing from Ollama:', ollamaError);
      results.ollama = { 
        success: false, 
        message: `Failed to remove from Ollama: ${ollamaError.message}` 
      };
    }
    
    // Step 2: Delete files from disk
    // Prefer model_path from client (same path the scanner returned) to avoid path resolution mismatch
    let taskDirToDelete = null;
    if (modelPath && typeof modelPath === 'string') {
      const dir = path.isAbsolute(modelPath) ? modelPath : path.join(process.cwd(), modelPath);
      if (fs.existsSync(dir) && fs.statSync(dir).isDirectory()) {
        taskDirToDelete = dir;
      }
    }
    if (!taskDirToDelete) {
      taskDirToDelete = findTaskModelsDir(taskId);
    }
    if (!taskDirToDelete) {
      for (const trainedModelsDir of getCandidateTrainedModelsDirs()) {
        try {
          const dirs = fs.readdirSync(trainedModelsDir);
          const matchingDir = dirs.find(d => d.toLowerCase() === taskId.toLowerCase());
          if (matchingDir) {
            taskDirToDelete = path.join(trainedModelsDir, matchingDir);
            break;
          }
        } catch (_) { /* skip unreadable candidate */ }
      }
    }
    try {
      if (taskDirToDelete && fs.existsSync(taskDirToDelete)) {
        await deleteDirectory(taskDirToDelete);
        results.files = {
          success: true,
          message: `Deleted directory: ${taskDirToDelete}`,
        };
        console.log(`Deleted task directory: ${taskDirToDelete}`);
      } else {
        // Do NOT return success when we didn't find/delete anything - otherwise UI gets 200
        // and refetches but the model still appears in the list
        results.files = {
          success: false,
          message: taskDirToDelete
            ? 'Directory not found (may have been deleted already)'
            : `No trained model directory found for task "${taskId}". Check CUDAWEB_USER_DATA and app user-data paths.`,
        };
      }
    } catch (fileError) {
      console.error('Error deleting files:', fileError);
      results.files = {
        success: false,
        message: `Failed to delete files: ${fileError.message}`,
      };
    }
    
    // Determine overall success
    // CRITICAL: File deletion is required for the model to disappear from the list
    // The list endpoint scans the file system, so if files aren't deleted, the model will still appear
    // Ollama deletion is optional (model might not be in Ollama), but file deletion is mandatory
    const overallSuccess = results.files.success;
    const hasWarnings = !results.ollama.success && results.files.success;
    
    return NextResponse.json({
      success: overallSuccess,
      taskId,
      results,
      message: overallSuccess 
        ? (hasWarnings 
          ? 'Model files deleted successfully (Ollama deletion had issues, but model will no longer appear in list)' 
          : 'Model deleted successfully')
        : 'Failed to delete model files - model may still appear in list'
    });
    
  } catch (error) {
    console.error('Failed to delete trained model:', error);
    return NextResponse.json(
      { 
        success: false, 
        error: error.message,
        taskId,
        results
      },
      { status: 500 }
    );
  }
}






