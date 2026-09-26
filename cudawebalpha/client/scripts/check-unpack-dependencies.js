#!/usr/bin/env node

/**
 * Script to check all dependencies of unpacked modules
 * This helps identify which modules need to be in asarUnpack
 */

const fs = require('fs');
const path = require('path');

const UNPACKED_MODULES = [
  'fs-extra',
  'electron-updater',
  'builder-util-runtime',
  'sharp',
  '@img'
];

const nodeModulesPath = path.join(__dirname, '../node_modules');
const dependencies = new Set();
const checked = new Set();

function getPackageJson(moduleName) {
  // Handle scoped packages
  let modulePath;
  if (moduleName.startsWith('@')) {
    const [scope, name] = moduleName.split('/');
    modulePath = path.join(nodeModulesPath, scope, name);
  } else {
    modulePath = path.join(nodeModulesPath, moduleName);
  }
  
  const packageJsonPath = path.join(modulePath, 'package.json');
  
  if (!fs.existsSync(packageJsonPath)) {
    return null;
  }
  
  try {
    return JSON.parse(fs.readFileSync(packageJsonPath, 'utf8'));
  } catch (e) {
    return null;
  }
}

function collectDependencies(moduleName, depth = 0, maxDepth = 2) {
  if (checked.has(moduleName) || depth > maxDepth) {
    return;
  }
  
  checked.add(moduleName);
  
  const pkg = getPackageJson(moduleName);
  if (!pkg) {
    return;
  }
  
  if (pkg.dependencies) {
    for (const [depName, depVersion] of Object.entries(pkg.dependencies)) {
      dependencies.add(depName);
      if (depth < maxDepth) {
        collectDependencies(depName, depth + 1, maxDepth);
      }
    }
  }
}

console.log('🔍 Analyzing dependencies of unpacked modules...\n');

// Collect all dependencies
for (const module of UNPACKED_MODULES) {
  console.log(`📦 Checking: ${module}`);
  collectDependencies(module);
}

console.log(`\n✅ Found ${dependencies.size} unique dependencies\n`);

// Get current asarUnpack from package.json
const packageJsonPath = path.join(__dirname, '../package.json');
const packageJson = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8'));
const currentUnpack = packageJson.build?.asarUnpack || [];

// Extract module names from current unpack patterns
const currentModules = currentUnpack
  .map(pattern => {
    const match = pattern.match(/\*\*\/node_modules\/([^/]+(?:\/[^/]+)?)\/\*\*/);
    return match ? match[1] : null;
  })
  .filter(Boolean);

console.log('📋 Current asarUnpack modules:');
currentModules.forEach(m => console.log(`   ✓ ${m}`));

console.log('\n📋 All dependencies that should be unpacked:');
const sortedDeps = Array.from(dependencies).sort();
const missing = [];

sortedDeps.forEach(dep => {
  const isIncluded = currentModules.includes(dep);
  const status = isIncluded ? '✓' : '✗';
  const color = isIncluded ? '\x1b[32m' : '\x1b[31m';
  console.log(`   ${color}${status}\x1b[0m ${dep}`);
  if (!isIncluded) {
    missing.push(dep);
  }
});

if (missing.length > 0) {
  console.log(`\n⚠️  Missing ${missing.length} dependencies in asarUnpack:\n`);
  console.log('Add these to package.json asarUnpack:');
  missing.forEach(dep => {
    console.log(`   "**/node_modules/${dep}/**/*",`);
  });
  
  console.log('\n💡 Quick fix - add to dependencies:');
  console.log(`   pnpm add ${missing.join(' ')}`);
} else {
  console.log('\n✅ All dependencies are already in asarUnpack!');
}
