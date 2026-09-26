const fs = require('fs');
const path = require('path');
const { dialog } = require('electron');
const { updateDatabase } = require("./db-updater");
const { formatPrismaDatabaseUrl } = require("../../lib/utils/path-escaping");

// Lazy-load PrismaClient to ensure module resolution is set up first
function getPrismaClient() {
  // #region agent log
  fetch("http://127.0.0.1:7244/ingest/8c1cb4db-b835-4b80-8745-f534d2b3ec9d", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      location: "electron/modules/database.js:10",
      message: "Runtime: attempting to require @prisma/client",
      data: {
        __dirname,
        appPath: process.resourcesPath || __dirname,
        nodeModulesPath: require("path").join(
          process.resourcesPath || __dirname,
          "node_modules",
        ),
      },
      timestamp: Date.now(),
      sessionId: "debug-session",
      runId: "runtime",
      hypothesisId: "E",
    }),
  }).catch(() => {});
  // #endregion
  try {
    const { PrismaClient } = require("@prisma/client");
    // #region agent log
    fetch("http://127.0.0.1:7244/ingest/8c1cb4db-b835-4b80-8745-f534d2b3ec9d", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        location: "electron/modules/database.js:13",
        message: "Runtime: @prisma/client require succeeded",
        data: {},
        timestamp: Date.now(),
        sessionId: "debug-session",
        runId: "runtime",
        hypothesisId: "E",
      }),
    }).catch(() => {});
    // #endregion
    return PrismaClient;
  } catch (err) {
    // #region agent log
    fetch("http://127.0.0.1:7244/ingest/8c1cb4db-b835-4b80-8745-f534d2b3ec9d", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        location: "electron/modules/database.js:16",
        message: "Runtime: @prisma/client require failed",
        data: { error: err.message, stack: err.stack },
        timestamp: Date.now(),
        sessionId: "debug-session",
        runId: "runtime",
        hypothesisId: "E",
      }),
    }).catch(() => {});
    // #endregion
    throw new Error(
      `Failed to load @prisma/client.\n` +
        `This indicates the Prisma client was not bundled correctly.\n\n` +
        err.message,
    );
  }
}


/**
 * 清除数据库缓存
 * @param {Object} app Electron app 对象
 * @returns {Promise<boolean>} 操作是否成功
 */
async function clearDatabaseCache(app) {
  // 清理local-db目录，保留db.sqlite文件
  const localDbDir = path.join(app.getPath('userData'), 'local-db');
  if (fs.existsSync(localDbDir)) {
    // 读取目录下所有文件
    const files = await fs.promises.readdir(localDbDir);
    // 删除除了db.sqlite之外的所有文件
    for (const file of files) {
      if (file !== 'db.sqlite') {
        const filePath = path.join(localDbDir, file);
        const stat = await fs.promises.stat(filePath);
        if (stat.isFile()) {
          await fs.promises.unlink(filePath);
          global.appLog(`已删除数据库缓存文件: ${filePath}`);
        } else if (stat.isDirectory()) {
          // 如果是目录，可能需要递归删除，根据需求决定
          global.appLog(`跳过目录: ${filePath}`);
        }
      }
    }
  }
  return true;
}

/**
 * 初始化数据库
 * @param {Object} app Electron app 对象
 * @returns {Promise<Object>} 数据库配置信息
 */
async function initializeDatabase(app) {
  try {
    // Get user data path first (always needed for logging)
    const userDataPath = app.getPath("userData");

    // Detect development mode
    const devProjectRoot = path.join(__dirname, "../.."); // From electron/modules to cudaweb-client
    const devPrismaSchema = path.join(
      devProjectRoot,
      "prisma",
      "schema.prisma"
    );
    const isDev =
      fs.existsSync(devPrismaSchema) ||
      process.env.NODE_ENV === "development" ||
      !app.isPackaged;

    let dbFilePath;
    let dataDir;

    // In development mode, always use the project's prisma directory (never userData)
    if (isDev) {
      const devDbPath = path.join(devProjectRoot, "prisma", "db.sqlite");
      dbFilePath = devDbPath;
      dataDir = path.dirname(devDbPath);
      global.appLog(`开发模式: 使用项目数据库 ${dbFilePath}`);
    } else {
      // In production mode, use user data directory
      dataDir = path.join(userDataPath, "local-db");
      dbFilePath = path.join(dataDir, "db.sqlite");
    }

    const dbJSONPath = path.join(dataDir, "db.json");

    // Note: Do NOT write to process.resourcesPath - it's read-only in AppImage
    // All writes must go to app.getPath('userData') which is writable

    // 确保数据目录存在
    if (!fs.existsSync(dataDir)) {
      try {
        fs.mkdirSync(dataDir, { recursive: true });
        console.log(`数据目录已创建: ${dataDir}`);
      } catch (error) {
        if (error.code === "EACCES") {
          throw new Error(
            `Cannot create data directory ${dataDir}: Permission denied. ` +
              `Please check directory permissions or run with appropriate privileges.`
          );
        }
        throw error;
      }
    }

    // 设置数据库连接字符串 (Prisma 格式)
    // Use formatPrismaDatabaseUrl to ensure Windows paths use forward slashes
    const dbConnectionString = formatPrismaDatabaseUrl(dbFilePath);
    process.env.DATABASE_URL = dbConnectionString;

    // 仅在开发环境记录日志
    const logs = {
      userDataPath,
      dataDir,
      dbFilePath,
      dbConnectionString,
      dbExists: fs.existsSync(dbFilePath),
    };
    global.appLog(`数据库配置: ${JSON.stringify(logs)}`);

    // Check if database needs initialization (file doesn't exist OR file exists but has no tables)
    let needsInitialization = !fs.existsSync(dbFilePath);

    if (!needsInitialization && fs.existsSync(dbFilePath)) {
      // Check if database has tables - use simple file size check first
      const stats = fs.statSync(dbFilePath);
      if (stats.size < 100) {
        // Very small file likely means empty database
        global.appLog("数据库文件很小，可能需要初始化...");
        needsInitialization = true;
      } else {
        // Try to check if database has tables using Prisma Client (cross-platform)
        // DATABASE_URL is already set to dbConnectionString above
        const PrismaClient = getPrismaClient();
        const prisma = new PrismaClient();
        try {
          // Try to query a table to see if database is initialized
          await prisma.$queryRaw`SELECT name FROM sqlite_master WHERE type='table' LIMIT 1`;

          // If query succeeds, database has tables
          global.appLog("数据库已包含表，无需初始化");
        } catch (checkError) {
          // If Prisma query fails, database likely needs initialization
          global.appLog(
            `检查数据库表失败: ${checkError.message}，将尝试初始化`
          );

          // Fallback: assume it needs init if file is small
          if (stats.size < 1000) {
            needsInitialization = true;
          }
        } finally {
          // Always disconnect Prisma client
          await prisma.$disconnect();
        }
      }
    }

    if (needsInitialization) {
      global.appLog("数据库需要初始化...");

      try {
        // In development, look in project directory
        // In production, look in app resources
        // __dirname is electron/modules, so go up 2 levels to cudaweb-client root
        // From: cudaweb-client/electron/modules -> cudaweb-client
        // Detect development mode: check if Prisma schema exists at __dirname path
        const devProjectRoot = path.join(__dirname, "../.."); // From electron/modules to cudaweb-client
        const devPrismaSchema = path.join(
          devProjectRoot,
          "prisma",
          "schema.prisma"
        );
        const isDev =
          fs.existsSync(devPrismaSchema) ||
          process.env.NODE_ENV === "development" ||
          !app.isPackaged;

        let projectRoot;
        if (isDev) {
          projectRoot = devProjectRoot;
        } else {
          // In production, try resourcesPath first, fallback to __dirname
          projectRoot = process.resourcesPath || devProjectRoot;
        }
        global.appLog(
          `项目根目录解析 (isDev=${isDev}, schemaExists=${fs.existsSync(
            devPrismaSchema
          )}): ${projectRoot}`
        );

        const resourcePath = path.join(
          projectRoot,
          "prisma",
          "template.sqlite"
        );
        const resourceJSONPath = path.join(projectRoot, "prisma", "sql.json");

        global.appLog(`resourcePath: ${resourcePath}`);

        let dbInitialized = false;

        // Try to copy from template if it exists
        if (resourcePath && fs.existsSync(resourcePath)) {
          fs.copyFileSync(resourcePath, dbFilePath);
          global.appLog(`数据库已从模板初始化: ${dbFilePath}`);
          dbInitialized = true;
        }

        // If template doesn't exist, try to create database using Prisma
        if (!dbInitialized) {
          global.appLog("模板数据库不存在，尝试使用 Prisma 创建数据库...");
          try {
            const { execSync } = require("child_process");
            // __dirname is electron/modules, so go up 2 levels to cudaweb-client root
            // From: cudaweb-client/electron/modules -> cudaweb-client
            // Detect development mode: check if Prisma schema exists at __dirname path
            const devProjectRoot = path.join(__dirname, "../.."); // From electron/modules to cudaweb-client
            const devPrismaSchema = path.join(
              devProjectRoot,
              "prisma",
              "schema.prisma"
            );
            const isDev =
              fs.existsSync(devPrismaSchema) ||
              process.env.NODE_ENV === "development" ||
              !app.isPackaged;

            let projectRoot;
            if (isDev) {
              projectRoot = devProjectRoot;
            } else {
              // In production, try resourcesPath first, fallback to __dirname
              projectRoot = process.resourcesPath || devProjectRoot;
            }

            const prismaSchemaPath = path.join(
              projectRoot,
              "prisma",
              "schema.prisma"
            );
            global.appLog(`Prisma schema 路径: ${prismaSchemaPath}`);
            global.appLog(
              `项目根目录 (isDev=${isDev}, schemaExists=${fs.existsSync(
                devPrismaSchema
              )}): ${projectRoot}`
            );

            if (prismaSchemaPath && fs.existsSync(prismaSchemaPath)) {
              // Set DATABASE_URL for Prisma
              const originalDbUrl = process.env.DATABASE_URL;
              process.env.DATABASE_URL = dbConnectionString;

              try {
                // Run prisma db push to create the database with schema
                const prismaDir = path.dirname(prismaSchemaPath);
                global.appLog(`运行 Prisma db push 在目录: ${prismaDir}`);

                execSync("npx prisma db push --accept-data-loss", {
                  cwd: prismaDir,
                  env: { ...process.env, DATABASE_URL: dbConnectionString },
                  stdio: "pipe",
                  timeout: 30000, // 30 second timeout
                });

                global.appLog(`数据库已通过 Prisma 创建: ${dbFilePath}`);
                dbInitialized = true;

                // Restore original DATABASE_URL if it existed
                if (originalDbUrl) {
                  process.env.DATABASE_URL = originalDbUrl;
                }
              } catch (prismaError) {
                global.appLog(`Prisma 创建数据库失败: ${prismaError.message}`);
                // Restore original DATABASE_URL
                if (originalDbUrl) {
                  process.env.DATABASE_URL = originalDbUrl;
                }
                throw prismaError;
              }
            } else {
              global.appLog("Prisma schema 文件不存在，创建空数据库文件...");
              // Fallback: create empty file (will be initialized when Prisma connects)
              fs.writeFileSync(dbFilePath, "");
              global.appLog(
                `已创建空数据库文件: ${dbFilePath}（将在首次连接时初始化）`
              );
              dbInitialized = true;
            }
          } catch (createError) {
            global.appLog(`创建数据库文件失败: ${createError.message}`);
            // Don't throw - let the app continue, Prisma might handle it on first connection
            global.appLog(
              "警告: 数据库文件创建失败，应用将继续运行，Prisma 将在首次连接时尝试创建"
            );
          }
        }

        // Copy JSON config if it exists
        if (resourceJSONPath && fs.existsSync(resourceJSONPath)) {
          fs.copyFileSync(resourceJSONPath, dbJSONPath);
          global.appLog(`数据库SQL配置已初始化: ${dbJSONPath}`);
        }

        // Verify database was created
        if (!fs.existsSync(dbFilePath)) {
          throw new Error("数据库文件创建失败，请检查文件系统权限");
        }
      } catch (error) {
        console.error("数据库初始化失败:", error);
        dialog.showErrorBox(
          "数据库初始化失败",
          `应用无法初始化数据库，可能需要重新安装。\n错误详情: ${error.message}`
        );
        throw error;
      }
    } else {
      // 数据库文件存在，检查是否需要更新
      global.appLog("检查数据库是否需要更新...");
      try {
        const resourcesPath =
          process.env.NODE_ENV === "development"
            ? path.join(__dirname, "../..")
            : process.resourcesPath;

        const isDev = process.env.NODE_ENV === "development";

        // 更新数据库
        const result = await updateDatabase(
          userDataPath,
          resourcesPath,
          isDev,
          global.appLog
        );

        if (result.updated) {
          global.appLog(`数据库更新成功: ${result.message}`);
          global.appLog(`执行的版本: ${result.executedVersions.join(", ")}`);
        } else {
          global.appLog(`数据库无需更新: ${result.message}`);
        }
      } catch (error) {
        console.error("数据库更新失败:", error);
        global.appLog(`数据库更新失败: ${error.message}`, "error");

        // 非致命错误，只提示但不阻止应用启动
        dialog.showMessageBox({
          type: "warning",
          title: "数据库更新警告",
          message: "数据库更新过程中出现错误，部分功能可能受影响。",
          detail: `错误详情: ${error.message}\n\n您可以继续使用应用，但如果遇到问题，请重新安装应用。`,
          buttons: ["继续"],
        });
      }
    }

    return {
      userDataPath,
      dataDir,
      dbFilePath,
      dbConnectionString,
    };
  } catch (error) {
    console.error('初始化数据库时发生错误:', error);
    throw error;
  }
}

module.exports = {
  clearDatabaseCache,
  initializeDatabase
};
