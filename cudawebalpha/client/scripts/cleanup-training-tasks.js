#!/usr/bin/env node
/**
 * Script to delete all training task records from the database AND model files from disk
 * This removes both database records and associated model files/artifacts
 */

const Database = require('better-sqlite3');
const fs = require('fs');
const path = require('path');
const os = require('os');

// Get database path
function getDatabasePath() {
  let dbPath = process.env.DATABASE_URL;
  
  if (dbPath && dbPath.startsWith('file:')) {
    dbPath = dbPath.substring(5);
  } else {
    // Fallback to common locations
    const possiblePaths = [
      path.join(process.cwd(), 'prisma', 'db.sqlite'),
      path.join(process.cwd(), 'local-db', 'db.sqlite'),
      path.join(os.homedir(), 'Library', 'Application Support', 'cudaweb', 'local-db', 'db.sqlite'),
      path.join(os.homedir(), '.config', 'cudaweb', 'local-db', 'db.sqlite'),
    ];
    
    for (const p of possiblePaths) {
      if (fs.existsSync(p)) {
        dbPath = p;
        break;
      }
    }
  }
  
  return dbPath;
}

// Get models directory path
function getModelsDirectory() {
  const possiblePaths = [
    path.join(os.homedir(), 'Library', 'Application Support', 'cudaweb', 'models', 'trained'),
    path.join(os.homedir(), '.config', 'cudaweb', 'models', 'trained'),
    path.join(os.homedir(), '.cudaweb', 'models', 'trained'),
  ];
  
  for (const p of possiblePaths) {
    if (fs.existsSync(p)) {
      return p;
    }
  }
  
  // Return default path even if it doesn't exist yet
  return path.join(os.homedir(), 'Library', 'Application Support', 'cudaweb', 'models', 'trained');
}

// Calculate directory size recursively
function calculateDirectorySize(dirPath) {
  let totalSize = 0;
  try {
    const files = fs.readdirSync(dirPath, { withFileTypes: true });
    for (const file of files) {
      const filePath = path.join(dirPath, file.name);
      try {
        if (file.isDirectory()) {
          totalSize += calculateDirectorySize(filePath);
        } else {
          const stats = fs.statSync(filePath);
          totalSize += stats.size;
        }
      } catch (e) {
        // Ignore errors for individual files/directories
      }
    }
  } catch (e) {
    // Ignore errors
  }
  return totalSize;
}

// Delete model directory for a task
function deleteModelFiles(taskId, modelsDir) {
  const taskModelDir = path.join(modelsDir, taskId);
  
  if (!fs.existsSync(taskModelDir)) {
    return { deleted: false, size: 0 };
  }
  
  try {
    const size = calculateDirectorySize(taskModelDir);
    fs.rmSync(taskModelDir, { recursive: true, force: true });
    return { deleted: true, size };
  } catch (error) {
    console.warn(`⚠️  Failed to delete model files for task ${taskId}: ${error.message}`);
    return { deleted: false, size: 0, error: error.message };
  }
}

async function cleanupTrainingTasks() {
  const dbPath = getDatabasePath();
  
  if (!dbPath || !fs.existsSync(dbPath)) {
    console.error('❌ Database not found at:', dbPath);
    process.exit(1);
  }
  
  console.log('📂 Database path:', dbPath);
  
  const modelsDir = getModelsDirectory();
  console.log('📂 Models directory:', modelsDir);
  
  const db = new Database(dbPath);
  
  try {
    // Get all training task IDs first
    const selectStmt = db.prepare('SELECT id FROM Task WHERE "taskType" = ?');
    const tasks = selectStmt.all('model-training');
    const taskIds = tasks.map(t => t.id);
    
    console.log(`\n📊 Found ${taskIds.length} training task(s) to delete`);
    
    if (taskIds.length === 0) {
      console.log('✅ No training tasks to delete');
      return;
    }
    
    // Delete model files from disk first
    console.log('\n🗑️  Deleting model files from disk...');
    let totalFreedBytes = 0;
    let deletedCount = 0;
    let failedCount = 0;
    
    for (const taskId of taskIds) {
      const result = deleteModelFiles(taskId, modelsDir);
      if (result.deleted) {
        totalFreedBytes += result.size;
        deletedCount++;
        const sizeGB = (result.size / (1024 ** 3)).toFixed(2);
        console.log(`  ✓ Deleted model files for task ${taskId} (${sizeGB} GB)`);
      } else if (result.error) {
        failedCount++;
        console.log(`  ✗ Failed to delete model files for task ${taskId}: ${result.error}`);
      } else {
        console.log(`  - No model files found for task ${taskId}`);
      }
    }
    
    const totalFreedGB = (totalFreedBytes / (1024 ** 3)).toFixed(2);
    console.log(`\n📊 Disk cleanup summary:`);
    console.log(`   - Deleted: ${deletedCount} task(s)`);
    console.log(`   - Failed: ${failedCount} task(s)`);
    console.log(`   - Total freed: ${totalFreedGB} GB`);
    
    // Delete all training tasks from database
    console.log('\n🗑️  Deleting training tasks from database...');
    const deleteStmt = db.prepare('DELETE FROM Task WHERE "taskType" = ?');
    const result = deleteStmt.run('model-training');
    
    console.log(`\n✅ Deleted ${result.changes} training task(s) from database`);
    console.log('✅ Cleanup complete!');
    console.log(`\n📊 Summary:`);
    console.log(`   - Database records deleted: ${result.changes}`);
    console.log(`   - Model files deleted: ${deletedCount}`);
    console.log(`   - Total disk space freed: ${totalFreedGB} GB`);
    
  } catch (error) {
    console.error('❌ Error cleaning up training tasks:', error);
    process.exit(1);
  } finally {
    db.close();
  }
}

// Run cleanup
cleanupTrainingTasks().catch(error => {
  console.error('❌ Fatal error:', error);
  process.exit(1);
});



