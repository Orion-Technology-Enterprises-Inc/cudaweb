/**
 * Bootstrap script for first-run Python runtime setup
 * Uses shared bootstrap-core.js module for core functionality
 */

const path = require("path");
const { runBootstrap } = require("./scripts/bootstrap-core");

// Get log file path
function getLogFile() {
  const { getRuntimeDir } = require("./scripts/bootstrap-core");
  const runtimeDir = getRuntimeDir();
  return path.join(runtimeDir, "bootstrap.log");
}

async function main() {
  try {
    const logFile = getLogFile();
    const result = await runBootstrap({
      logFile,
      quiet: false,
      verbose: false,
    });

    if (result.success) {
      console.log("[Bootstrap] Python runtime ready");
      process.exit(0);
    } else {
      process.exit(1);
    }
  } catch (err) {
    console.error("[Bootstrap ERROR]", err.message);
    if (err.stack) {
      console.error(err.stack);
    }
    process.exit(1);
  }
}

main();
