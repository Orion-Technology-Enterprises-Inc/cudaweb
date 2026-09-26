#!/usr/bin/env node

/**
 * Electron Build Script
 * 
 * Build Philosophy:
 * - Single source of truth: Prisma client generated once via `npx prisma generate`
 * - Platform-specific binaries: Prisma schema is updated with correct binaryTargets before generation
 * - Database template: Empty database template is generated for first-run initialization
 * - Runtime resolution: Only `node_modules/.prisma/client` is used
 * - Deterministic order: validate → install → prisma generate (with platform targets) → prisma template → next build → electron-builder
 * - Fail fast: Any error immediately terminates the build
 * - No post-processing: electron-builder handles all packaging via hooks
 * 
 * Prisma Binary Targets:
 * - macOS: Generates darwin-arm64 (Apple Silicon) and darwin (Intel/x64) binaries for universal builds
 * - Windows: Generates windows binaries
 * - Linux: Generates debian-openssl-3.0.x and debian-openssl-1.1.x for compatibility
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require("child_process");
const yaml = require("js-yaml");

class BuildScript {
  constructor(options) {
    this.platform = options.platform;
    this.variant = options.variant || "cpu";
    // Linux only: --arch=x64|arm64. Defaults to the host.
    this.arch = options.arch || null;
    // Pass --rename-variant to get the variant-specific product/artifact name.
    this.renameForVariant = options.renameForVariant || false;
    this.clean = options.clean || false;
    this.projectRoot = path.resolve(__dirname, "..");
    this.config = null;
    this.platformConfig = null;
    this.variantConfig = null;
  }

  log(message) {
    console.log(`[build-electron] ${message}`);
  }

  error(message) {
    console.error(`[build-electron] ERROR: ${message}`);
    process.exit(1);
  }

  /**
   * Windows ships pnpm, npx and friends as .cmd shims. Current Node refuses to
   * execute those through spawnSync unless a shell is used, so every call here
   * returned ENOENT and the build stopped at "pnpm not found" on a machine
   * that had pnpm installed. Quote the arguments, since a shell re-splits them.
   */
  spawnPortable(command, args, options = {}) {
    const useShell = process.platform === "win32";
    const finalArgs = useShell
      ? args.map((a) => (/[\s"]/.test(String(a)) ? `"${a}"` : String(a)))
      : args;
    return spawnSync(command, finalArgs, {
      cwd: this.projectRoot,
      encoding: "utf8",
      shell: useShell,
      ...options,
    });
  }

  executeCommand(command, args, options = {}) {
    const result = this.spawnPortable(command, args, {
      stdio: "inherit",
      ...options,
    });

    if (result.status !== 0) {
      this.error(
        `${command} ${args.join(" ")} failed with exit code ${result.status}`,
      );
    }

    return result;
  }

  // Stage 1: Load Configuration
  loadConfig() {
    this.log("Loading configuration...");

    const configPath = path.join(this.projectRoot, "build-config.yaml");
    if (!fs.existsSync(configPath)) {
      this.error(`build-config.yaml not found at: ${configPath}`);
    }

    try {
      const fileContents = fs.readFileSync(configPath, "utf8");
      this.config = yaml.load(fileContents);
    } catch (error) {
      this.error(`Failed to parse build-config.yaml: ${error.message}`);
    }

    if (!this.config) {
      this.error("build-config.yaml is empty or invalid");
    }

    const platformKey =
      this.platform === "mac"
        ? "darwin"
        : this.platform === "win"
          ? "windows"
          : "linux";

    if (!this.config.platforms || !this.config.platforms[platformKey]) {
      this.error(`No configuration found for platform: ${platformKey}`);
    }
    this.platformConfig = this.config.platforms[platformKey];

    if (!this.config.build || !this.config.build.types) {
      this.error("No build types found in config");
    }

    const variantType = this.config.build.types.find(
      (t) => t.name === this.variant,
    );
    if (!variantType) {
      this.error(`No configuration found for variant: ${this.variant}`);
    }
    this.variantConfig = variantType;

    this.log(
      `Configuration loaded: platform=${platformKey}, variant=${this.variant}`,
    );
  }

  // Stage 2: Validate Environment
  validateEnvironment() {
    this.log("Validating environment...");

    // Check Node.js
    this.log(`Node.js version: ${process.version}`);

    // Check pnpm
    const pnpmResult = this.spawnPortable("pnpm", ["--version"]);
    if (pnpmResult.status !== 0) {
      this.error("pnpm not found. Install with: npm install -g pnpm");
    }
    this.log(`pnpm version: ${pnpmResult.stdout.trim()}`);

    // Check Prisma schema
    const schemaPath = path.join(this.projectRoot, "prisma", "schema.prisma");
    if (!fs.existsSync(schemaPath)) {
      this.error(`Prisma schema not found at: ${schemaPath}`);
    }
    this.log("Prisma schema found");

    // Check package.json
    const packageJsonPath = path.join(this.projectRoot, "package.json");
    if (!fs.existsSync(packageJsonPath)) {
      this.error("package.json not found");
    }

    const packageJson = JSON.parse(fs.readFileSync(packageJsonPath, "utf8"));
    // asar may be on or off, but if it is on the native and spawned content
    // has to be unpacked or the app cannot execute it.
    //
    // This used to demand asar: false outright. That cost more than it looked:
    // unpacked, the installer writes ~45,000 individual files, every one of
    // them scanned by Defender on the way in, which is most of a 14 minute
    // install and a large part of the build's compression time. Packing the
    // app collapses that to a handful of files.
    //
    // Prisma is delivered by extraResources to resources/app/node_modules/.prisma
    // in both modes, and electron/main.js resolves .prisma from three roots
    // including app.asar.unpacked, so the client is found either way.
    const asar = packageJson.build?.asar;
    if (asar !== false && asar !== true) {
      this.error("package.json build.asar must be true or false");
    }
    if (asar === true) {
      const unpack = packageJson.build?.asarUnpack || [];
      const required = ["**/python/**", "**/scripts/**", "**/*.{node,dll,exe,so,dylib}"];
      const missing = required.filter((r) => !unpack.includes(r));
      if (missing.length) {
        this.error(
          `package.json build.asarUnpack is missing ${missing.join(", ")} - ` +
            "native modules and spawned scripts cannot run from inside an asar",
        );
      }
    }
    this.log(`package.json validated (asar: ${asar})`);

    this.log("Environment validation passed");
  }

  // Stage 3: Install Dependencies
  installDependencies() {
    this.log("Checking dependencies...");

    const nodeModulesPath = path.join(this.projectRoot, "node_modules");
    if (!fs.existsSync(nodeModulesPath)) {
      this.log("node_modules not found, installing dependencies...");
      this.executeCommand("pnpm", ["install"]);
    } else {
      this.log("node_modules exists, skipping install");
    }

    // Verify Next.js is installed
    const nextPath = path.join(nodeModulesPath, "next");
    if (!fs.existsSync(nextPath)) {
      this.error("Next.js not found in node_modules. Run: pnpm install");
    }
    this.log("Dependencies verified");
  }

  // Get platform-specific Prisma binary targets
  getPrismaBinaryTargets() {
    const targets = [];

    if (this.platform === "mac") {
      // macOS: Support both arm64 and x64 for universal builds
      // Prisma uses "darwin" for x64/Intel and "darwin-arm64" for Apple Silicon
      // Check if we're building for specific arch or universal
      const packageJsonPath = path.join(this.projectRoot, "package.json");
      const packageJson = JSON.parse(fs.readFileSync(packageJsonPath, "utf8"));
      const macConfig = packageJson.build?.mac;

      if (macConfig?.target) {
        // Check if building universal or specific arch
        const hasArm64 = macConfig.target.some(
          (t) =>
            (Array.isArray(t.arch) && t.arch.includes("arm64")) ||
            t.arch === "arm64",
        );
        const hasX64 = macConfig.target.some(
          (t) =>
            (Array.isArray(t.arch) && t.arch.includes("x64")) ||
            t.arch === "x64",
        );

        if (hasArm64) targets.push("darwin-arm64");
        if (hasX64) targets.push("darwin"); // "darwin" is for x64/Intel Macs
      }

      // Default to both if not specified (universal build)
      if (targets.length === 0) {
        targets.push("darwin-arm64", "darwin");
      }
    } else if (this.platform === "win") {
      targets.push("windows");
    } else if (this.platform === "linux") {
      // Linux: Include multiple OpenSSL versions for compatibility
      // Similar to Dockerfile.electron-linux approach
      targets.push("debian-openssl-3.0.x", "debian-openssl-1.1.x");
      // DGX Spark (GB10, DGX OS 7) and other Grace/arm64 hosts. Prisma names
      // the arm64 engines separately; without this an arm64 build has no query
      // engine and the app fails at the first database call.
      targets.push("linux-arm64-openssl-3.0.x", "linux-arm64-openssl-1.1.x");
    }

    return targets.length > 0 ? targets : ["native"];
  }

  // Update Prisma schema with platform-specific binary targets
  updatePrismaSchema(binaryTargets) {
    const schemaPath = path.join(this.projectRoot, "prisma", "schema.prisma");
    let schemaContent = fs.readFileSync(schemaPath, "utf8");

    // Store original content for potential restoration
    this.originalSchemaContent = schemaContent;

    // Replace binaryTargets line
    const binaryTargetsStr = binaryTargets.map((t) => `"${t}"`).join(", ");
    // No leading spaces: the regex below matches from "binaryTargets" and
    // keeps whatever indentation precedes it, so adding two here grew the
    // line by two spaces on every build (it had reached 130+ columns).
    const newBinaryTargetsLine = `binaryTargets = [${binaryTargetsStr}]`;

    // Match the binaryTargets line (handles various formats)
    const binaryTargetsRegex = /binaryTargets\s*=\s*\[[^\]]*\]/;

    if (binaryTargetsRegex.test(schemaContent)) {
      schemaContent = schemaContent.replace(
        binaryTargetsRegex,
        newBinaryTargetsLine,
      );
    } else {
      // If binaryTargets doesn't exist, add it after the provider line
      schemaContent = schemaContent.replace(
        /(generator\s+client\s*\{[^}]*provider\s*=\s*"[^"]*")/,
        `$1\n  ${newBinaryTargetsLine}`,
      );
    }

    fs.writeFileSync(schemaPath, schemaContent, "utf8");
    this.log(
      `Updated Prisma schema with binaryTargets: [${binaryTargets.join(", ")}]`,
    );
  }

  // Restore original Prisma schema (optional cleanup)
  restorePrismaSchema() {
    if (this.originalSchemaContent) {
      const schemaPath = path.join(this.projectRoot, "prisma", "schema.prisma");
      fs.writeFileSync(schemaPath, this.originalSchemaContent, "utf8");
      this.log("Restored original Prisma schema");
      this.originalSchemaContent = null;
    }
  }

  // Verify platform-specific query engine binaries exist
  verifyPlatformBinaries(clientDir, expectedPlatforms) {
    // Prisma names the engine three different ways, and the Windows one is
    // the odd one out: no "lib" prefix and an underscore, as in
    //   query_engine-windows.dll.node
    // against libquery_engine-darwin-arm64.dylib.node elsewhere. Matching only
    // "query-engine" and "libquery_engine" skipped the Windows engine
    // entirely, so a Windows build reported "Missing binaries for platforms:
    // windows / Found binaries: none" with the .dll.node sitting in that very
    // directory.
    //
    // That stayed a warning only because stale darwin and linux engines
    // happened to be left in the folder. With binaryTargets = ["windows"]
    // producing the Windows engine alone - which is the intent - the list
    // would come back empty and the hard error below would fail the build.
    //
    // The trailing extension test keeps the WASM engine (query_engine_bg.wasm
    // and its .js loader) out of the count. It ships alongside the native
    // engines but is not a platform binary, and letting it satisfy the
    // "engines exist" check would hide the very failure that check is for.
    const engineFiles = fs
      .readdirSync(clientDir)
      .filter((f) => /(lib)?query[-_]engine/i.test(f) && /\.(node|exe)$/i.test(f));

    if (engineFiles.length === 0) {
      this.error(
        "Prisma query engine binaries not found.\n" +
          "This will cause runtime crashes in the packaged app.",
      );
    }

    // Check for platform-specific binaries
    const foundPlatforms = [];
    const missingPlatforms = [];

    for (const platform of expectedPlatforms) {
      // Try multiple matching strategies:
      // 1. Direct match with hyphens (e.g., "darwin-arm64" matches "darwin-arm64")
      // 2. Normalized match without hyphens (e.g., "darwin-arm64" matches "darwinarm64")
      // 3. Partial match for variants (e.g., "darwin" matches "darwin-arm64" or "darwin-x64")
      const platformLower = platform.toLowerCase();
      const platformNormalized = platformLower.replace(/[^a-z0-9]/gi, "");

      const hasBinary = engineFiles.some((f) => {
        const fileLower = f.toLowerCase();
        // Direct match with hyphens
        if (fileLower.includes(platformLower)) {
          return true;
        }
        // Normalized match without hyphens
        if (fileLower.replace(/[^a-z0-9]/gi, "").includes(platformNormalized)) {
          return true;
        }
        // For "darwin" (without arch), also match "darwin-arm64" and "darwin-x64"
        if (platformLower === "darwin" && fileLower.includes("darwin")) {
          return true;
        }
        return false;
      });

      if (hasBinary) {
        foundPlatforms.push(platform);
      } else {
        missingPlatforms.push(platform);
      }
    }

    if (missingPlatforms.length > 0) {
      this.log(
        `⚠️  Warning: Missing binaries for platforms: ${missingPlatforms.join(", ")}`,
      );
      this.log(`   Found binaries: ${foundPlatforms.join(", ") || "none"}`);
      this.log(`   Available files: ${engineFiles.join(", ")}`);
      // Don't error here - Prisma might generate a single binary that works for multiple platforms
      // But log a warning so it's visible
    } else {
      this.log(
        `✅ Platform binaries verified for: ${foundPlatforms.join(", ")}`,
      );
    }

    return engineFiles;
  }

  // Stage 4: Generate Prisma Client
  generatePrisma() {
    this.log("Generating Prisma client...");

    // Get platform-specific binary targets
    const binaryTargets = this.getPrismaBinaryTargets();
    this.log(`Target Prisma binary platforms: ${binaryTargets.join(", ")}`);

    // Update schema with platform-specific binary targets
    this.updatePrismaSchema(binaryTargets);

    try {
      // Generate Prisma client with platform-specific binaries
      this.executeCommand("npx", ["prisma", "generate"]);

      // Ensure Prisma is in standard location (handles pnpm store case)
      // MUST run before verification to copy from pnpm store if needed
      this.preparePrismaForBuild();

      const clientDir = path.join(
        this.projectRoot,
        "node_modules",
        ".prisma",
        "client",
      );

      const clientEntry = path.join(clientDir, "default.js");

      // 1. Verify JS client
      if (!fs.existsSync(clientEntry)) {
        this.error("Prisma client generation failed: default.js not found");
      }

      const stats = fs.statSync(clientEntry);
      if (stats.size === 0) {
        this.error("Prisma client default.js is empty");
      }

      // 2. Verify query engine binaries (with platform-specific checks)
      const engineFiles = this.verifyPlatformBinaries(clientDir, binaryTargets);

      this.log(
        `Prisma client verified: default.js (${stats.size} bytes), ` +
          `engines: ${engineFiles.join(", ")}`,
      );
    } finally {
      // Optionally restore original schema (commented out to preserve changes)
      // Uncomment if you want to restore the original schema after generation
      // this.restorePrismaSchema();
    }
  }

  // Ensure Prisma client is in standard location for electron-builder
  preparePrismaForBuild() {
    this.log("Preparing Prisma client for electron-builder...");

    const prepareScript = path.join(__dirname, "prepare-prisma-for-build.js");
    if (fs.existsSync(prepareScript)) {
      const result = this.spawnPortable("node", [prepareScript], {
        stdio: "inherit",
      });

      if (result.status !== 0) {
        this.error("Failed to prepare Prisma client for build");
      }
    } else {
      this.log(
        "prepare-prisma-for-build.js not found, skipping (may cause issues with pnpm)",
      );
    }
  }

  // Stage 5: Generate Prisma Database Template
  generatePrismaTemplate() {
    this.log("Generating Prisma database template...");

    const templatePath = path.join(
      this.projectRoot,
      "prisma",
      "template.sqlite",
    );
    const generateScriptPath = path.join(
      this.projectRoot,
      "prisma",
      "generate-template.js",
    );

    // Check if generate script exists
    if (!fs.existsSync(generateScriptPath)) {
      this.error(
        `Prisma template generation script not found: ${generateScriptPath}`,
      );
    }

    // Run the template generation script
    this.executeCommand("node", [generateScriptPath]);

    // Verify template was created
    if (!fs.existsSync(templatePath)) {
      this.error(
        `Prisma template database not found after generation: ${templatePath}`,
      );
    }

    const stats = fs.statSync(templatePath);
    if (stats.size === 0) {
      this.error("Prisma template database file is empty");
    }

    this.log(
      `Prisma template database verified: ${templatePath} (${stats.size} bytes)`,
    );
  }

  // Stage 6: Build Next.js
  buildNextJs() {
    this.log("Building Next.js application...");

    // Ensure dev DB has schema so next build (static generation) can query it
    const dbUrl =
      "file:" + path.join(this.projectRoot, "prisma", "db.sqlite").replace(/\\/g, "/");
    this.executeCommand("npx", ["prisma", "db", "push"], {
      env: { ...process.env, DATABASE_URL: dbUrl },
    });

    this.executeCommand("npx", ["next", "build"], {
      env: { ...process.env, NODE_OPTIONS: "--max-old-space-size=4096" },
    });

    const nextPath = path.join(this.projectRoot, ".next");
    if (!fs.existsSync(nextPath)) {
      this.error("Next.js build completed but .next directory not found");
    }

    this.log("Next.js build completed successfully");
  }

  // Stage 7: Clean Dist (always clean to ensure fresh build)
  cleanDist() {
    this.log("Cleaning dist directory...");
    const distPath = path.join(this.projectRoot, "dist");
    if (fs.existsSync(distPath)) {
      fs.rmSync(distPath, { recursive: true, force: true });
      this.log("✅ Dist directory cleaned");
    } else {
      this.log("Dist directory doesn't exist, skipping clean");
    }
  }

  // Verify every compiled route survived packaging
  verifyRoutesInPackage(distPath) {
    const manifestPath = path.join(
      process.cwd(), ".next", "server", "app-paths-manifest.json",
    );
    if (!fs.existsSync(manifestPath)) {
      this.log("No app-paths-manifest.json; skipping route verification");
      return;
    }

    const candidates = [
      path.join(distPath, "win-unpacked", "resources", "app.asar"),
      path.join(distPath, "linux-unpacked", "resources", "app.asar"),
    ];
    for (const dir of fs.existsSync(path.join(distPath, "mac")) ? fs.readdirSync(path.join(distPath, "mac")) : []) {
      if (dir.endsWith(".app")) {
        candidates.push(path.join(distPath, "mac", dir, "Contents", "Resources", "app.asar"));
      }
    }

    const asarPath = candidates.find((c) => fs.existsSync(c));
    if (!asarPath) {
      this.log("No app.asar found; skipping route verification");
      return;
    }

    this.log("Verifying every compiled route is in app.asar...");
    const { verifyRoutesPacked } = require("./verify-routes-packed");
    const { checked, missing } = verifyRoutesPacked(asarPath, manifestPath);
    if (missing.length) {
      for (const line of missing) this.log(`  MISSING: ${line}`);
      this.error(
        `${missing.length} of ${checked} routes did not make it into app.asar. ` +
          "Check the exclusion patterns in package.json build.files.",
      );
    }
    this.log(`✅ All ${checked} routes present in app.asar`);
  }

  // Verify the vendored llama.cpp GGUF converter survived packaging
  //
  // Without it, training finishes and then GGUF export fails with "llama.cpp
  // converter not found" - a failure that only appears at the very end of a run
  // that may have taken hours. It is an extraResources entry, so a typo in the
  // filter or a missing python/vendor directory drops it silently.
  verifyGgufConverterInPackage(distPath) {
    const resourceRoots = [
      path.join(distPath, "win-unpacked", "resources"),
      path.join(distPath, "linux-unpacked", "resources"),
    ];
    const macDist = path.join(distPath, "mac");
    if (fs.existsSync(macDist)) {
      for (const dir of fs.readdirSync(macDist)) {
        if (dir.endsWith(".app")) {
          resourceRoots.push(path.join(macDist, dir, "Contents", "Resources"));
        }
      }
    }

    const root = resourceRoots.find((r) => fs.existsSync(r));
    if (!root) {
      this.log("No packaged resources directory; skipping GGUF converter verification");
      return;
    }

    this.log("Verifying vendored llama.cpp converter is packaged...");
    const vendorDir = path.join(root, "python", "vendor", "llama_cpp");
    const entry = path.join(vendorDir, "convert_hf_to_gguf.py");
    if (!fs.existsSync(entry)) {
      this.error(
        `Vendored GGUF converter missing from the package: ${entry}. ` +
          "Check the python/vendor entry in package.json build.extraResources, " +
          "and run: node scripts/vendor-llama-cpp-converter.mjs",
      );
    }

    // The entry script is a thin wrapper; the architectures live in conversion/.
    // Shipping one without the other fails at import time, not at find time.
    const conversionDir = path.join(vendorDir, "conversion");
    const modules = fs.existsSync(conversionDir)
      ? fs.readdirSync(conversionDir).filter((f) => f.endsWith(".py"))
      : [];
    if (!modules.includes("__init__.py") || modules.length < 50) {
      this.error(
        `Vendored GGUF converter is incomplete: ${conversionDir} has ${modules.length} ` +
          "modules. Re-run: node scripts/vendor-llama-cpp-converter.mjs",
      );
    }

    // gguf-py ships with the converter and takes priority over the installed
    // gguf wheel. Losing it does not fail the run outright - it degrades to the
    // wheel and drops whichever architectures the two versions disagree about,
    // which is the worst kind of missing file.
    const ggufPy = path.join(vendorDir, "gguf-py", "gguf", "constants.py");
    if (!fs.existsSync(ggufPy)) {
      this.error(
        `Vendored gguf-py missing from the package: ${ggufPy}. ` +
          "Re-run: node scripts/vendor-llama-cpp-converter.mjs",
      );
    }
    this.log(`✅ GGUF converter packaged (${modules.length} conversion modules + gguf-py)`);
  }

  // Verify Prisma client exists in packaged app
  verifyPrismaInPackage(distPath) {
    this.log("Verifying Prisma client in packaged app...");

    // Check for macOS app bundle
    const macDistPath = path.join(distPath, "mac");
    let macApps = [];
    if (fs.existsSync(macDistPath)) {
      const macFiles = fs.readdirSync(macDistPath);
      macApps = macFiles
        .filter((f) => f.endsWith(".app"))
        .map((f) => path.join(macDistPath, f));
    }

    // Check for Windows unpacked directory
    const winUnpacked = path.join(distPath, "win-unpacked");
    const winAppPath = path.join(winUnpacked, "resources", "app");

    // Check for Linux AppImage or unpacked
    const linuxUnpacked = path.join(distPath, "linux-unpacked");
    const linuxAppPath = path.join(linuxUnpacked, "resources", "app");

    const checkPaths = [];

    // macOS app bundles
    for (const appPath of macApps) {
      const resourcesApp = path.join(appPath, "Contents", "Resources", "app");
      checkPaths.push({
        platform: "macOS",
        path: resourcesApp,
        appPath: appPath,
        expectedBinaries: ["darwin"],
      });
    }

    // Windows unpacked
    if (fs.existsSync(winUnpacked)) {
      checkPaths.push({
        platform: "Windows",
        path: winAppPath,
        appPath: winUnpacked,
        expectedBinaries: ["windows"],
      });
    }

    // Linux unpacked
    if (fs.existsSync(linuxUnpacked)) {
      checkPaths.push({
        platform: "Linux",
        path: linuxAppPath,
        appPath: linuxUnpacked,
        expectedBinaries: ["debian", "linux"],
      });
    }

    let allVerified = true;
    const missingPaths = [];

    for (const {
      platform,
      path: appResourcesPath,
      expectedBinaries,
    } of checkPaths) {
      if (!fs.existsSync(appResourcesPath)) {
        this.log(
          `⚠️  ${platform}: App resources path not found: ${appResourcesPath}`,
        );
        continue;
      }

      const prismaClientPath = path.join(
        appResourcesPath,
        "node_modules",
        ".prisma",
        "client",
        "default.js",
      );
      const prismaRuntimePath = path.join(
        appResourcesPath,
        "node_modules",
        ".prisma",
        "runtime",
      );
      const prismaClientDir = path.join(
        appResourcesPath,
        "node_modules",
        ".prisma",
        "client",
      );

      const clientExists = fs.existsSync(prismaClientPath);
      const runtimeExists = fs.existsSync(prismaRuntimePath);

      // Check for platform-specific query engine binaries
      let engineFiles = [];
      let hasPlatformBinary = false;
      if (fs.existsSync(prismaClientDir)) {
        // Same naming trap as verifyPlatformBinaries above: the Windows engine
        // is query_engine-windows.dll.node - underscore, no "lib" prefix - so
        // the old two-name test never saw it. This reported "No
        // platform-specific binary found" against a package that contained the
        // .dll.node, on every Windows build.
        engineFiles = fs
          .readdirSync(prismaClientDir)
          .filter(
            (f) =>
              /(lib)?query[-_]engine/i.test(f) && /\.(node|exe)$/i.test(f),
          );

        // Check if any binary matches expected platform
        for (const expected of expectedBinaries) {
          if (
            engineFiles.some((f) =>
              f.toLowerCase().includes(expected.toLowerCase()),
            )
          ) {
            hasPlatformBinary = true;
            break;
          }
        }
      }

      // In newer Prisma versions, runtime is bundled in @prisma/client, not in .prisma/runtime
      // So we only require the client to exist, runtime is optional
      if (clientExists) {
        const stats = fs.statSync(prismaClientPath);
        const binaryInfo =
          engineFiles.length > 0
            ? `, binaries: ${engineFiles.join(", ")}${hasPlatformBinary ? " ✅" : " ⚠️"}`
            : "";
        const runtimeInfo = runtimeExists
          ? " (with runtime)"
          : " (runtime in @prisma/client)";
        this.log(
          `✅ ${platform}: Prisma client verified (${stats.size} bytes${binaryInfo}${runtimeInfo})`,
        );

        if (!hasPlatformBinary && engineFiles.length > 0) {
          this.log(
            `   ⚠️  Warning: No platform-specific binary found. Found: ${engineFiles.join(", ")}`,
          );
        }
      } else {
        allVerified = false;
        missingPaths.push({
          platform,
          clientPath: prismaClientPath,
          runtimePath: prismaRuntimePath,
          clientExists,
          runtimeExists,
        });
        this.log(`❌ ${platform}: Prisma client missing!`);
        this.log(
          `   Client path: ${prismaClientPath} (exists: ${clientExists})`,
        );
        // Only warn about runtime if client exists but runtime doesn't (older Prisma versions)
        if (clientExists && !runtimeExists) {
          this.log(
            `   ⚠️  Runtime path: ${prismaRuntimePath} (missing, but may be in @prisma/client)`,
          );
        }
      }
    }

    if (!allVerified && missingPaths.length > 0) {
      this.error(
        `Prisma client not found in packaged app(s).\n` +
          `This will cause runtime errors. Missing in:\n` +
          missingPaths
            .map(
              (p) =>
                `  ${p.platform}:\n` +
                `    Client: ${p.clientPath} (${p.clientExists ? "exists" : "MISSING"})\n` +
                `    Runtime: ${p.runtimePath} (${p.runtimeExists ? "exists" : "MISSING"})`,
            )
            .join("\n") +
          `\n\nCheck package.json "files" configuration to ensure:\n` +
          `  - "node_modules/.prisma/**/*" is included\n` +
          `  - It appears BEFORE "node_modules/**/*" in the files array`,
      );
    }

    this.log("Prisma client verification complete");
  }

  // Stage 8: Package with Electron Builder
  async packageElectron() {
    this.log("Packaging with electron-builder...");

    // Verify Prisma client exists before electron-builder runs
    const prismaClientPath = path.join(
      this.projectRoot,
      "node_modules",
      ".prisma",
      "client",
      "default.js",
    );
    if (!fs.existsSync(prismaClientPath)) {
      this.error(
        "Prisma client not found before electron-builder. Run: npx prisma generate",
      );
    }

    const stats = fs.statSync(prismaClientPath);
    if (stats.size === 0) {
      this.error("Prisma client file is empty");
    }
    this.log(`Prisma client verified (${stats.size} bytes)`);

    // Verify Prisma template database exists
    const templatePath = path.join(
      this.projectRoot,
      "prisma",
      "template.sqlite",
    );
    if (!fs.existsSync(templatePath)) {
      this.error(
        `Prisma template database not found: ${templatePath}\n` +
          `This file is required for first-run database initialization.\n` +
          `Run: pnpm db:template`,
      );
    }

    const templateStats = fs.statSync(templatePath);
    if (templateStats.size === 0) {
      this.error("Prisma template database file is empty");
    }
    this.log(`Prisma template database verified (${templateStats.size} bytes)`);

    // Build electron-builder arguments
    const args = [];
    if (this.platform === "mac") {
      args.push("--mac");
    } else if (this.platform === "win") {
      args.push("--win");
    } else {
      args.push("--linux");
      // Build for the host architecture only. package.json lists x64 and
      // arm64 so either host can build, but native modules (sharp, the Prisma
      // engine, electron itself) are installed for the machine running pnpm -
      // a cross-arch package would carry the wrong binaries. Build the arm64
      // .deb for DGX Spark ON the Spark (or any arm64 Linux).
      const arch = this.arch || (process.arch === "arm64" ? "arm64" : "x64");
      args.push(`--${arch}`);
    }

    // Windows variant-specific overrides.
    //
    // Opt-in, because renaming the product forks the installation: the app
    // installs to a different directory, gets different shortcuts and a
    // different userData path, so "CudaWeb-CPU" sits alongside an existing
    // "cudaweb" rather than upgrading it, and the artifact stops being the
    // cudawebinstall.exe that ships.
    //
    // The rename also no longer buys anything. It used to signal which Python
    // package set was baked in, but scripts/bootstrap-core.js now picks the
    // cuda or cpu requirements at first run from whether a GPU is actually
    // present, so one build serves both.
    if (this.platform === "win" && this.variantConfig.windows && this.renameForVariant) {
      const packageJsonPath = path.join(this.projectRoot, "package.json");
      const packageJson = JSON.parse(fs.readFileSync(packageJsonPath, "utf8"));
      const version = packageJson.version || "1.0.0";

      if (this.variantConfig.windows.product_name) {
        args.push(
          `--config.productName=${this.variantConfig.windows.product_name}`,
        );
      }

      if (this.variantConfig.windows.artifact_name) {
        const artifactName = this.variantConfig.windows.artifact_name
          .replace("${version}", version)
          .replace("${ext}", "exe");
        args.push(`--config.win.artifactName=${artifactName}`);
      }
    }

    this.log(`Running: electron-builder ${args.join(" ")}`);
    this.executeCommand("npx", ["electron-builder", ...args]);

    // Verify dist directory was created
    const distPath = path.join(this.projectRoot, "dist");
    if (!fs.existsSync(distPath)) {
      this.error("Build completed but dist directory not found");
    }

    // Verify Prisma client was included in the packaged app
    // (electron-builder should have copied it from files array since asar: false)
    this.verifyPrismaInPackage(distPath);

    // Verify every route Next compiled actually got packed.
    //
    // One of the exclusion patterns in build.files matched an application
    // route directory as well as the node_modules test suites it was aimed at,
    // and /api/llm/providers/test was missing from every build - working in
    // development, 404 for every user, with nothing said anywhere. A build
    // that quietly drops a feature should fail.
    this.verifyRoutesInPackage(distPath);

    // Verify GGUF export can actually run in the packaged app.
    this.verifyGgufConverterInPackage(distPath);

    this.log("Electron packaging completed");
  }


  // Main build method
  async build() {
    try {
      this.log("Starting Electron build process...");
      this.log(`Platform: ${this.platform}, Variant: ${this.variant}`);

      // Clean dist directory first to ensure fresh build
      this.cleanDist();

      this.loadConfig();
      this.validateEnvironment();
      this.installDependencies();
      this.generatePrisma();
      this.generatePrismaTemplate();
      this.buildNextJs();
      await this.packageElectron();

      this.log("Build completed successfully");
    } catch (error) {
      this.error(`Build failed: ${error.message}`);
    }
  }
}

// CLI parsing
function printHelp() {
  console.log("Electron Build Script");
  console.log("=====================\n");
  console.log('Usage: node scripts/build-electron.js --platform=<mac|win|linux> [options]\n');
  console.log('Required:');
  console.log('  --platform=<mac|win|linux>   Target platform\n');
  console.log('Options:');
  console.log('  --variant=<cpu|cuda>         Build variant (default: cpu)');
  console.log('  --arch=<x64|arm64>           Linux only; defaults to this machine (build arm64 on DGX Spark)');
  console.log('  --rename-variant             Name the product/artifact after the');
  console.log('                               variant (CudaWeb-CPU-2.0.0.exe) instead');
  console.log('                               of the package.json identity. This forks');
  console.log('                               the install; normally leave it off.');
  console.log(
    "  --clean                      Clean dist directory before build",
  );
  console.log('  --help                       Show this help message\n');
  console.log('Examples:');
  console.log('  node scripts/build-electron.js --platform=mac');
  console.log('  node scripts/build-electron.js --platform=win --variant=cuda --clean');
  console.log("  node scripts/build-electron.js --platform=linux");
}

function parseArgs() {
  const args = process.argv.slice(2);
  const options = {
    platform: null,
    variant: "cpu",
    clean: false,
    renameForVariant: false,
  };

  for (const arg of args) {
    if (arg === '--help' || arg === '-h') {
      printHelp();
      process.exit(0);
    } else if (arg.startsWith('--platform=')) {
      options.platform = arg.split('=')[1];
    } else if (arg.startsWith('--variant=')) {
      options.variant = arg.split("=")[1];
    } else if (arg.startsWith('--arch=')) {
      options.arch = arg.split("=")[1];
    } else if (arg === '--clean') {
      options.clean = true;
    } else if (arg === '--rename-variant') {
      options.renameForVariant = true;
    }
  }

  if (!options.platform) {
    console.error('Error: --platform is required\n');
    printHelp();
    process.exit(1);
  }

  if (!['mac', 'win', 'linux'].includes(options.platform)) {
    console.error(`Error: Invalid platform: ${options.platform}`);
    console.error('Platform must be one of: mac, win, linux');
    process.exit(1);
  }

  if (!['cpu', 'cuda'].includes(options.variant)) {
    console.error(`Error: Invalid variant: ${options.variant}`);
    console.error('Variant must be one of: cpu, cuda');
    process.exit(1);
  }

  return options;
}

// Main execution
if (require.main === module) {
  const options = parseArgs();
  const builder = new BuildScript(options);
  builder.build().catch((error) => {
    console.error("Build failed:", error);
    process.exit(1);
  });
}

module.exports = { BuildScript };
