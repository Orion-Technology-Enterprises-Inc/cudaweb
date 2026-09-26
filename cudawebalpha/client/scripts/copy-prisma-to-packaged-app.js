#!/usr/bin/env node

/**
 * Electron-builder afterPack hook
 * Copies Prisma client files to packaged app after electron-builder runs
 * This is necessary because electron-builder excludes dot-prefixed directories by default
 */

const fs = require('fs');
const path = require('path');

function copyRecursiveSync(src, dest) {
  const exists = fs.existsSync(src);
  if (!exists) {
    console.warn(`[copy-prisma] Source does not exist: ${src}`);
    return false;
  }
  
  const stats = fs.statSync(src);
  const isDirectory = stats.isDirectory();

  if (isDirectory) {
    if (!fs.existsSync(dest)) {
      fs.mkdirSync(dest, { recursive: true });
    }
    fs.readdirSync(src).forEach(childItemName => {
      copyRecursiveSync(
        path.join(src, childItemName),
        path.join(dest, childItemName)
      );
    });
  } else {
    fs.copyFileSync(src, dest);
  }
  return true;
}

function findAppResourcesPath(appPath) {
  // macOS app bundle
  if (appPath.endsWith('.app')) {
    return path.join(appPath, 'Contents', 'Resources', 'app');
  }
  
  // Windows/Linux unpacked
  if (fs.existsSync(path.join(appPath, 'resources', 'app'))) {
    return path.join(appPath, 'resources', 'app');
  }
  
  // Direct app path
  return appPath;
}

/**
 * Find Prisma client in various locations (pnpm store, standard node_modules, etc.)
 */
function findPrismaSource(projectRoot) {
  // Standard location
  const standardPath = path.join(projectRoot, 'node_modules', '.prisma');
  if (fs.existsSync(standardPath)) {
    return standardPath;
  }

  // pnpm store location
  const pnpmPath = path.join(projectRoot, 'node_modules', '.pnpm');
  if (fs.existsSync(pnpmPath)) {
    const entries = fs.readdirSync(pnpmPath);
    for (const entry of entries) {
      if (entry.includes('@prisma+client')) {
        const prismaPath = path.join(
          pnpmPath,
          entry,
          'node_modules',
          '.prisma'
        );
        if (fs.existsSync(prismaPath)) {
          return prismaPath;
        }
      }
    }
  }

  return null;
}

/**
 * Electron-builder afterPack hook
 * @param {Object} context - Electron-builder context
 */
exports.default = async function(context) {
  console.log("[copy-prisma] ========================================");
  console.log("[copy-prisma] Starting Prisma copy process...");
  console.log("[copy-prisma] ========================================");

  const projectRoot = context.projectDir || path.resolve(__dirname, "..");
  console.log(`[copy-prisma] Project root: ${projectRoot}`);

  const sourcePrismaPath = findPrismaSource(projectRoot);

  if (!sourcePrismaPath) {
    console.error(
      `[copy-prisma] ❌ ERROR: Source Prisma not found in node_modules/.prisma or pnpm store`,
    );
    console.error(
      `[copy-prisma] This usually means 'npx prisma generate' was not run before building`,
    );
    console.error(
      `[copy-prisma] Skipping Prisma copy - this WILL cause runtime errors`,
    );
    console.error(
      `[copy-prisma] Please ensure 'npx prisma generate' runs before electron-builder`,
    );
    return;
  }

  console.log(`[copy-prisma] ✅ Found Prisma at: ${sourcePrismaPath}`);

  // Verify source has required files
  const defaultJsPath = path.join(sourcePrismaPath, "client", "default.js");
  if (!fs.existsSync(defaultJsPath)) {
    console.error(
      `[copy-prisma] ❌ ERROR: default.js not found at ${defaultJsPath}`,
    );
    console.error(`[copy-prisma] Prisma client may not be fully generated`);
    return;
  }
  console.log(`[copy-prisma] ✅ Verified source has default.js`);

  console.log("[copy-prisma] Copying Prisma client to packaged app...");

  // Get the app output directory from context
  const appOutDir = context.appOutDir;
  if (!appOutDir || !fs.existsSync(appOutDir)) {
    console.warn(`[copy-prisma] App output directory not found: ${appOutDir}`);
    return;
  }

  const appResourcesPath = findAppResourcesPath(appOutDir);
  const targetNodeModules = path.join(appResourcesPath, "node_modules");
  const targetPrismaPath = path.join(targetNodeModules, ".prisma");

  if (!fs.existsSync(targetNodeModules)) {
    console.warn(
      `[copy-prisma] Target node_modules not found: ${targetNodeModules}`,
    );
    return;
  }

  // CRITICAL FIX: Remove duplicate .prisma from Resources/node_modules if it exists
  // This prevents module resolution conflicts where .prisma is in Resources/node_modules
  // but @prisma/client is only in Resources/app/node_modules
  const resourcesNodeModules = path.join(
    appOutDir,
    "..",
    "..",
    "Resources",
    "node_modules",
  );
  if (appOutDir.endsWith(".app")) {
    // macOS: Resources is at appOutDir/Contents/Resources
    const resourcesPath = path.join(appOutDir, "Contents", "Resources");
    const duplicatePrismaPath = path.join(
      resourcesPath,
      "node_modules",
      ".prisma",
    );
    if (fs.existsSync(duplicatePrismaPath)) {
      console.log(
        `[copy-prisma] Removing duplicate .prisma from Resources/node_modules: ${duplicatePrismaPath}`,
      );
      try {
        fs.rmSync(duplicatePrismaPath, { recursive: true, force: true });
        console.log(
          `[copy-prisma] ✅ Removed duplicate .prisma from Resources/node_modules`,
        );
      } catch (err) {
        console.warn(
          `[copy-prisma] ⚠️  Failed to remove duplicate .prisma: ${err.message}`,
        );
      }
    }
  } else {
    // Windows/Linux: resources is at appOutDir/resources
    const duplicatePrismaPath = path.join(
      appOutDir,
      "resources",
      "node_modules",
      ".prisma",
    );
    if (fs.existsSync(duplicatePrismaPath)) {
      console.log(
        `[copy-prisma] Removing duplicate .prisma from resources/node_modules: ${duplicatePrismaPath}`,
      );
      try {
        fs.rmSync(duplicatePrismaPath, { recursive: true, force: true });
        console.log(
          `[copy-prisma] ✅ Removed duplicate .prisma from resources/node_modules`,
        );
      } catch (err) {
        console.warn(
          `[copy-prisma] ⚠️  Failed to remove duplicate .prisma: ${err.message}`,
        );
      }
    }
  }

  // Copy .prisma directory to app/node_modules (where @prisma/client is)
  console.log(
    `[copy-prisma] Copying from ${sourcePrismaPath} to ${targetPrismaPath}`,
  );

  // Remove existing .prisma if it exists (to ensure clean copy)
  if (fs.existsSync(targetPrismaPath)) {
    console.log(
      `[copy-prisma] Removing existing .prisma at target location...`,
    );
    try {
      fs.rmSync(targetPrismaPath, { recursive: true, force: true });
      console.log(`[copy-prisma] ✅ Removed existing .prisma`);
    } catch (err) {
      console.warn(
        `[copy-prisma] ⚠️  Failed to remove existing .prisma: ${err.message}`,
      );
    }
  }

  const copied = copyRecursiveSync(sourcePrismaPath, targetPrismaPath);

  if (copied) {
    // Verify the copy
    const clientPath = path.join(targetPrismaPath, "client", "default.js");
    if (fs.existsSync(clientPath)) {
      const stats = fs.statSync(clientPath);
      console.log(
        `[copy-prisma] ✅ Prisma client copied successfully (${stats.size} bytes)`,
      );
      console.log(`[copy-prisma] ✅ Target path: ${clientPath}`);
      console.log(`[copy-prisma] ========================================`);
      console.log(`[copy-prisma] Prisma copy completed successfully!`);
      console.log(`[copy-prisma] ========================================`);
    } else {
      console.error(
        `[copy-prisma] ❌ ERROR: Copy completed but client file not found at: ${clientPath}`,
      );
      console.error(
        `[copy-prisma] This indicates a copy failure - app will fail at runtime`,
      );
    }
  } else {
    console.error("[copy-prisma] ❌ ERROR: Failed to copy Prisma files");
    console.error(
      "[copy-prisma] This will cause runtime errors when loading @prisma/client",
    );
  }
};
