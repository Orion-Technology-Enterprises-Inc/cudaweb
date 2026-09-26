import { PrismaClient } from '@prisma/client';
import { formatPrismaDatabaseUrl } from '../utils/path-escaping';
import fs from 'fs';
import os from 'os';
import path from 'path';

// Normalize relative file: URL to absolute so API and Electron use the same DB file (e.g. dev script sets file:./prisma/db.sqlite)
const url = process.env.DATABASE_URL;
if (url && url.startsWith('file:')) {
  const pathPart = url.slice(5);
  if (pathPart && !path.isAbsolute(pathPart)) {
    const absolutePath = path.resolve(process.cwd(), pathPart);
    process.env.DATABASE_URL = formatPrismaDatabaseUrl(absolutePath);
  }
}

// Ensure DATABASE_URL is set for Next.js API routes
// This needs to work in both Electron and non-Electron environments
if (!process.env.DATABASE_URL || process.env.DATABASE_URL === 'file:./db.sqlite') {
  // Known app name variants (production and development)
  const APP_NAME_VARIANTS = ['cudaweb', 'cudaweb', 'cudaweb-client', 'Electron'];
  
  // Helper to get user data dir for an app name
  const getUserDataDirForApp = (appName) => {
    if (process.platform === 'win32') {
      const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
      return path.join(appData, appName);
    } else if (process.platform === 'darwin') {
      return path.join(os.homedir(), 'Library', 'Application Support', appName);
    } else {
      const xdgDataHome = process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share');
      return path.join(xdgDataHome, appName);
    }
  };
  
  // Try to find database file in common locations
  const possiblePaths = [
    path.join(process.cwd(), 'prisma', 'db.sqlite'),
    path.join(process.cwd(), 'local-db', 'db.sqlite'),
  ];
  
  // Priority 1: CUDAWEB_USER_DATA env var (single source of truth from Electron)
  if (process.env.CUDAWEB_USER_DATA) {
    possiblePaths.push(
      path.join(process.env.CUDAWEB_USER_DATA, 'local-db', 'db.sqlite'),
      path.join(process.env.CUDAWEB_USER_DATA, 'prisma', 'db.sqlite')
    );
  }
  
  // Priority 2: All known app name variants for backward compatibility
  for (const appName of APP_NAME_VARIANTS) {
    const userDataDir = getUserDataDirForApp(appName);
    possiblePaths.push(
      path.join(userDataDir, 'local-db', 'db.sqlite'),
      path.join(userDataDir, 'prisma', 'db.sqlite')
    );
  }
  
  for (const dbPath of possiblePaths) {
    if (fs.existsSync(dbPath)) {
      // Use formatPrismaDatabaseUrl to ensure Windows paths use forward slashes
      process.env.DATABASE_URL = formatPrismaDatabaseUrl(dbPath);
      break;
    }
  }
  
  // If still not set and we're in development, try prisma/db.sqlite
  if (!process.env.DATABASE_URL || process.env.DATABASE_URL === 'file:./db.sqlite') {
    const devDbPath = path.join(process.cwd(), 'prisma', 'db.sqlite');
    // Use formatPrismaDatabaseUrl to ensure Windows paths use forward slashes
    process.env.DATABASE_URL = formatPrismaDatabaseUrl(devDbPath);
  }
}

// #region agent log
// #endregion

const createPrismaClient = () =>
  new PrismaClient({
    // log: process.env.NODE_ENV === 'development' ? ['query', 'error', 'warn'] : ['error']
    log: ['error']
  });

const globalForPrisma = globalThis;

// Ensure single PrismaClient instance across all environments (singleton pattern)
export const db = globalForPrisma.prisma || createPrismaClient();

// Always store in global to ensure singleton across module reloads
globalForPrisma.prisma = db;
