import { NextResponse } from 'next/server';
import path from 'path';
import os from 'os';
import { findPythonExecutable } from '../../../../lib/utils/python-detection';
import { execPlatform } from '../../../../lib/utils/platform-exec';
import { getDatabasePaths, getPythonServicesPath } from '../../../../lib/utils/platform-paths';

/**
 * Run disk cleanup operations
 */
export async function POST(request) {
  try {
    const { type } = await request.json();
    
    if (!type || !['failed', 'old', 'all'].includes(type)) {
      return NextResponse.json(
        { success: false, error: 'Invalid cleanup type. Must be: failed, old, or all' },
        { status: 400 }
      );
    }
    
    // Get database path using platform-aware utility
    const dbPaths = getDatabasePaths();
    let dbPath = dbPaths.find(p => require('fs').existsSync(p)) || dbPaths[0];
    
    // Fallback to environment variable if no path found
    if (!dbPath && process.env.DATABASE_URL?.startsWith('file:')) {
      dbPath = process.env.DATABASE_URL.substring(5);
    }
    
    if (!dbPath) {
      throw new Error('Database path not found. Please set DATABASE_URL environment variable.');
    }
    
    const scriptPath = path.join(getPythonServicesPath(), 'disk_cleanup.py');
    
    // Find Python executable using unified utility
    const pythonInfo = findPythonExecutable();
    if (!pythonInfo.cmd || pythonInfo.error) {
      throw new Error(pythonInfo.error || 'Python not found');
    }
    const pythonCmd = pythonInfo.cmd;
    
    // Run Python script for cleanup using spawn (cross-platform safe)
    const action = type === 'all' ? 'cleanup-all' : `cleanup-${type}`;
    const args = [scriptPath, '--db-path', dbPath, '--action', action];
    
    const { stdout, stderr, code } = await execPlatform(
      pythonCmd,
      args,
      { cwd: process.cwd() }
    );
    
    if (code !== 0) {
      throw new Error(`Python script failed with code ${code}: ${stderr}`);
    }
    
    if (stderr && !stderr.includes('INFO') && !stderr.includes('WARN')) {
      console.error('Disk cleanup script error:', stderr);
    }
    
    // Parse JSON output from Python script
    const lines = stdout.trim().split('\n');
    const jsonLine = lines.find(line => line.startsWith('{') || line.startsWith('['));
    
    if (!jsonLine) {
      throw new Error('No JSON output from disk cleanup script');
    }
    
    const result = JSON.parse(jsonLine);
    
    return NextResponse.json({
      success: true,
      freedSpaceGB: result.total_freed_gb || 0,
      deletedCount: result.total_deleted || 0,
      ...result
    });
  } catch (error) {
    console.error('Failed to run disk cleanup:', error);
    return NextResponse.json(
      { 
        success: false, 
        error: error.message 
      },
      { status: 500 }
    );
  }
}




