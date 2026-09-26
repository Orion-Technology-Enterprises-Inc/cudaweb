const fs = require('fs');
const path = require('path');

const cachePath = path.join(process.env.USERPROFILE || process.env.HOME, '.cache', 'huggingface', 'hub', 'models--Qwen--Qwen2.5-1.5B-Instruct');
const snapshotsPath = path.join(cachePath, 'snapshots');

console.log('Checking:', cachePath);
console.log('Exists:', fs.existsSync(cachePath));

if (fs.existsSync(snapshotsPath)) {
  const snapshots = fs.readdirSync(snapshotsPath);
  console.log('Snapshots:', snapshots);
  
  snapshots.forEach(s => {
    const sp = path.join(snapshotsPath, s);
    const configPath = path.join(sp, 'config.json');
    console.log(`\nSnapshot: ${s}`);
    console.log(`  Path: ${sp}`);
    console.log(`  config.json exists: ${fs.existsSync(configPath)}`);
    
    if (fs.existsSync(configPath)) {
      try {
        const config = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
        console.log(`  _name_or_path: ${config._name_or_path || 'N/A'}`);
        console.log(`  model_type: ${config.model_type || 'N/A'}`);
        console.log(`  architectures: ${JSON.stringify(config.architectures || [])}`);
        
        // Check for model files
        const files = fs.readdirSync(sp);
        const modelFiles = files.filter(f => 
          f.endsWith('.safetensors') || 
          f.endsWith('.bin') || 
          f.startsWith('model') || 
          f.startsWith('pytorch_model')
        );
        console.log(`  Model files: ${modelFiles.length} (${modelFiles.slice(0, 3).join(', ')}${modelFiles.length > 3 ? '...' : ''})`);
        
        // Check if valid model
        const hasModelFiles = modelFiles.length > 0;
        const hasTokenizer = files.some(f => f.includes('tokenizer'));
        console.log(`  Valid model: ${hasModelFiles || hasTokenizer}`);
      } catch (e) {
        console.log(`  Error reading config: ${e.message}`);
      }
    } else {
      const files = fs.readdirSync(sp);
      console.log(`  Files in snapshot: ${files.slice(0, 10).join(', ')}${files.length > 10 ? '...' : ''}`);
    }
  });
} else {
  console.log('Snapshots directory does not exist');
  if (fs.existsSync(cachePath)) {
    const files = fs.readdirSync(cachePath);
    console.log('Files in cache directory:', files);
  }
}
