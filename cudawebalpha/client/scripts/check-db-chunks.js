#!/usr/bin/env node
/**
 * Check DB paths and whether chunks exist.
 * Uses same DATABASE_URL as dev (prisma/db.sqlite) unless DATABASE_URL is set.
 *
 * Usage:
 *   node scripts/check-db-chunks.js
 *   node scripts/check-db-chunks.js <projectId>
 *   DATABASE_URL=file:./local-db/db.sqlite node scripts/check-db-chunks.js
 */

const path = require('path');
const fs = require('fs');

async function main() {
  const projectId = process.argv[2] || null;

  // Resolve DATABASE_URL like lib/db/index.js
  let dbUrl = process.env.DATABASE_URL;
  if (!dbUrl || dbUrl === 'file:./db.sqlite') {
    dbUrl = 'file:./prisma/db.sqlite';
  }
  if (dbUrl.startsWith('file:')) {
    const pathPart = dbUrl.slice(5).replace(/^\/*/, '');
    const absolutePath = path.isAbsolute(pathPart) ? pathPart : path.resolve(process.cwd(), pathPart);
    process.env.DATABASE_URL = `file:${absolutePath.replace(/\\/g, '/')}`;
  }

  const dbPath = process.env.DATABASE_URL.replace(/^file:/i, '').replace(/\?.*$/, '');
  const dbExists = fs.existsSync(dbPath);

  console.log('=== DB path check ===');
  console.log('DATABASE_URL:', process.env.DATABASE_URL);
  console.log('Resolved path:', dbPath);
  console.log('File exists:', dbExists);
  if (!dbExists) {
    console.log('\nDB file not found. Chunks and tasks are stored in this SQLite file.');
    process.exit(1);
  }

  // getProjectRoot equivalent (Node, non-Electron)
  const projectRoot = path.join(process.cwd(), 'local-db');
  const projectRootExists = fs.existsSync(projectRoot);
  console.log('\n=== File storage (getProjectRoot) ===');
  console.log('local-db path:', projectRoot);
  console.log('Exists:', projectRootExists);
  console.log('(PDFs and .md files are under local-db/<projectId>/files/)');

  let PrismaClient;
  try {
    PrismaClient = (await import('@prisma/client')).PrismaClient;
  } catch (e) {
    console.error('\nPrisma client not found. Run: pnpm install && pnpm prisma generate');
    process.exit(1);
  }

  const prisma = new PrismaClient({ log: [] });

  try {
    console.log('\n=== Table counts (same DB file) ===');
    const [chunksCount, uploadFilesCount, tasksCount, projectsCount] = await Promise.all([
      prisma.chunks.count(),
      prisma.uploadFiles.count(),
      prisma.task.count(),
      prisma.projects.count()
    ]);
    console.log('Chunks:', chunksCount);
    console.log('UploadFiles:', uploadFilesCount);
    console.log('Task:', tasksCount);
    console.log('Projects:', projectsCount);

    if (projectId) {
      console.log('\n=== Project', projectId, '===');
      const project = await prisma.projects.findUnique({ where: { id: projectId } });
      if (!project) {
        console.log('Project not found.');
      } else {
        const [projectChunks, projectFiles, projectTasks] = await Promise.all([
          prisma.chunks.findMany({ where: { projectId }, select: { id: true, name: true, fileId: true, fileName: true } }),
          prisma.uploadFiles.findMany({ where: { projectId }, select: { id: true, fileName: true } }),
          prisma.task.findMany({ where: { projectId }, select: { id: true, taskType: true, status: true } })
        ]);
        console.log('Chunks for project:', projectChunks.length);
        projectChunks.slice(0, 10).forEach(c => console.log('  -', c.id, c.name, c.fileName));
        if (projectChunks.length > 10) console.log('  ...');
        console.log('UploadFiles for project:', projectFiles.length);
        projectFiles.slice(0, 10).forEach(f => console.log('  -', f.id, f.fileName));
        if (projectFiles.length > 10) console.log('  ...');
        console.log('Tasks for project:', projectTasks.length);
        projectTasks.slice(0, 5).forEach(t => console.log('  -', t.id, t.taskType, 'status:', t.status));
      }
    } else {
      const projects = await prisma.projects.findMany({ select: { id: true, name: true } });
      console.log('\nProjects in DB:', projects.length);
      projects.forEach(p => console.log('  -', p.id, p.name));
      console.log('\nTip: pass projectId to see chunks/files/tasks for that project:');
      console.log('  node scripts/check-db-chunks.js <projectId>');
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
