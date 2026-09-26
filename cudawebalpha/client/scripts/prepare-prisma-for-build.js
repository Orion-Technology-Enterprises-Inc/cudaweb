#!/usr/bin/env node

/**
 * 准备 Prisma Client 用于 Electron 构建
 * 此脚本确保生成的 Prisma Client 文件可以被 electron-builder 正确包含
 * 
 * 处理 pnpm 的特殊情况：Prisma 可能位于 .pnpm store 中
 */

const fs = require('fs');
const path = require('path');

const projectRoot = path.join(__dirname, '..');
const nodeModulesPath = path.join(projectRoot, 'node_modules');
const targetPrismaPath = path.join(nodeModulesPath, '.prisma');
const targetClientPath = path.join(targetPrismaPath, 'client');

// Schema outputs to electron/generated/client (custom output)
const customOutputPath = path.join(projectRoot, 'electron', 'generated', 'client');

console.log('🔧 准备 Prisma Client 用于构建...\n');

// 1. Custom output (schema output = "../electron/generated/client") – used by build-electron.js
function findPrismaCustomOutput() {
  const defaultJs = path.join(customOutputPath, 'default.js');
  if (fs.existsSync(defaultJs)) {
    return { path: customOutputPath, type: 'electron/generated/client' };
  }
  return null;
}

// 2. 查找 pnpm store 中的 .prisma 文件夹
function findPrismaInPnpmStore() {
  const pnpmPath = path.join(nodeModulesPath, '.pnpm');
  if (!fs.existsSync(pnpmPath)) {
    return null;
  }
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
        return { path: prismaPath, type: 'pnpm store' };
      }
    }
  }
  return null;
}

// 3. 查找标准位置的 .prisma
function findPrismaStandard() {
  if (fs.existsSync(targetPrismaPath)) {
    return { path: targetPrismaPath, type: 'standard (node_modules/.prisma)' };
  }
  return null;
}

// 查找 Prisma 源位置（优先使用 schema 的 custom output）
const customOutput = findPrismaCustomOutput();
const standardPrisma = findPrismaStandard();
const pnpmPrisma = findPrismaInPnpmStore();

let sourcePrismaPath = null;
let sourceType = null;
let copyClientContentsOnly = false; // true when source is electron/generated/client (flat client dir)

if (customOutput) {
  sourcePrismaPath = customOutput.path;
  sourceType = customOutput.type;
  copyClientContentsOnly = true;
} else if (standardPrisma) {
  sourcePrismaPath = standardPrisma.path;
  sourceType = standardPrisma.type;
} else if (pnpmPrisma) {
  sourcePrismaPath = pnpmPrisma.path;
  sourceType = pnpmPrisma.type;
} else {
  console.error('❌ 未找到生成的 Prisma Client');
  console.error('请先运行: npx prisma generate');
  process.exit(1);
}

console.log(`✅ 找到生成的 Prisma Client: ${sourcePrismaPath} (${sourceType})`);

// 如果源是标准位置且不是 custom output，无需复制
if (!copyClientContentsOnly && sourcePrismaPath === targetPrismaPath) {
  console.log('✅ Prisma Client 已在正确位置，无需复制\n');
} else {
  if (fs.existsSync(targetPrismaPath)) {
    console.log('🗑️  删除旧的 .prisma 文件夹...');
    fs.rmSync(targetPrismaPath, { recursive: true, force: true });
  }
  fs.mkdirSync(targetPrismaPath, { recursive: true });

  if (copyClientContentsOnly) {
    // electron/generated/client → node_modules/.prisma/client
    console.log(`📦 复制 electron/generated/client 到 ${targetClientPath}...`);
    fs.mkdirSync(targetClientPath, { recursive: true });
    fs.cpSync(sourcePrismaPath, targetClientPath, { recursive: true });
    console.log('✅ Prisma Client 已复制到标准位置\n');
  } else {
    // .prisma 文件夹整体复制
    console.log(`📦 复制 .prisma 文件夹到 ${targetPrismaPath}...`);
    fs.cpSync(sourcePrismaPath, targetPrismaPath, { recursive: true });
    console.log('✅ Prisma Client 已复制到标准位置\n');
  }
}

// 验证复制是否成功
if (fs.existsSync(targetPrismaPath)) {
  const clientPath = path.join(targetPrismaPath, 'client');
  if (fs.existsSync(clientPath)) {
    const files = fs.readdirSync(clientPath);
    const defaultJsPath = path.join(clientPath, 'default.js');
    if (fs.existsSync(defaultJsPath)) {
      const stats = fs.statSync(defaultJsPath);
      console.log(`✅ 验证成功: 找到 ${files.length} 个文件在 .prisma/client 中`);
      console.log(`   default.js 大小: ${stats.size} 字节`);
      console.log('   示例文件:', files.slice(0, 5).join(', '));
    } else {
      console.error('❌ .prisma/client/default.js 文件不存在');
      process.exit(1);
    }
  } else {
    console.error('❌ .prisma/client 文件夹不存在');
    process.exit(1);
  }
} else {
  console.error('❌ 复制失败: .prisma 文件夹未创建');
  process.exit(1);
}

console.log('\n✨ Prisma Client 已准备好用于 Electron 构建');

// ---------------------------------------------------------------------------
// pnpm: also seed the copy inside the virtual store.
//
// `@prisma/client/default.js` resolves `.prisma/client` relative to its OWN
// directory. Under pnpm that is
//   node_modules/.pnpm/@prisma+client@<ver>_<hash>/node_modules/.prisma/client
// which still holds the "did not initialize yet" stub even after we populate
// the hoisted node_modules/.prisma/client. `next build` evaluates every API
// route, each of which constructs a PrismaClient, so every one of them throws.
//
// Mirroring into each store copy is what actually makes the build work.
// ---------------------------------------------------------------------------
const pnpmStore = path.join(nodeModulesPath, '.pnpm');
if (fs.existsSync(pnpmStore)) {
  const generatedClient = path.join(targetPrismaPath, 'client');
  const storeTargets = fs
    .readdirSync(pnpmStore)
    .filter(d => d.startsWith('@prisma+client@'))
    .map(d => path.join(pnpmStore, d, 'node_modules', '.prisma', 'client'));

  for (const target of storeTargets) {
    fs.rmSync(target, { recursive: true, force: true });
    fs.mkdirSync(target, { recursive: true });
    fs.cpSync(generatedClient, target, { recursive: true });
    console.log(`🔗 已同步到 pnpm store: ${path.relative(projectRoot, target)}`);
  }
  if (storeTargets.length === 0) {
    console.warn('⚠️  未找到 .pnpm/@prisma+client@* 目录（非 pnpm 安装？）');
  }
}
