#!/usr/bin/env node
/**
 * Venv Corruption Checker
 * Uses bootstrap-core functions to check for venv corruption
 */

const bootstrapCore = require("./bootstrap-core");
const loggerModule = require("./logger");

async function checkVenvCorruption() {
  const logger = loggerModule.getLogger({ quiet: false, verbose: true });

  console.log("=== VENV CORRUPTION CHECK ===\n");

  const runtimeDir = bootstrapCore.getRuntimeDir();
  const venvDir = bootstrapCore.getVenvDir();
  const venvPythonPath = bootstrapCore.getVenvPythonPath();
  const venvPipPath = bootstrapCore.getVenvPipPath();
  
  // Get paths directly (these functions aren't exported)
  const path = require("path");
  const bootstrapFlagPath = path.join(runtimeDir, ".bootstrap-complete");
  const lockPath = path.join(runtimeDir, ".bootstrap-core.lock");
  const lockDir = lockPath + ".dir";
  const venvTempDir = venvDir + ".tmp";

  console.log(`Runtime directory: ${runtimeDir}`);
  console.log(`Venv directory: ${venvDir}\n`);

  const fs = require("fs");

  // Check 1: Venv directory exists
  const venvExists = fs.existsSync(venvDir);
  console.log(`1. Venv directory exists: ${venvExists ? "✓ YES" : "✗ NO"}`);

  if (!venvExists) {
    // Check for temp venv (incomplete bootstrap)
    const tempExists = fs.existsSync(venvTempDir);
    if (tempExists) {
      console.log(
        `   ⚠️  WARNING: Temp venv directory found (${venvTempDir})`,
      );
      console.log("   This indicates an incomplete/bootstrap was interrupted!");
    }

    // Check for bootstrap flag without venv (corrupted state)
    const flagExists = fs.existsSync(bootstrapFlagPath);
    if (flagExists) {
      console.log(
        `   ⚠️  WARNING: Bootstrap flag exists but venv missing!`,
      );
      console.log("   This indicates a corrupted state - flag says complete but venv is gone.");
    }

    console.log("\n=== RESULT: No venv found ===");
    return { corrupted: false, exists: false };
  }

  // Venv exists - check for corruption
  console.log("\n2. Checking venv integrity...\n");

  // Check 2: Python executable
  const pythonExists = fs.existsSync(venvPythonPath);
  console.log(
    `   Python executable: ${pythonExists ? "✓ EXISTS" : "✗ MISSING"}`,
  );
  console.log(`   Path: ${venvPythonPath}`);

  // Use checkExistingVenv which does all the validation
  let venvValid = false;
  let pythonFunctional = false;
  let pipFunctional = false;
  let packagesValid = false;
  let missingPackages = [];

  if (pythonExists) {
    try {
      // checkExistingVenv does: Python check, pip check, and package check
      venvValid = await bootstrapCore.checkExistingVenv(logger);
      pythonFunctional = venvValid; // If venv is valid, Python must be functional
      pipFunctional = venvValid; // If venv is valid, pip must be functional
      packagesValid = venvValid; // If venv is valid, packages must be present
      
      console.log(`   Python functional: ${pythonFunctional ? "✓ YES" : "✗ NO"}`);
      
      // Check pip separately for more detail
      const pipExists = fs.existsSync(venvPipPath);
      console.log(`   Pip executable: ${pipExists ? "✓ EXISTS" : "✗ MISSING"}`);
      console.log(`   Path: ${venvPipPath}`);
      console.log(`   Pip functional: ${pipFunctional ? "✓ YES" : "✗ NO"}`);
      
      // Try to get missing packages info by checking manually
      if (!venvValid && pythonExists) {
        const { spawnSync } = require("child_process");
        const criticalPackages = ["torch", "transformers", "peft", "accelerate"];
        for (const pkg of criticalPackages) {
          const importCheck = spawnSync(
            venvPythonPath,
            ["-c", `import ${pkg}`],
            { encoding: "utf8", timeout: 10000 },
          );
          if (importCheck.status !== 0) {
            missingPackages.push(pkg);
          }
        }
        console.log(
          `   Critical packages: ${packagesValid ? "✓ ALL PRESENT" : "✗ MISSING"}`,
        );
        if (missingPackages.length > 0) {
          console.log(`   Missing: ${missingPackages.join(", ")}`);
        }
      } else {
        console.log(`   Critical packages: ✓ ALL PRESENT`);
      }
    } catch (error) {
      console.log(`   Validation error: ${error.message}`);
    }
  }

  // Check 5: Metadata file
  const metadataPath = path.join(venvDir, ".venv-metadata.json");
  const metadataExists = fs.existsSync(metadataPath);
  console.log(`\n3. Metadata file: ${metadataExists ? "✓ EXISTS" : "✗ MISSING"}`);

  let metadataValid = false;
  let pythonVersionMismatch = false;
  if (metadataExists) {
    try {
      const metadata = JSON.parse(fs.readFileSync(metadataPath, "utf8"));
      metadataValid = true;
      console.log(`   Python version: ${metadata.pythonVersion}`);
      console.log(`   Created at: ${new Date(metadata.createdAt).toISOString()}`);

      // Check if Python version matches
      if (metadata.pythonPath) {
        const { spawnSync } = require("child_process");
        try {
          const currentVersionResult = spawnSync(
            metadata.pythonPath,
            ["--version"],
            { encoding: "utf8", timeout: 5000 },
          );
          const currentVersion =
            currentVersionResult.stdout?.trim() ||
            currentVersionResult.stderr?.trim();
          if (currentVersion && currentVersion !== metadata.pythonVersion) {
            pythonVersionMismatch = true;
            console.log(
              `   ⚠️  WARNING: Python version mismatch!`,
            );
            console.log(
              `   Venv created with: ${metadata.pythonVersion}`,
            );
            console.log(`   Current Python: ${currentVersion}`);
          }
        } catch (error) {
          console.log(`   Could not verify Python version: ${error.message}`);
        }
      }
    } catch (error) {
      console.log(`   ⚠️  Metadata file corrupted: ${error.message}`);
    }
  }

  // Check 6: Bootstrap flag
  const flagExists = fs.existsSync(bootstrapFlagPath);
  console.log(`\n4. Bootstrap flag: ${flagExists ? "✓ EXISTS" : "✗ MISSING"}`);

  // Check 7: Lock files (stale locks indicate crashed bootstrap)
  const lockFileExists = fs.existsSync(lockPath);
  const lockDirExists = fs.existsSync(lockDir);
  console.log(`\n5. Lock files:`);
  console.log(`   Old-style lock (.bootstrap-core.lock): ${lockFileExists ? "⚠️  EXISTS" : "✓ NONE"}`);
  console.log(`   New-style lock (.bootstrap-core.lock.dir): ${lockDirExists ? "⚠️  EXISTS" : "✓ NONE"}`);

  if (lockDirExists) {
    try {
      const pidFile = path.join(lockDir, "pid");
      if (fs.existsSync(pidFile)) {
        const lockData = JSON.parse(fs.readFileSync(pidFile, "utf8"));
        const age = Date.now() - lockData.timestamp;
        const ageMinutes = Math.floor(age / 60000);
        console.log(`   Lock PID: ${lockData.pid}`);
        console.log(`   Lock age: ${ageMinutes} minutes`);
        if (ageMinutes > 15) {
          console.log(`   ⚠️  WARNING: Lock is stale (>15 minutes old)`);
        }
      }
    } catch (error) {
      console.log(`   Lock file error: ${error.message}`);
    }
  }

  // Determine corruption status
  console.log("\n=== CORRUPTION ANALYSIS ===");

  const corruptionIssues = [];

  if (!pythonExists || !pythonFunctional) {
    corruptionIssues.push("Python executable missing or non-functional");
  }

  if (!pipExists || !pipFunctional) {
    corruptionIssues.push("Pip executable missing or non-functional");
  }

  if (!packagesValid && missingPackages.length > 0) {
    corruptionIssues.push(
      `Critical packages missing: ${missingPackages.join(", ")}`,
    );
  }

  if (flagExists && (!pythonExists || !pythonFunctional || !packagesValid)) {
    corruptionIssues.push(
      "Bootstrap flag exists but venv is invalid (false positive)",
    );
  }

  if (pythonVersionMismatch) {
    corruptionIssues.push("Python version mismatch (venv created with different Python version)");
  }

  if (lockDirExists || lockFileExists) {
    corruptionIssues.push("Stale lock file found (may indicate crashed bootstrap)");
  }

  if (corruptionIssues.length === 0) {
    console.log("✓ Venv appears to be VALID");
    console.log("\nAll checks passed:");
    console.log("  ✓ Python executable exists and is functional");
    console.log("  ✓ Pip executable exists and is functional");
    console.log("  ✓ Critical packages are importable");
    if (metadataExists) {
      console.log("  ✓ Metadata file exists and is valid");
    }
    return { corrupted: false, exists: true, valid: true };
  } else {
    console.log("✗ Venv appears to be CORRUPTED");
    console.log("\nIssues found:");
    corruptionIssues.forEach((issue, idx) => {
      console.log(`  ${idx + 1}. ${issue}`);
    });
    return {
      corrupted: true,
      exists: true,
      valid: false,
      issues: corruptionIssues,
    };
  }
}

// Run check
checkVenvCorruption()
  .then((result) => {
    console.log("\n=== SUMMARY ===");
    if (!result.exists) {
      console.log("No venv found - bootstrap needed");
      process.exit(0);
    } else if (result.corrupted) {
      console.log("Venv is CORRUPTED - should be recreated");
      console.log("\nTo fix: Delete the venv and run bootstrap again");
      console.log(`  rm -rf "${bootstrapCore.getVenvDir()}"`);
      process.exit(1);
    } else {
      console.log("Venv is VALID - ready to use");
      process.exit(0);
    }
  })
  .catch((error) => {
    console.error("\n=== ERROR ===");
    console.error(`Failed to check venv: ${error.message}`);
    if (error.stack) {
      console.error(error.stack);
    }
    process.exit(1);
  });
