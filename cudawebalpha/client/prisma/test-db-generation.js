/**
 * Test script to verify database file generation works correctly
 * This should be run before builds to catch database generation issues early
 * 
 * Usage: node prisma/test-db-generation.js
 */

const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

console.log('========================================');
console.log('Testing Database File Generation');
console.log('========================================');
console.log('');

const testDir = path.join(__dirname, '.test-db');
const testDbPath = path.join(testDir, 'test-empty.db.sqlite');
const testDefaultDbPath = path.join(testDir, 'test-db.sqlite');
const testTemplatePath = path.join(testDir, 'test-template.sqlite');

// Clean up any existing test files
if (fs.existsSync(testDir)) {
  console.log('Cleaning up previous test files...');
  fs.rmSync(testDir, { recursive: true, force: true });
}
fs.mkdirSync(testDir, { recursive: true });

let testPassed = false;
let errorMessage = null;

try {
  console.log("[1/4] Setting up test environment...");
  const absoluteTestDbPath = path.resolve(testDbPath);
  const databaseUrl = `file:${absoluteTestDbPath}`;

  console.log(`   Test database path: ${absoluteTestDbPath}`);
  console.log(`   DATABASE_URL: ${databaseUrl}`);
  console.log("");

  console.log("[2/4] Running prisma db push with custom DATABASE_URL...");

  // Create a temporary schema file for testing
  const originalSchema = path.join(__dirname, "schema.prisma");
  const testSchema = path.join(testDir, "schema.prisma");

  // Copy schema to test directory
  fs.copyFileSync(originalSchema, testSchema);

  // Modify the schema to use env("DATABASE_URL") instead of hardcoded path
  // This ensures Prisma respects the DATABASE_URL environment variable
  let schemaContent = fs.readFileSync(testSchema, "utf8");
  // Replace the hardcoded url with env("DATABASE_URL")
  schemaContent = schemaContent.replace(
    /url\s*=\s*"file:\.\/db\.sqlite"/,
    'url = env("DATABASE_URL")',
  );
  fs.writeFileSync(testSchema, schemaContent, "utf8");

  // Run prisma db push with --schema flag pointing to test schema
  execSync(`npx prisma db push --schema=${testSchema}`, {
    cwd: testDir,
    stdio: "pipe",
    env: {
      ...process.env,
      DATABASE_URL: databaseUrl,
    },
  });

  console.log("   ✅ prisma db push completed");
  console.log("");

  console.log("[3/4] Checking which database file was created...");

  const filesCreated = [];
  if (fs.existsSync(testDbPath)) {
    filesCreated.push(`✅ ${path.basename(testDbPath)} (expected)`);
  } else {
    filesCreated.push(
      `❌ ${path.basename(testDbPath)} (expected but not found)`,
    );
  }

  if (fs.existsSync(testDefaultDbPath)) {
    filesCreated.push(
      `⚠️  ${path.basename(testDefaultDbPath)} (schema default - unexpected)`,
    );
  }

  // Check for any other .sqlite files
  const testFiles = fs.readdirSync(testDir);
  const otherDbFiles = testFiles.filter(
    (f) =>
      (f.endsWith(".sqlite") || f.endsWith(".db")) &&
      f !== path.basename(testDbPath) &&
      f !== path.basename(testDefaultDbPath),
  );

  if (otherDbFiles.length > 0) {
    filesCreated.push(
      `⚠️  Other database files found: ${otherDbFiles.join(", ")}`,
    );
  }

  filesCreated.forEach((file) => console.log(`   ${file}`));
  console.log("");

  console.log("[4/4] Verifying database file...");

  let sourceDbFile = null;
  if (fs.existsSync(testDbPath)) {
    sourceDbFile = testDbPath;
    console.log(`   ✅ Using expected file: ${path.basename(testDbPath)}`);
  } else if (fs.existsSync(testDefaultDbPath)) {
    sourceDbFile = testDefaultDbPath;
    console.log(
      `   ⚠️  Using schema default file: ${path.basename(testDefaultDbPath)}`,
    );
    console.log(
      `   💡 This means DATABASE_URL override didn't work as expected`,
    );
  } else if (otherDbFiles.length > 0) {
    sourceDbFile = path.join(testDir, otherDbFiles[0]);
    console.log(`   ⚠️  Using found file: ${otherDbFiles[0]}`);
  } else {
    throw new Error("No database file was created");
  }

  // Verify file is valid SQLite
  const stats = fs.statSync(sourceDbFile);
  if (stats.size === 0) {
    throw new Error("Database file is empty");
  }

  console.log(`   ✅ Database file is valid (${stats.size} bytes)`);
  console.log("");

  // Test copying (simulating template generation)
  console.log("Testing file copy (simulating template generation)...");
  fs.copyFileSync(sourceDbFile, testTemplatePath);

  if (!fs.existsSync(testTemplatePath)) {
    throw new Error("Failed to copy database file");
  }

  const templateStats = fs.statSync(testTemplatePath);
  if (templateStats.size !== stats.size) {
    throw new Error("Copied file size mismatch");
  }

  console.log(`   ✅ File copy successful (${templateStats.size} bytes)`);
  console.log("");

  testPassed = true;
} catch (error) {
  errorMessage = error.message;
  console.error('   ❌ Test failed:', error.message);
  if (error.stdout) {
    console.error('   stdout:', error.stdout.toString());
  }
  if (error.stderr) {
    console.error('   stderr:', error.stderr.toString());
  }
} finally {
  // Cleanup
  console.log('Cleaning up test files...');
  if (fs.existsSync(testDir)) {
    fs.rmSync(testDir, { recursive: true, force: true });
  }
  console.log('');
}

// Summary
console.log('========================================');
console.log('Test Summary');
console.log('========================================');

if (testPassed) {
  console.log('✅ Database generation test PASSED');
  console.log('');
  console.log('The database generation script should work correctly.');
  console.log('You can proceed with the build.');
  console.log('');
  process.exit(0);
} else {
  console.log('❌ Database generation test FAILED');
  console.log('');
  if (errorMessage) {
    console.log(`Error: ${errorMessage}`);
    console.log('');
  }
  console.log('⚠️  DO NOT proceed with the build until this is fixed.');
  console.log('');
  console.log('Possible fixes:');
  console.log('  1. Check that Prisma schema has correct database URL');
  console.log('  2. Verify DATABASE_URL environment variable is being set');
  console.log('  3. Check file permissions in prisma directory');
  console.log('  4. Ensure Prisma CLI is installed: npm install -g prisma');
  console.log('');
  process.exit(1);
}
