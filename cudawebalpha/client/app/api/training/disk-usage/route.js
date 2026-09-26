import { NextResponse } from 'next/server';
import { exec } from 'child_process';
import { findPythonExecutable } from '../../../../lib/utils/python-detection';
import { getPythonServicesPath } from '../../../../lib/utils/platform-paths';
import os from 'os';
import path from 'path';
import { promisify } from 'util';

export const dynamic = 'force-dynamic';

const execAsync = promisify(exec);

/**
 * Get disk usage statistics for training artifacts
 */
export async function GET(request) {
  try {
    // Get database path from environment or use default
    const dbPath = process.env.DATABASE_URL || path.join(os.homedir(), '.cudaweb', 'local-db', 'db.sqlite');
    
    const scriptPath = path.join(getPythonServicesPath(), 'disk_cleanup.py');
    
    // Find Python executable using unified utility
    const pythonInfo = findPythonExecutable();
    if (!pythonInfo.cmd || pythonInfo.error) {
      throw new Error(pythonInfo.error || 'Python not found');
    }
    const pythonCmd = pythonInfo.cmd;
    
    // Run Python script to get disk usage (use proper argument array to avoid shell injection)
    const args = [scriptPath, '--db-path', dbPath, '--action', 'usage'];
    const command = process.platform === 'win32'
      ? `"${pythonCmd}" ${args.map(a => `"${a}"`).join(' ')}`
      : `"${pythonCmd}" ${args.map(a => `"${a.replace(/"/g, '\\"')}"`).join(' ')}`;
    
    const { stdout, stderr } = await execAsync(
      command,
      { cwd: process.cwd(), maxBuffer: 10 * 1024 * 1024 }
    );
    
    if (stderr && !stderr.includes('INFO') && !stderr.includes('WARN')) {
      console.error('Disk usage script error:', stderr);
    }
    
    // Parse JSON output from Python script
    const lines = stdout.trim().split('\n');
    const jsonLine = lines.find(line => line.startsWith('{') || line.startsWith('['));
    
    if (!jsonLine) {
      // If no JSON output, return empty stats instead of throwing
      console.warn('No JSON output from disk usage script, returning empty stats');
      return NextResponse.json({
        success: true,
        totalSizeGB: 0,
        modelsCount: 0,
        checkpointsCount: 0,
        checkpointsSizeGB: 0,
        failedTrainingsSizeGB: 0,
        completedTrainingsSizeGB: 0
      });
    }
    
    let diskUsage;
    try {
      diskUsage = JSON.parse(jsonLine);
    } catch (parseError) {
      // If JSON parsing fails, return empty stats
      console.error('Failed to parse disk usage JSON:', parseError);
      return NextResponse.json({
        success: true,
        totalSizeGB: 0,
        modelsCount: 0,
        checkpointsCount: 0,
        checkpointsSizeGB: 0,
        failedTrainingsSizeGB: 0,
        completedTrainingsSizeGB: 0
      });
    }
    
    return NextResponse.json({
      success: true,
      ...diskUsage
    });
  } catch (error) {
    console.error('Failed to get disk usage:', error);
    return NextResponse.json(
      { 
        success: false, 
        error: error.message,
        // Return empty stats on error
        totalSizeGB: 0,
        modelsCount: 0,
        checkpointsCount: 0,
        checkpointsSizeGB: 0,
        failedTrainingsSizeGB: 0,
        completedTrainingsSizeGB: 0
      },
      { status: 500 }
    );
  }
}




