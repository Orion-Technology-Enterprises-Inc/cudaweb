#!/usr/bin/env node
/**
 * Clear every kind of cache, venv, db and userData for both local (dev) and packaged (.dmg) app.
 * - Project: .next, node_modules/.cache, python/venv, dist, .turbo, prisma/db.sqlite, local-db/
 * - App: runtime (venv + bootstrap), and userData (db, logs, models, etc.)
 */

const fs = require("fs");
const path = require("path");
const os = require("os");

const projectRoot = path.resolve(__dirname, "..");

const projectPaths = [
  path.join(projectRoot, ".next"),
  path.join(projectRoot, "node_modules", ".cache"),
  path.join(projectRoot, "python", "venv"),
  path.join(projectRoot, "dist"),
  path.join(projectRoot, ".turbo"),
  path.join(projectRoot, "local-db"),
];

const projectFiles = [
  path.join(projectRoot, "prisma", "db.sqlite"),
];

function getAppUserDataDirs() {
  const platform = process.platform;
  const home = os.homedir();
  // Possible app names: cudaweb (runtime), cudaweb (productName), cudaweb-client (package name), Electron (dev)
  const appNames = ["cudaweb", "cudaweb", "cudaweb-client", "Electron"];
  if (platform === "darwin") {
    return appNames.map((name) =>
      path.join(home, "Library", "Application Support", name)
    );
  }
  if (platform === "win32") {
    const appData = process.env.APPDATA || path.join(home, "AppData", "Roaming");
    return appNames.map((name) => path.join(appData, name));
  }
  const xdg = process.env.XDG_CONFIG_HOME || path.join(home, ".config");
  return appNames.map((name) => path.join(xdg, name));
}

function rmDir(dirPath) {
  if (!fs.existsSync(dirPath)) return { removed: false, path: dirPath };
  try {
    fs.rmSync(dirPath, { recursive: true, force: true });
    return { removed: true, path: dirPath };
  } catch (err) {
    return { removed: false, path: dirPath, error: err.message };
  }
}

function rmFile(filePath) {
  if (!fs.existsSync(filePath)) return { removed: false, path: filePath };
  try {
    fs.unlinkSync(filePath);
    return { removed: true, path: filePath };
  } catch (err) {
    return { removed: false, path: filePath, error: err.message };
  }
}

function main() {
  console.log("[Clear All Caches] Starting...\n");

  // 1. Project caches (local dev)
  console.log("--- Project caches (local) ---");
  for (const dirPath of projectPaths) {
    const rel = path.relative(projectRoot, dirPath);
    const result = rmDir(dirPath);
    if (result.removed) {
      console.log(`  Removed: ${rel}`);
    } else if (result.error) {
      console.warn(`  Failed ${rel}: ${result.error}`);
    } else {
      console.log(`  (not present) ${rel}`);
    }
  }
  for (const filePath of projectFiles) {
    const rel = path.relative(projectRoot, filePath);
    const result = rmFile(filePath);
    if (result.removed) {
      console.log(`  Removed: ${rel}`);
    } else if (result.error) {
      console.warn(`  Failed ${rel}: ${result.error}`);
    } else {
      console.log(`  (not present) ${rel}`);
    }
  }

  // 2. App userData (db, logs, models – used by both local Electron and .dmg)
  console.log("\n--- App userData (db, logs, models) ---");
  for (const userDataDir of getAppUserDataDirs()) {
    const result = rmDir(userDataDir);
    if (result.removed) {
      console.log(`  Removed: ${userDataDir}`);
    } else if (result.error) {
      console.warn(`  Failed: ${userDataDir} - ${result.error}`);
    }
  }

  // 3. App runtime venv + bootstrap (used by both local Electron and .dmg)
  console.log("\n--- App runtime (venv + bootstrap) ---");
  const { spawnSync } = require("child_process");
  const clearVenv = spawnSync(
    process.execPath,
    [path.join(__dirname, "clear-venv.js")],
    { stdio: "inherit", cwd: projectRoot }
  );
  if (clearVenv.status !== 0) {
    process.exitCode = clearVenv.status;
  }
}

main();
