#!/usr/bin/env node

/**
 * Electron-builder beforePack hook
 * Verifies that Prisma client is in the correct location before electron-builder runs
 * This ensures electron-builder's files array can properly include .prisma
 * 
 * Since asar: false, files in the files array are copied automatically.
 * We just need to ensure .prisma exists in node_modules/.prisma before packaging.
 */

const fs = require('fs');
const path = require('path');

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
 * Electron-builder beforePack hook
 * @param {Object} context - Electron-builder context
 */
exports.default = async function(context) {
  console.log('[verify-prisma] ========================================');
  console.log('[verify-prisma] Verifying Prisma client before packaging...');
  console.log('[verify-prisma] ========================================');
  
  const projectRoot = context.projectDir || path.resolve(__dirname, '..');
  console.log(`[verify-prisma] Project root: ${projectRoot}`);
  
  const sourcePrismaPath = findPrismaSource(projectRoot);
  
  if (!sourcePrismaPath) {
    console.error(`[verify-prisma] ❌ ERROR: Prisma client not found`);
    console.error(`[verify-prisma] Expected location: ${path.join(projectRoot, 'node_modules', '.prisma')}`);
    console.error(`[verify-prisma] This usually means 'npx prisma generate' was not run`);
    console.error(`[verify-prisma] Build will fail - Prisma client is required`);
    throw new Error('Prisma client not found. Run npx prisma generate before building.');
  }

  console.log(`[verify-prisma] ✅ Found Prisma at: ${sourcePrismaPath}`);
  
  // Verify source has required files
  const defaultJsPath = path.join(sourcePrismaPath, 'client', 'default.js');
  if (!fs.existsSync(defaultJsPath)) {
    console.error(`[verify-prisma] ❌ ERROR: default.js not found at ${defaultJsPath}`);
    console.error(`[verify-prisma] Prisma client may not be fully generated`);
    throw new Error('Prisma client default.js not found. Prisma generation may have failed.');
  }
  
  const stats = fs.statSync(defaultJsPath);
  if (stats.size === 0) {
    console.error(`[verify-prisma] ❌ ERROR: default.js is empty`);
    throw new Error('Prisma client default.js is empty. Prisma generation may have failed.');
  }
  
  console.log(`[verify-prisma] ✅ Verified Prisma client (${stats.size} bytes)`);
  
  // If Prisma is in pnpm store, ensure it's also in standard location
  // (preparePrismaForBuild should have done this, but double-check)
  const standardPath = path.join(projectRoot, 'node_modules', '.prisma');
  if (sourcePrismaPath !== standardPath && !fs.existsSync(standardPath)) {
    console.warn(`[verify-prisma] ⚠️  WARNING: Prisma is in pnpm store but not in standard location`);
    console.warn(`[verify-prisma] preparePrismaForBuild() should have copied it`);
    console.warn(`[verify-prisma] electron-builder may not find it in files array`);
    console.warn(`[verify-prisma] This might cause issues - check preparePrismaForBuild() execution`);
  }
  
  console.log(`[verify-prisma] ========================================`);
  console.log(`[verify-prisma] Prisma verification complete - ready for packaging`);
  console.log(`[verify-prisma] ========================================`);
};
