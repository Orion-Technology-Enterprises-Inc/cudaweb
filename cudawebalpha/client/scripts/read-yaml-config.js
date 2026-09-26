#!/usr/bin/env node
/**
 * YAML Config Reader - Helper script for shell scripts
 * Reads build-config.yaml and outputs values as shell-compatible format
 * 
 * Usage:
 *   node scripts/read-yaml-config.js <key_path> [format]
 * 
 * Examples:
 *   node scripts/read-yaml-config.js python.min_version
 *   node scripts/read-yaml-config.js platforms.darwin.runtime_venv_path
 *   node scripts/read-yaml-config.js packages.cpu.critical_packages json
 */

const fs = require('fs');
const path = require('path');
const Module = require('module');

/**
 * Locate every node_modules root this script can legitimately load from.
 *
 * The bug this replaced: the search stopped at the FIRST existing directory,
 * and in a packaged Windows build "resources/app/node_modules" exists but
 * holds only a Prisma stub - no js-yaml. Having found it, the resolver
 * anchored there and never looked inside app.asar, where js-yaml actually
 * lives. require("js-yaml") then threw MODULE_NOT_FOUND on every clean
 * install.
 *
 * So: collect ALL roots, ordered most-specific first, and let the resolver
 * fall through them.
 *
 * Paths inside app.asar resolve only when this runs under Electron with
 * ELECTRON_RUN_AS_NODE=1 (Electron's fs is asar-aware). Under plain node they
 * simply do not exist and are skipped.
 */
function findModuleRoots() {
  const candidates = [];

  if (process.env.RESOURCES_PATH) {
    const res = process.env.RESOURCES_PATH;
    candidates.push(
      path.join(res, "app.asar", "node_modules"),
      path.join(res, "app.asar.unpacked", "node_modules"),
      path.join(res, "app", "node_modules"),
      path.join(res, "node_modules"),
    );
  }

  const scriptDir = __dirname;
  candidates.push(
    path.join(scriptDir, "..", "node_modules"),
    path.join(scriptDir, "..", "..", "node_modules"),
    path.join(process.cwd(), "node_modules"),
  );

  const roots = [];
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate) && !roots.includes(candidate)) {
        roots.push(candidate);
      }
    } catch {
      // Unreadable candidate - skip it.
    }
  }

  return roots;
}

// Resolve a bare module request against one node_modules root.
function resolveFromRoot(root, request) {
  const modulePath = path.join(root, request);

  try {
    const packageJsonPath = path.join(modulePath, "package.json");
    if (fs.existsSync(packageJsonPath)) {
      const pkg = JSON.parse(fs.readFileSync(packageJsonPath, "utf8"));
      const mainCandidates = [];
      if (pkg.main) {
        mainCandidates.push(
          path.resolve(modulePath, pkg.main),
          path.resolve(modulePath, pkg.main) + ".js",
          path.resolve(modulePath, pkg.main, "index.js"),
        );
      }
      mainCandidates.push(path.join(modulePath, "index.js"));
      for (const mainPath of mainCandidates) {
        if (fs.existsSync(mainPath) && fs.statSync(mainPath).isFile()) {
          return mainPath;
        }
      }
    }

    const indexPath = path.join(modulePath, "index.js");
    if (fs.existsSync(indexPath)) {
      return indexPath;
    }

    const filePath = modulePath + ".js";
    if (fs.existsSync(filePath)) {
      return filePath;
    }
  } catch {
    // Fall through to the next root.
  }

  return null;
}

// Setup module resolution for packaged apps
function setupModuleResolution() {
  const roots = findModuleRoots();
  if (roots.length === 0) {
    return;
  }

  const originalResolve = Module._resolveFilename;
  Module._resolveFilename = function (request, parent) {
    try {
      return originalResolve.apply(this, arguments);
    } catch (err) {
      if (err.code !== "MODULE_NOT_FOUND" || request.startsWith(".") || path.isAbsolute(request)) {
        throw err;
      }
      for (const root of roots) {
        const resolved = resolveFromRoot(root, request);
        if (resolved) {
          return resolved;
        }
      }
      throw err;
    }
  };

  // path.delimiter, not ":" - on Windows the separator is ";" and joining
  // with ":" produced a NODE_PATH that node silently ignored.
  const existing = process.env.NODE_PATH
    ? process.env.NODE_PATH.split(path.delimiter).filter(Boolean)
    : [];
  for (const root of roots) {
    if (!existing.includes(root)) {
      existing.unshift(root);
    }
  }
  process.env.NODE_PATH = existing.join(path.delimiter);
  Module._initPaths();
}

// Setup module resolution before requiring js-yaml
setupModuleResolution();

const yaml = require('js-yaml');

function findConfigFile() {
  // Try resources path (packaged app)
  if (process.env.RESOURCES_PATH) {
    const resourcesPath = path.join(process.env.RESOURCES_PATH, 'build-config.yaml');
    if (fs.existsSync(resourcesPath)) {
      return resourcesPath;
    }
  }
  
  // Try script directory and parent directories
  const scriptDir = __dirname;
  const searchPaths = [
    path.join(scriptDir, '..', 'build-config.yaml'),
    path.join(scriptDir, '..', '..', 'build-config.yaml'),
    path.join(process.cwd(), 'build-config.yaml'),
    './build-config.yaml'
  ];
  
  for (const configPath of searchPaths) {
    if (fs.existsSync(configPath)) {
      return configPath;
    }
  }
  
  return null;
}

function getNestedValue(obj, keyPath) {
  const keys = keyPath.split('.');
  let value = obj;
  
  for (const key of keys) {
    if (value === null || value === undefined || typeof value !== 'object') {
      return null;
    }
    value = value[key];
  }
  
  return value;
}

function formatValue(value, format) {
  if (format === 'json') {
    return JSON.stringify(value);
  }
  
  if (Array.isArray(value)) {
    // For arrays, output one per line (shell-friendly)
    return value.join('\n');
  }
  
  if (typeof value === 'object' && value !== null) {
    // For objects, output as JSON
    return JSON.stringify(value);
  }
  
  // For primitives, output as-is
  return String(value);
}

function main() {
  const keyPath = process.argv[2];
  const format = process.argv[3] || 'text';
  
  if (!keyPath) {
    console.error('Usage: node read-yaml-config.js <key_path> [format]');
    console.error('Example: node read-yaml-config.js python.min_version');
    console.error('Example: node read-yaml-config.js platforms.darwin.runtime_venv_path');
    process.exit(1);
  }
  
  const configFile = findConfigFile();
  if (!configFile) {
    console.error('Error: build-config.yaml not found');
    process.exit(1);
  }
  
  try {
    const fileContents = fs.readFileSync(configFile, 'utf8');
    const config = yaml.load(fileContents);
    
    const value = getNestedValue(config, keyPath);
    if (value === null || value === undefined) {
      console.error(`Error: Key path "${keyPath}" not found in config`);
      process.exit(1);
    }
    
    const output = formatValue(value, format);
    console.log(output);
  } catch (error) {
    console.error(`Error reading config: ${error.message}`);
    process.exit(1);
  }
}

if (require.main === module) {
  main();
}

module.exports = { findConfigFile, getNestedValue };
