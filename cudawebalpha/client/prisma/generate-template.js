/**
 * 此脚本用于生成空的模板数据库文件（template.sqlite）
 * 该文件将在应用打包时被包含，并在用户首次启动应用时作为初始数据库
 */

const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const templatePath = path.join(__dirname, 'template.sqlite');
const sqlitePath = path.join(__dirname, 'empty.db.sqlite');

// 如果存在旧的模板文件，先删除
if (fs.existsSync(templatePath)) {
  console.log('删除旧的模板数据库...');
  fs.unlinkSync(templatePath);
}

// 如果存在临时数据库文件，先删除
if (fs.existsSync(sqlitePath)) {
  console.log('删除临时数据库文件...');
  fs.unlinkSync(sqlitePath);
}

// Use temporary schema file instead of modifying production schema
const schemaPath = path.join(__dirname, 'schema.prisma');
const tempSchemaPath = path.join(__dirname, ".schema.temp.prisma");
let tempSchemaCreated = false;

try {
  console.log("设置临时数据库路径...");
  // 设置 DATABASE_URL 环境变量 (must be set before Prisma loads .env)
  // Use absolute path to avoid issues with relative paths
  const absoluteSqlitePath = path.resolve(sqlitePath);
  const databaseUrl = `file:${absoluteSqlitePath}`;

  // Also check if schema default path exists (db.sqlite)
  const defaultDbPath = path.join(__dirname, "db.sqlite");

  console.log("执行 prisma db push 创建新的数据库架构...");
  console.log(`数据库路径: ${absoluteSqlitePath}`);
  console.log(`DATABASE_URL: ${databaseUrl}`);

  // IMPORTANT: Prisma's db push uses the schema file's url field, not DATABASE_URL
  // Create a temporary schema file with env("DATABASE_URL") instead of modifying production schema
  const originalSchemaContent = fs.readFileSync(schemaPath, "utf8");

  // Modify schema to use env("DATABASE_URL") instead of hardcoded path
  const modifiedSchema = originalSchemaContent.replace(
    /url\s*=\s*"file:\.\/db\.sqlite"/,
    'url = env("DATABASE_URL")',
  );

  // Write temporary schema file
  fs.writeFileSync(tempSchemaPath, modifiedSchema, "utf8");
  tempSchemaCreated = true;
  console.log('   Created temporary schema file with env("DATABASE_URL")');

  // 执行 prisma db push 创建数据库架构
  // Use --schema flag to point to temporary schema file
  // Pass DATABASE_URL explicitly to override .env file
  // Use cwd to ensure we're in the right directory
  // Use --skip-generate to speed up (we don't need client generation here)
  execSync(`npx prisma db push --skip-generate --schema=${tempSchemaPath}`, {
    cwd: __dirname,
    stdio: "inherit",
    env: {
      ...process.env,
      DATABASE_URL: databaseUrl,
    },
  });

  // Verify the command succeeded
  console.log("✅ prisma db push completed successfully");

  console.log("检查生成的数据库文件...");

  // Check which file was actually created
  let sourceDbFile = null;
  if (fs.existsSync(sqlitePath)) {
    sourceDbFile = sqlitePath;
    console.log(`✅ 找到数据库文件: ${sqlitePath}`);
  } else if (fs.existsSync(defaultDbPath)) {
    // Prisma might have used the schema default path
    sourceDbFile = defaultDbPath;
    console.log(`⚠️  使用默认路径的数据库文件: ${defaultDbPath}`);
    console.log(`    (Prisma 可能使用了 schema 中的默认路径)`);
  } else {
    // List files in prisma directory to help debug
    console.log("检查 prisma 目录中的文件...");
    const prismaFiles = fs.readdirSync(__dirname);
    const dbFiles = prismaFiles.filter(
      (f) => f.endsWith(".sqlite") || f.endsWith(".db"),
    );
    if (dbFiles.length > 0) {
      console.log(`找到的数据库文件: ${dbFiles.join(", ")}`);
      // Try to use the first .sqlite file found
      const foundDbFile = path.join(
        __dirname,
        dbFiles.find((f) => f.endsWith(".sqlite")) || dbFiles[0],
      );
      if (fs.existsSync(foundDbFile)) {
        sourceDbFile = foundDbFile;
        console.log(`使用找到的数据库文件: ${foundDbFile}`);
      }
    }

    if (!sourceDbFile) {
      throw new Error(
        `数据库文件未找到。期望: ${sqlitePath} 或 ${defaultDbPath}\n` +
          `Prisma 目录中的文件: ${prismaFiles.join(", ")}`,
      );
    }
  }

  console.log("将生成的数据库文件复制为模板...");

  // Verify source file is valid before copying
  const sourceStats = fs.statSync(sourceDbFile);
  if (sourceStats.size === 0) {
    throw new Error(`Source database file is empty: ${sourceDbFile}`);
  }
  console.log(`   Source file size: ${sourceStats.size} bytes`);

  // 复制生成的数据库文件为模板
  fs.copyFileSync(sourceDbFile, templatePath);

  // Verify copy was successful
  if (!fs.existsSync(templatePath)) {
    throw new Error(`Failed to create template file: ${templatePath}`);
  }

  const templateStats = fs.statSync(templatePath);
  if (templateStats.size !== sourceStats.size) {
    throw new Error(
      `Template file size mismatch: expected ${sourceStats.size}, got ${templateStats.size}`,
    );
  }

  console.log(`✅ 模板数据库已成功生成: ${templatePath}`);
  console.log(`   Template file size: ${templateStats.size} bytes`);
} catch (error) {
  console.error("❌ 生成模板数据库失败:", error);
  process.exit(1);
} finally {
  // Clean up temporary schema file
  if (tempSchemaCreated && fs.existsSync(tempSchemaPath)) {
    try {
      fs.unlinkSync(tempSchemaPath);
      console.log("   Temporary schema file removed");
    } catch (cleanupError) {
      console.error(
        "⚠️  Failed to remove temporary schema file:",
        cleanupError,
      );
    }
  }

  // 清理: 删除临时数据库文件
  if (fs.existsSync(sqlitePath)) {
    console.log("清理临时数据库文件...");
    fs.unlinkSync(sqlitePath);
  }
  // Also clean up default db.sqlite if it was created
  const defaultDbPath = path.join(__dirname, "db.sqlite");
  if (fs.existsSync(defaultDbPath) && defaultDbPath !== templatePath) {
    console.log("清理默认数据库文件...");
    fs.unlinkSync(defaultDbPath);
  }
}
