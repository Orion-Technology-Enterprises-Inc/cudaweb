const fs = require('fs');
const path = require('path');

const cachePath = path.join(process.env.USERPROFILE || process.env.HOME, '.cache', 'huggingface', 'hub', 'models--Qwen--Qwen2.5-1.5B-Instruct');

console.log('Checking refs directory...');
const refsPath = path.join(cachePath, 'refs');
if (fs.existsSync(refsPath)) {
  const refs = fs.readdirSync(refsPath);
  console.log('Refs:', refs);
  
  refs.forEach(ref => {
    const refPath = path.join(refsPath, ref);
    if (fs.statSync(refPath).isFile()) {
      const content = fs.readFileSync(refPath, 'utf-8').trim();
      console.log(`  ${ref}: ${content}`);
      
      // Check if this points to a snapshot
      const snapshotPath = path.join(cachePath, 'snapshots', content);
      if (fs.existsSync(snapshotPath)) {
        console.log(`    -> Snapshot exists: ${snapshotPath}`);
        const configPath = path.join(snapshotPath, 'config.json');
        console.log(`    -> config.json exists: ${fs.existsSync(configPath)}`);
      } else {
        console.log(`    -> Snapshot does not exist: ${snapshotPath}`);
      }
    }
  });
} else {
  console.log('Refs directory does not exist');
}

// Also check if there are any other subdirectories
console.log('\nAll subdirectories in cache:');
if (fs.existsSync(cachePath)) {
  const entries = fs.readdirSync(cachePath, { withFileTypes: true });
  entries.forEach(entry => {
    if (entry.isDirectory()) {
      console.log(`  ${entry.name}/`);
    } else {
      console.log(`  ${entry.name}`);
    }
  });
}
