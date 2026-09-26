const { ipcMain, dialog } = require('electron');
const { checkUpdate, downloadUpdate, installUpdate } = require('./updater');
const {
  spawnTrainingProcess,
  cancelTrainingProcess,
  pauseTrainingProcess,
  isTrainingActive,
  getActiveTrainings,
  spawnGGUFConversionProcess,
  cancelGGUFConversionProcess,
  isGGUFConversionActive
} = require('./training-handler');
const { initializeDatabase } = require('./database');
const { getSystemResources, getGpuUsage } = require('./system-monitor');
const { systemMonitorCache } = require('./system-monitor-cache');
const { escapePathForShell, formatPrismaDatabaseUrl } = require('../../lib/utils/path-escaping');
const { isVenvReady, checkReady } = require('./runtime-manager');
// Download Manager - loaded with try-catch to handle initialization errors
let getDownloadManager, DownloadStatus, ERROR_MESSAGES;
try {
  const downloadManagerModule = require('./download-manager');
  getDownloadManager = downloadManagerModule.getDownloadManager;
  DownloadStatus = downloadManagerModule.DownloadStatus;
  ERROR_MESSAGES = downloadManagerModule.ERROR_MESSAGES;
  console.log('[IPC] Download Manager module loaded successfully');
} catch (error) {
  console.error('[IPC] Failed to load Download Manager module:', error);
  // Provide fallbacks
  getDownloadManager = () => null;
  DownloadStatus = { QUEUED: 'queued', DOWNLOADING: 'downloading', PAUSED: 'paused', COMPLETED: 'completed', FAILED: 'failed', CANCELLED: 'cancelled' };
  ERROR_MESSAGES = { UNKNOWN: { message: 'Download Manager not available', action: 'Please restart the app', code: 'UNKNOWN' } };
}
const path = require('path');
const fs = require('fs');
const os = require('os');
const { exec } = require('child_process');
const { promisify } = require('util');
const execAsync = promisify(exec);

// Legacy: Track active downloads for backward compatibility
// New code should use DownloadManager instead
const activeDownloads = new Map();

/**
 * 设置 IPC 处理程序
 * @param {Object} app Electron app 对象
 * @param {boolean} isDev 是否为开发环境
 * @param {Object} mainWindow Main Electron window
 */
function setupIpcHandlers(app, isDev, mainWindow) {
  // 获取用户数据路径
  ipcMain.on('get-user-data-path', event => {
    event.returnValue = app.getPath('userData');
  });

  // 检查更新
  // --- NVIDIA driver / CUDA capability ---------------------------------
  // Note this reports on the DRIVER, not the CUDA Toolkit: PyTorch's cu129
  // wheels carry their own CUDA runtime, so the toolkit is not required.
  ipcMain.handle('detect-cuda', async () => {
    const { detectCuda } = require('./cuda-check');
    return await detectCuda();
  });

  // Look up + download + launch NVIDIA's installer. Progress is pushed to the
  // renderer on 'driver-download-progress' so a bar can be shown; the file is
  // ~700MB-1GB.
  ipcMain.handle('download-nvidia-driver', async (event) => {
    const { fetchAndRunLatestDriver } = require('./cuda-check');
    try {
      return await fetchAndRunLatestDriver((p) => {
        if (!event.sender.isDestroyed()) {
          event.sender.send('driver-download-progress', p);
        }
      });
    } catch (err) {
      return { error: err.message };
    }
  });

  ipcMain.handle('get-latest-driver-info', async () => {
    const { getLatestDriverInfo } = require('./cuda-check');
    try {
      return await getLatestDriverInfo();
    } catch (err) {
      return { error: err.message };
    }
  });

  ipcMain.handle('open-driver-download', async () => {
    const { openDriverDownload } = require('./cuda-check');
    return await openDriverDownload();
  });

  ipcMain.handle('check-update', async () => {
    return await checkUpdate(isDev);
  });

  // 下载更新
  ipcMain.handle('download-update', async () => {
    return await downloadUpdate();
  });

  // 安装更新
  ipcMain.handle('install-update', () => {
    return installUpdate();
  });

  // Start training
  console.log('[IPC] Registering start-training handler...');
  ipcMain.handle('start-training', async (event, taskId, config) => {
    try {
      console.log('[IPC] start-training handler called with taskId:', taskId);

      if (!mainWindow) {
        console.error('[IPC] Main window not available');
        throw new Error('Main window not available');
      }

      // Ensure database is initialized before getting path
      let dbConfig;
      try {
        dbConfig = await initializeDatabase(app);
      } catch (error) {
        console.error('[IPC] Failed to initialize database:', error);
        throw new Error(`Database initialization failed: ${error.message}`);
      }

      // In dev, initializeDatabase returns project prisma/db.sqlite; in prod, userData (database.js)
      let dbPath = dbConfig.dbFilePath;
      console.log(`[IPC] Database path for training: ${dbPath}`);

      if (!fs.existsSync(dbPath)) {
        throw new Error(`Database not found after initialization: ${dbPath}`);
      }

      // Verify database file is valid (not empty and has tables)
      try {
        const stats = fs.statSync(dbPath);
        let needsInit = stats.size === 0;

        // Check if database has tables using Prisma Client (cross-platform)
        if (!needsInit) {
          // Lazy-load PrismaClient to ensure module resolution is set up
          let PrismaClient;
          try {
            const prismaModule = require("@prisma/client");
            PrismaClient = prismaModule.PrismaClient;
          } catch (err) {
            throw new Error(
              `Failed to load @prisma/client.\n` +
              `This indicates the Prisma client was not bundled correctly.\n\n` +
              err.message
            );
          }
          const originalDbUrl = process.env.DATABASE_URL;
          // Use formatPrismaDatabaseUrl to ensure Windows paths use forward slashes
          process.env.DATABASE_URL = formatPrismaDatabaseUrl(dbPath);
          const prisma = new PrismaClient();

          try {
            // Try to query a table to see if database is initialized
            await prisma.$queryRaw`SELECT name FROM sqlite_master WHERE type='table' LIMIT 1`;

            // If query succeeds, database has tables
            console.log("[IPC] Database has tables, no initialization needed");
          } catch (checkError) {
            // If Prisma query fails, database likely needs initialization
            console.error("[IPC] Failed to check database tables:", checkError);

            // Fallback: check file size
            if (stats.size < 1000) {
              needsInit = true;
            }
          } finally {
            // Always restore DATABASE_URL and disconnect Prisma
            process.env.DATABASE_URL = originalDbUrl;
            await prisma.$disconnect();
          }
        }

        if (needsInit) {
          global.appLog(`警告: 数据库文件存在但无表，尝试使用 Prisma 初始化...`);
          // Try to initialize with Prisma
          const { execSync } = require('child_process');

          // Get correct project root path
          // __dirname is electron/modules, so we need to go up 2 levels to cudaweb-client root
          // From: cudaweb-client/electron/modules -> cudaweb-client
          // Detect development mode: check if Prisma schema exists at __dirname path
          const devProjectRoot = path.join(__dirname, '../..'); // From electron/modules to cudaweb-client
          const devPrismaSchema = path.join(devProjectRoot, 'prisma', 'schema.prisma');
          const isDev = fs.existsSync(devPrismaSchema) || process.env.NODE_ENV === 'development' || !app.isPackaged;

          let projectRoot;
          if (isDev) {
            projectRoot = devProjectRoot;
          } else {
            // In production, try resourcesPath first, fallback to __dirname
            projectRoot = process.resourcesPath || devProjectRoot;
          }

          const prismaSchemaPath = path.join(projectRoot, 'prisma', 'schema.prisma');
          global.appLog(`查找 Prisma schema 在: ${prismaSchemaPath}`);
          global.appLog(`项目根目录: ${projectRoot}`);
          global.appLog(`__dirname: ${__dirname}`);
          global.appLog(`NODE_ENV: ${process.env.NODE_ENV || 'undefined'}`);
          global.appLog(`resourcesPath: ${process.resourcesPath || 'undefined'}`);

          if (fs.existsSync(prismaSchemaPath)) {
            const prismaDir = path.dirname(prismaSchemaPath);
            global.appLog(`运行 Prisma db push 在目录: ${prismaDir}`);
            try {
              execSync('npx prisma db push --accept-data-loss', {
                cwd: prismaDir,
                env: { ...process.env, DATABASE_URL: dbConfig.dbConnectionString },
                stdio: 'pipe',
                timeout: 30000
              });
              global.appLog(`数据库已通过 Prisma 初始化`);
            } catch (prismaError) {
              global.appLog(`Prisma 初始化失败: ${prismaError.message}`);
              // Don't throw - let it continue, the database might still work
            }
          } else {
            global.appLog(`Prisma schema 未找到: ${prismaSchemaPath}`);
            // Don't throw - the database might still be usable
          }
        }
      } catch (verifyError) {
        global.appLog(`数据库验证失败: ${verifyError.message}`);
        // Continue anyway - the training script might handle it
      }

      // Spawn training process
      console.log(`[IPC] About to spawn training process for task ${taskId}`);
      console.log(`[IPC] Database path: ${dbPath}`);
      console.log(`[IPC] Config keys: ${Object.keys(config).join(', ')}`);

      const success = await spawnTrainingProcess(taskId, config, dbPath, mainWindow);

      if (!success) {
        console.error(`[IPC] ❌ spawnTrainingProcess returned false for task ${taskId}`);
        throw new Error('Failed to start training process - spawnTrainingProcess returned false');
      }

      console.log(`[IPC] ✅ Training process spawned successfully for task ${taskId}`);
      return { success: true, taskId };
    } catch (error) {
      console.error(`[IPC] ❌ Failed to start training for task ${taskId}:`, error);
      console.error(`[IPC] Error stack:`, error.stack);
      return { success: false, error: error.message };
    }
  });

  // Cancel training
  // Delete training model files from disk
  ipcMain.handle('delete-training-model', async (event, taskId) => {
    try {
      console.log('[IPC] delete-training-model handler called with taskId:', taskId);

      // Get model directory path
      const userDataDir = app.getPath('userData');
      const modelsDir = path.join(userDataDir, 'models', 'trained', taskId);

      let deletedSize = 0;
      let deleted = false;

      if (fs.existsSync(modelsDir)) {
        // Calculate size before deletion
        const calculateSize = dirPath => {
          let totalSize = 0;
          try {
            const files = fs.readdirSync(dirPath, { withFileTypes: true });
            for (const file of files) {
              const filePath = path.join(dirPath, file.name);
              if (file.isDirectory()) {
                totalSize += calculateSize(filePath);
              } else {
                try {
                  const stats = fs.statSync(filePath);
                  totalSize += stats.size;
                } catch (e) {
                  // Ignore errors for individual files
                }
              }
            }
          } catch (e) {
            // Ignore errors
          }
          return totalSize;
        };

        deletedSize = calculateSize(modelsDir);

        // Delete the directory recursively
        fs.rmSync(modelsDir, { recursive: true, force: true });
        deleted = true;

        console.log(`[IPC] Deleted model files for task ${taskId}: ${(deletedSize / 1024 ** 3).toFixed(2)} GB`);
      } else {
        console.log(`[IPC] Model directory not found for task ${taskId}: ${modelsDir}`);
      }

      return {
        success: true,
        deleted,
        deletedSize,
        deletedSizeGB: deleted ? (deletedSize / 1024 ** 3).toFixed(2) : 0
      };
    } catch (error) {
      console.error(`[IPC] Failed to delete model files for task ${taskId}:`, error);
      return {
        success: false,
        error: error.message || 'Failed to delete model files'
      };
    }
  });

  ipcMain.handle('cancel-training', async (event, taskId) => {
    try {
      const key = String(taskId);
      console.log('[IPC] cancel-training handler called with taskId:', taskId, 'key:', key, '(use key for activeTrainings lookup)');
      const success = cancelTrainingProcess(taskId);
      console.log('[IPC] Cancel training result:', success);
      return { success, taskId };
    } catch (error) {
      console.error('[IPC] Failed to cancel training:', error);
      return { success: false, error: error.message };
    }
  });

  // Pause training
  ipcMain.handle('pause-training', async (event, taskId) => {
    try {
      console.log('[IPC] pause-training handler called with taskId:', taskId);
      const success = pauseTrainingProcess(taskId);
      console.log('[IPC] Pause training result:', success);

      // Update task status to paused (4) via API
      // The Python script will also update status when it receives SIGTERM
      if (success) {
        try {
          const response = await fetch(`http://localhost:${process.env.PORT || 3000}/api/training/${taskId}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'pause' })
          });
          if (!response.ok) {
            console.warn('[IPC] Failed to update task status to paused via API, but pause signal was sent');
          }
        } catch (apiError) {
          console.warn('[IPC] Failed to update task status via API:', apiError);
        }
      }

      return { success, taskId };
    } catch (error) {
      console.error('[IPC] Failed to pause training:', error);
      return { success: false, error: error.message };
    }
  });

  // Get training status
  ipcMain.handle('get-training-status', async (event, taskId) => {
    try {
      const isActive = isTrainingActive(taskId);
      return { isActive, taskId };
    } catch (error) {
      console.error('Failed to get training status:', error);
      return { isActive: false, error: error.message };
    }
  });

  // Get all active trainings
  ipcMain.handle('get-active-trainings', async () => {
    try {
      const activeTaskIds = getActiveTrainings();
      return { taskIds: activeTaskIds };
    } catch (error) {
      console.error('Failed to get active trainings:', error);
      return { taskIds: [] };
    }
  });

  // Convert existing trained model to GGUF
  ipcMain.handle('convert-to-gguf', async (event, taskId, quantization = 'f16') => {
    try {
      console.log('[IPC] ========================================');
      console.log('[IPC] convert-to-gguf handler called');
      console.log('[IPC] Task ID:', taskId);
      console.log('[IPC] Quantization:', quantization);
      console.log('[IPC] Main window available:', !!mainWindow);

      if (!mainWindow) {
        console.error('[IPC] Main window not available');
        throw new Error('Main window not available');
      }

      // Ensure database is initialized
      let dbConfig;
      try {
        console.log('[IPC] Initializing database...');
        dbConfig = await initializeDatabase(app);
        console.log('[IPC] Database initialized:', dbConfig.dbFilePath);
      } catch (error) {
        console.error('[IPC] Failed to initialize database:', error);
        throw new Error(`Database initialization failed: ${error.message}`);
      }

      let dbPath = dbConfig.dbFilePath;
      console.log('[IPC] Database path:', dbPath);

      // Check if conversion is already active
      const isActive = isGGUFConversionActive(taskId);
      console.log('[IPC] Conversion already active:', isActive);
      if (isActive) {
        console.log(`[IPC] GGUF conversion already active for task ${taskId}`);
        return { success: false, error: 'GGUF conversion already in progress' };
      }

      // Spawn conversion process
      console.log(`[IPC] About to spawn GGUF conversion process for task ${taskId}`);
      const success = await spawnGGUFConversionProcess(
        taskId,
        quantization,
        dbPath,
        mainWindow,
      );

      if (!success) {
        console.error(`[IPC] ❌ spawnGGUFConversionProcess returned false for task ${taskId}`);
        throw new Error('Failed to start GGUF conversion process');
      }

      console.log(`[IPC] ✅ GGUF conversion process spawned successfully for task ${taskId}`);
      console.log('[IPC] ========================================');
      return { success: true, taskId };
    } catch (error) {
      console.error(`[IPC] ❌ Failed to start GGUF conversion for task ${taskId}:`, error);
      console.error(`[IPC] Error stack:`, error.stack);
      console.error('[IPC] ========================================');
      return { success: false, error: error.message };
    }
  });

  // Cancel GGUF conversion
  ipcMain.handle('cancel-gguf-conversion', async (event, taskId) => {
    try {
      console.log('[IPC] cancel-gguf-conversion handler called with taskId:', taskId);
      const success = cancelGGUFConversionProcess(taskId);
      console.log('[IPC] Cancel GGUF conversion result:', success);
      return { success, taskId };
    } catch (error) {
      console.error('[IPC] Failed to cancel GGUF conversion:', error);
      return { success: false, error: error.message };
    }
  });

  // Test IPC connection
  ipcMain.handle('test-ipc-connection', async () => {
    console.log('[IPC] test-ipc-connection handler called');
    return {
      success: true,
      message: 'IPC connection is working',
      timestamp: new Date().toISOString(),
      handlers: {
        training: true,
        updater: true,
        database: true
      }
    };
  });

  // Helper function to get temperature info
  async function getTemperatureInfo() {
    try {
      const platform = os.platform();
      let tempInfo = {
        cpu: { available: false, temperature: 0 },
        gpu: { available: false, temperature: 0 }
      };

      if (platform === 'darwin') {
        // macOS - try multiple methods (in order of preference)
        try {
          // Method 1: Try istats (if installed via homebrew: brew install istats)
          // This is the most reliable method that doesn't require sudo
          try {
            const { stdout } = await execAsync('istats cpu temp 2>/dev/null || true', { timeout: 2000 });
            const cpuMatch = stdout.match(/([\d.]+)\s*°C/i);
            if (cpuMatch) {
              tempInfo.cpu = {
                available: true,
                temperature: parseFloat(cpuMatch[1])
              };
            }
          } catch (err) {
            // istats not installed - this is expected if user hasn't installed it
          }

          // Method 2: Try powermetrics (built-in, but requires sudo or special permissions)
          // We try without sudo first, then with sudo if needed
          if (!tempInfo.cpu.available) {
            try {
              // Try without sudo first (may work on some systems)
              const { stdout } = await execAsync(
                'powermetrics --samplers smc -n 1 -i 1000 2>&1 | grep -i "CPU die temperature" || true',
                { timeout: 3000 }
              );
              const cpuMatch = stdout.match(/CPU die temperature[:\s]+([\d.]+)\s*C/i);
              if (cpuMatch) {
                tempInfo.cpu = {
                  available: true,
                  temperature: parseFloat(cpuMatch[1])
                };
              }
            } catch (err) {
              // powermetrics may require sudo or not be available
            }
          }

          // Method 3: Try sensors (if available via homebrew: brew install lm-sensors)
          if (!tempInfo.cpu.available) {
            try {
              const { stdout } = await execAsync('sensors 2>/dev/null | grep -i "CPU" | head -1 || true', {
                timeout: 2000
              });
              const cpuMatch = stdout.match(/([\d.]+)\s*°C/i);
              if (cpuMatch) {
                tempInfo.cpu = {
                  available: true,
                  temperature: parseFloat(cpuMatch[1])
                };
              }
            } catch (err) {
              // sensors not available
            }
          }

          // Try to get GPU temperature (same methods)
          if (!tempInfo.gpu.available) {
            try {
              const { stdout } = await execAsync('istats gpu temp 2>/dev/null || true', { timeout: 2000 });
              const gpuMatch = stdout.match(/([\d.]+)\s*°C/i);
              if (gpuMatch) {
                tempInfo.gpu = {
                  available: true,
                  temperature: parseFloat(gpuMatch[1])
                };
              }
            } catch (err) {
              // GPU temp not available via istats
            }
          }

          if (!tempInfo.gpu.available) {
            try {
              const { stdout } = await execAsync(
                'powermetrics --samplers smc -n 1 -i 1000 2>&1 | grep -i "GPU die temperature" || true',
                { timeout: 3000 }
              );
              const gpuMatch = stdout.match(/GPU die temperature[:\s]+([\d.]+)\s*C/i);
              if (gpuMatch) {
                tempInfo.gpu = {
                  available: true,
                  temperature: parseFloat(gpuMatch[1])
                };
              }
            } catch (err) {
              // GPU temp not available
            }
          }
        } catch (err) {
          console.log('[System Info] Temperature info not available:', err.message);
        }
      } else if (platform === 'linux') {
        // Linux - use sensors command
        try {
          const { stdout } = await execAsync('sensors 2>/dev/null || true', { timeout: 2000 });

          // Try to find CPU temperature
          const cpuMatches = stdout.match(/CPU.*?\+?([\d.]+)°C/gi);
          if (cpuMatches && cpuMatches.length > 0) {
            const temps = cpuMatches.map(m => parseFloat(m.match(/([\d.]+)/)[1]));
            const avgTemp = temps.reduce((a, b) => a + b, 0) / temps.length;
            tempInfo.cpu = {
              available: true,
              temperature: avgTemp
            };
          }

          // Try to get GPU temperature (NVIDIA)
          try {
            const { stdout: gpuOut } = await execAsync(
              'nvidia-smi --query-gpu=temperature.gpu --format=csv,noheader,nounits',
              { timeout: 2000, stdio: ['ignore', 'pipe', 'ignore'] }
            );
            const gpuMatch = gpuOut.match(/(\d+)/);
            if (gpuMatch) {
              tempInfo.gpu = {
                available: true,
                temperature: parseFloat(gpuMatch[1])
              };
            }
          } catch (err) {
            // GPU temp not available
          }
        } catch (err) {
          console.log('[System Info] Temperature info not available:', err.message);
        }
      } else if (platform === 'win32') {
        // Windows - try WMI
        try {
          // CPU temperature via WMI (may not work on all systems)
          const { stdout } = await execAsync(
            'wmic /namespace:\\\\root\\wmi PATH MSAcpi_ThermalZoneTemperature get CurrentTemperature 2>nul || true',
            { timeout: 2000 }
          );
          const tempMatch = stdout.match(/(\d+)/);
          if (tempMatch) {
            // WMI returns temperature in tenths of Kelvin, convert to Celsius
            const tempKelvin = parseInt(tempMatch[1]) / 10;
            const tempCelsius = tempKelvin - 273.15;
            if (tempCelsius > 0 && tempCelsius < 150) {
              // Sanity check
              tempInfo.cpu = {
                available: true,
                temperature: tempCelsius
              };
            }
          }
        } catch (err) {
          console.log('[System Info] Temperature info not available on Windows:', err.message);
        }
      }

      return tempInfo;
    } catch (error) {
      console.log('[System Info] Error getting temperature info:', error.message);
      return {
        cpu: { available: false, temperature: 0 },
        gpu: { available: false, temperature: 0 }
      };
    }
  }

  // Helper function to get GPU info
  // GPU info for the system-info IPC payload.
  //
  // This used to carry its own 160-line platform ladder (Apple/MPS via
  // system_profiler, then nvidia-smi, then wmic). That duplicated
  // system-monitor.js and drifted from it. One CUDA-aware implementation now
  // lives there; this shapes it into the flatter payload the renderer expects.
  async function getGpuInfo() {
    try {
      const gpu = await getGpuUsage();
      if (!gpu) {
        return { available: false, usage: 0, used: 0, total: 0 };
      }
      return {
        available: true,
        usage: gpu.utilization,
        used: gpu.memoryUsed,
        total: gpu.memoryTotal,
        type: gpu.type,
        name: gpu.name,
        deviceCount: gpu.deviceCount,
        devices: gpu.devices
      };
    } catch (error) {
      console.log('[System Info] Error getting GPU info:', error.message);
      return { available: false, usage: 0, used: 0, total: 0 };
    }
  }

  // CPU usage calculation - sample CPU times over a short interval
  let previousCpuTimes = null;
  let lastCpuUsage = 0;

  function calculateCpuUsage() {
    const cpus = os.cpus();

    // Get current CPU times
    const currentTimes = cpus.map(cpu => ({
      user: cpu.times.user,
      nice: cpu.times.nice,
      sys: cpu.times.sys,
      idle: cpu.times.idle,
      irq: cpu.times.irq
    }));

    if (!previousCpuTimes) {
      // First call - just store current times and return last known value (or 0)
      previousCpuTimes = currentTimes;
      return lastCpuUsage;
    }

    // Calculate difference
    let totalIdle = 0;
    let totalTick = 0;

    for (let i = 0; i < cpus.length; i++) {
      const prev = previousCpuTimes[i];
      const curr = currentTimes[i];

      const idle = curr.idle - prev.idle;
      const user = curr.user - prev.user;
      const nice = curr.nice - prev.nice;
      const sys = curr.sys - prev.sys;
      const irq = curr.irq - prev.irq;

      const total = idle + user + nice + sys + irq;
      totalIdle += idle;
      totalTick += total;
    }

    // Update previous times
    previousCpuTimes = currentTimes;

    if (totalTick === 0) {
      return lastCpuUsage;
    }

    const idlePercent = (totalIdle / totalTick) * 100;
    const usage = 100 - idlePercent;
    lastCpuUsage = Math.min(100, Math.max(0, usage));

    return lastCpuUsage;
  }

  // Get accurate memory stats for macOS (matches Activity Monitor)
  async function getMacOSMemoryStats() {
    try {
      // Use vm_stat to get accurate memory stats on macOS
      const { stdout } = await execAsync('vm_stat');
      const totalMemory = os.totalmem();

      // Parse vm_stat output - handle different formats
      const lines = stdout.split('\n');
      const stats = {};

      lines.forEach(line => {
        // Match patterns like "Pages free:                         1234567."
        const match = line.match(/([^:]+):\s+(\d+)/);
        if (match) {
          const key = match[1].trim().replace(/\s+/g, ' ');
          const value = parseInt(match[2]);
          stats[key] = value;
        }
      });

      // macOS page size is typically 4096 bytes
      const pageSize = 4096;

      // Extract values (handle different key formats)
      const freePages = stats['Pages free'] || stats['Pages free:'] || 0;
      const inactivePages = stats['Pages inactive'] || stats['Pages inactive:'] || 0;
      const wiredPages = stats['Pages wired down'] || stats['Pages wired down:'] || 0;
      const compressedPages = stats['Pages stored in compressor'] || stats['Pages stored in compressor:'] || 0;
      const speculativePages = stats['Pages speculative'] || stats['Pages speculative:'] || 0;

      // Convert to bytes
      const freeBytes = freePages * pageSize;
      const inactiveBytes = inactivePages * pageSize;
      const wiredBytes = wiredPages * pageSize;
      const compressedBytes = compressedPages * pageSize;
      const speculativeBytes = speculativePages * pageSize;

      // Activity Monitor shows:
      // - Memory Used = Total - (Free + Inactive)
      // - This matches what users see in Activity Monitor
      const availableMemory = freeBytes + inactiveBytes;
      const usedMemory = totalMemory - availableMemory;
      const usage = (usedMemory / totalMemory) * 100;

      return {
        total: totalMemory,
        free: availableMemory, // Free + Inactive (what can be reclaimed)
        used: usedMemory, // What Activity Monitor shows as "Memory Used"
        usage: Math.min(100, Math.max(0, usage)),
        wired: wiredBytes,
        compressed: compressedBytes,
        cached: inactiveBytes // Cached files (inactive pages)
      };
    } catch (err) {
      console.log('[System Info] Failed to get macOS memory stats, using fallback:', err.message);
      // Fallback to basic calculation
      const totalMemory = os.totalmem();
      const freeMemory = os.freemem();
      const usedMemory = totalMemory - freeMemory;
      return {
        total: totalMemory,
        free: freeMemory,
        used: usedMemory,
        usage: (usedMemory / totalMemory) * 100
      };
    }
  }

  // Get system information (with caching for performance)
  console.log('[IPC] Registering get-system-info handler...');
  ipcMain.handle('get-system-info', async () => {
    console.log('[IPC] get-system-info handler called (using cache)');
    // Use cached data (5s TTL) instead of fetching every time
    return await systemMonitorCache.getSystemInfo();
  });

  // Show file dialog for selecting dataset files
  console.log('[IPC] Registering show-dataset-file-dialog handler...');
  ipcMain.handle('show-dataset-file-dialog', async event => {
    try {
      console.log('[IPC] show-dataset-file-dialog handler called');
      // Use event.sender.getOwnerBrowserWindow() or mainWindow as fallback
      const browserWindow = mainWindow || (event.sender ? event.sender.getOwnerBrowserWindow() : null);

      if (!browserWindow) {
        throw new Error('No browser window available for file dialog');
      }

      const result = await dialog.showOpenDialog(browserWindow, {
        title: 'Select Dataset File',
        filters: [
          { name: 'Dataset Files', extensions: ['json', 'jsonl', 'csv', 'arrow'] },
          { name: 'JSON', extensions: ['json'] },
          { name: 'JSONL', extensions: ['jsonl'] },
          { name: 'CSV', extensions: ['csv'] },
          { name: 'Arrow', extensions: ['arrow'] },
          { name: 'All Files', extensions: ['*'] }
        ],
        properties: ['openFile'] // Single file selection only
      });

      if (result.canceled) {
        return { success: false, canceled: true };
      }

      console.log('[IPC] File dialog result:', result.filePaths);
      return {
        success: true,
        filePaths: result.filePaths
      };
    } catch (error) {
      console.error('[IPC] Failed to show file dialog:', error);
      return {
        success: false,
        error: error.message
      };
    }
  });
  console.log('[IPC] show-dataset-file-dialog handler registered');

  ipcMain.handle('show-model-folder-dialog', async event => {
    try {
      const browserWindow = mainWindow || (event.sender ? event.sender.getOwnerBrowserWindow() : null);
      if (!browserWindow) return { success: false, canceled: true };

      const result = await dialog.showOpenDialog(browserWindow, {
        title: 'Select Model Folder',
        properties: ['openDirectory']
      });

      if (result.canceled || !result.filePaths?.length) {
        return { success: false, canceled: true };
      }
      return { success: true, folderPath: result.filePaths[0] };
    } catch (error) {
      console.error('[IPC] show-model-folder-dialog:', error);
      return { success: false, error: error.message };
    }
  });

  // Get system resources (with caching for performance)
  ipcMain.handle('get-system-resources', async () => {
    console.log('[IPC] get-system-resources handler called (using cache)');
    // Use cached data (3s TTL) instead of fetching every time
    return await systemMonitorCache.getSystemResources();
  });
  console.log('[IPC] get-system-resources handler registered');

  // Subscribe to system info updates (for event-driven updates)
  ipcMain.handle('subscribe-system-info', async () => {
    systemMonitorCache.subscribe('systemInfo');
    return { success: true };
  });

  // Unsubscribe from system info updates
  ipcMain.handle('unsubscribe-system-info', async () => {
    systemMonitorCache.unsubscribe('systemInfo');
    return { success: true };
  });

  // Subscribe to system resources updates (for event-driven updates)
  ipcMain.handle('subscribe-system-resources', async () => {
    systemMonitorCache.subscribe('systemResources');
    return { success: true };
  });

  // Unsubscribe from system resources updates
  ipcMain.handle('unsubscribe-system-resources', async () => {
    systemMonitorCache.unsubscribe('systemResources');
    return { success: true };
  });

  // Get cache statistics (for debugging)
  ipcMain.handle('get-cache-stats', async () => {
    return { success: true, stats: systemMonitorCache.getStats() };
  });

  // Start automatic polling and event broadcasting
  console.log('[IPC] Starting system monitor polling...');
  systemMonitorCache.startPolling(mainWindow);

  // Read training artifact file (metrics history, log, etc.)
  ipcMain.handle('read-training-artifact', async (event, filePath) => {
    try {
      const fs = require('fs');
      const path = require('path');

      // Validate path to prevent directory traversal
      const normalizedPath = path.normalize(filePath);
      if (normalizedPath.includes('..')) {
        throw new Error('Invalid file path');
      }

      if (!fs.existsSync(normalizedPath)) {
        return { success: false, error: 'File not found' };
      }

      const content = fs.readFileSync(normalizedPath, 'utf8');
      return { success: true, content };
    } catch (error) {
      console.error('[IPC] Failed to read training artifact:', error);
      return { success: false, error: error.message };
    }
  });
  console.log('[IPC] read-training-artifact handler registered');

  // Read dataset file for field mapping preview
  ipcMain.handle('read-dataset-file', async (event, filePath) => {
    try {
      const fs = require('fs');
      const path = require('path');

      // Validate path to prevent directory traversal
      const normalizedPath = path.normalize(filePath);
      if (normalizedPath.includes('..')) {
        throw new Error('Invalid file path');
      }

      if (!fs.existsSync(normalizedPath)) {
        return { success: false, error: 'File not found' };
      }

      const content = fs.readFileSync(normalizedPath, 'utf8');
      return { success: true, content };
    } catch (error) {
      console.error('[IPC] Failed to read dataset file:', error);
      return { success: false, error: error.message };
    }
  });
  console.log('[IPC] read-dataset-file handler registered');

  // Download Hugging Face model using Python
  // Models are stored in: {user_data_dir}/models/downloaded/{org}/{model_name}/
  // - macOS: ~/Library/Application Support/cudaweb/models/downloaded/
  // - Linux: ~/.local/share/cudaweb/models/downloaded/
  // - Windows: %APPDATA%\cudaweb\models\downloaded\
  ipcMain.handle('download-hf-model', async (event, modelId, localDir = null) => {
    try {
      const path = require('path');
      const { findPythonExecutable } = require('./training-utils');

      // Get the download script path - now in client's python/services directory
      // In production, use process.resourcesPath; in dev, use __dirname
      let scriptPath;
      if (app.isPackaged && process.resourcesPath) {
        // Production: Python scripts are in extraResources
        scriptPath = path.join(process.resourcesPath, 'python/services/download_hf_model.py');
      } else {
        // Development: Use relative path from __dirname
        scriptPath = path.resolve(__dirname, '../../python/services/download_hf_model.py');
      }

      // Determine Python command - use runtime venv only
      // Runtime venv is created by bootstrap.sh in platform-specific location
      const { getRuntimePythonPath, isVenvReady } = require('./runtime-manager');
      
      const isProduction = app.isPackaged && process.resourcesPath;
      console.log(`[IPC] Checking for Python executable (Model Download)...`);
      console.log(`[IPC] Mode: ${isProduction ? 'PRODUCTION' : 'DEVELOPMENT'}`);

      // Check runtime Python first - use directly when available
      const { validatePythonVersion } = require('./training-utils');
      let pythonInfo;
      // isVenvReady() returns {ready, timedOut} rather than a boolean, so it
      // must be destructured - an object is always truthy, and testing it
      // directly took this branch even when the runtime was not ready.
      if ((await isVenvReady()).ready) {
        const runtimePythonPath = getRuntimePythonPath();
        if (runtimePythonPath && fs.existsSync(runtimePythonPath)) {
          // Directly use the runtime Python path - validate it but don't let it fall back
          const versionCheck = validatePythonVersion(runtimePythonPath);
          if (versionCheck.valid) {
            pythonInfo = {
              cmd: runtimePythonPath,
              source: 'runtime',
              version: versionCheck.version,
              error: null,
              bundledVenvAttempted: false
            };
            console.log(`[IPC] Using runtime Python: ${pythonInfo.cmd}`);
          } else {
            console.warn(`[IPC] Runtime Python found but version check failed: ${versionCheck.error}`);
          }
        }
      }
      
      // Fallback to system Python if runtime not ready
      if (!pythonInfo || !pythonInfo.cmd || pythonInfo.error) {
        console.log(`[IPC] Runtime Python not available, checking system Python...`);
        pythonInfo = findPythonExecutable(null, null, {
          isProduction,
          context: 'Model Download'
        });
      }
      
      if (!pythonInfo.cmd || pythonInfo.error) {
        const errorMsg = pythonInfo.error || 'Python not found. Please install Python to download models.';
        console.error(`[IPC] Python detection failed: ${errorMsg}`);
        throw new Error(errorMsg);
      }
      const pythonCmd = pythonInfo.cmd;

      console.log(`[IPC] ✅ Using Python ${pythonInfo.version} (${pythonInfo.source}): ${pythonCmd}`);

      // Ensure we have an absolute path
      if (!path.isAbsolute(scriptPath)) {
        throw new Error(`Script path must be absolute: ${scriptPath}`);
      }

      // Check if script exists (fs is required at top of file)
      if (!fs.existsSync(scriptPath)) {
        throw new Error(`Download script not found at: ${scriptPath}. Please ensure the script is included in the build.`);
      }

      // Compute targetDir before spawn so we pass it to Python and use the same path for size tracking (app from setupIpcHandlers)
      const modelsDir = path.join(app.getPath('userData'), 'models', 'downloaded');
      const parts = modelId.split('/');
      const targetDir = localDir || (parts.length === 2
        ? path.join(modelsDir, parts[0], parts[1])
        : path.join(modelsDir, modelId.replace('/', '_')));

      // Build command: script, modelId, targetDir (Python uses argv[2] as local_dir)
      const args = [scriptPath, modelId, targetDir];

      console.log(`[IPC] Downloading HF model: ${modelId} with Python: ${pythonCmd}`);
      console.log(`[IPC] Script path: ${scriptPath}`);
      console.log(`[IPC] Command: ${pythonCmd} ${args.join(' ')}`);
      if (!localDir) {
        console.log(`[IPC] Model will be saved to application data directory: models/downloaded/{org}/{model_name}/`);
      }

      // Execute Python script with cross-platform process spawning
      const { spawnProcess } = require('../../lib/utils/process-utils');

      return new Promise((resolve, reject) => {
        // Use script directory as working directory to handle paths with spaces correctly
        const scriptDir = path.dirname(scriptPath);
        // PYTHONUNBUFFERED=1 so stderr (tqdm progress) is flushed immediately; otherwise progress stays at 0%
        const pythonProcess = spawnProcess(pythonCmd, args, {
          cwd: scriptDir,
          stdio: ['pipe', 'pipe', 'pipe'],
          env: { ...process.env, PYTHONUNBUFFERED: '1' }
        });

        // Track this download (targetDir same path we passed to Python)
        const downloadInfo = {
          process: pythonProcess,
          progress: null,
          startTime: Date.now(),
          targetDir: targetDir,
          lastProgressUpdate: Date.now(),
          lastPercentage: 0
        };
        activeDownloads.set(modelId, downloadInfo);

        // Timeout detection: if no progress update for 90 seconds, consider stuck (single large file can take minutes without a new tqdm line)
        const progressTimeout = setInterval(() => {
          const info = activeDownloads.get(modelId);
          if (!info) {
            clearInterval(progressTimeout);
            return;
          }

          const timeSinceLastUpdate = Date.now() - info.lastProgressUpdate;
          const timeSinceStart = Date.now() - info.startTime;

          if (timeSinceLastUpdate > 90 * 1000 && timeSinceStart > 30 * 1000) {
            console.warn(`[IPC] Download ${modelId} appears stuck - no progress for ${Math.round(timeSinceLastUpdate / 1000)}s`);
            
            // Send a warning progress update
            if (mainWindow && !mainWindow.isDestroyed() && info.progress) {
              const stuckProgress = {
                ...info.progress,
                message: `Download may be stuck - no progress for ${Math.round(timeSinceLastUpdate / 1000)}s`,
                isStuck: true,
                timestamp: Date.now() // Update timestamp so UI can calculate timeSinceLastUpdate
              };
              mainWindow.webContents.send('hf-download-progress', {
                modelId,
                progress: stuckProgress
              });
            }
          }
        }, 10000); // Check every 10 seconds

        // Clear timeout on process close
        pythonProcess.on('close', () => {
          clearInterval(progressTimeout);
        });

        let stdout = '';
        let stderr = '';
        // Buffer stderr so we catch progress when tqdm overwrites the same line with \r (no newlines)
        let stderrProgressBuffer = '';
        const tqdmProgressRegex = /(\d+)%\s*\|\s*[^\|]+\s*\|\s*(\d+)\/(\d+)\s+\[([^\]]+)\]/g;

        pythonProcess.stdout.on('data', data => {
          const output = data.toString();
          stdout += output;
          console.log(`[HF Download] ${output.trim()}`);
        });

        pythonProcess.stderr.on('data', data => {
          const output = data.toString();
          stderr += output;
          console.log(`[HF Download] ${output.trim()}`);

          stderrProgressBuffer += output;
          // Keep buffer bounded (tqdm lines are ~80 chars)
          if (stderrProgressBuffer.length > 4096) {
            stderrProgressBuffer = stderrProgressBuffer.slice(-2048);
          }
          // Take the last match in the buffer (most recent progress; tqdm uses \r to overwrite so no \n)
          let progressMatch = null;
          let m;
          tqdmProgressRegex.lastIndex = 0;
          while ((m = tqdmProgressRegex.exec(stderrProgressBuffer)) !== null) {
            progressMatch = m;
          }

          if (progressMatch) {
              const percentage = parseInt(progressMatch[1], 10);
              const currentFile = parseInt(progressMatch[2], 10);
              const totalFilesFromBar = parseInt(progressMatch[3], 10);
              const timeInfo = progressMatch[4];
              const totalFiles = totalFilesFromBar;

              // Extract elapsed and remaining time
              // Format: "00:02<00:28" or "00:00<?"
              let elapsedSeconds = null;
              let remainingSeconds = null;

              const timeMatch = timeInfo.match(/(\d+):(\d+)(?:<(\d+):(\d+))?/);
              if (timeMatch) {
                elapsedSeconds = parseInt(timeMatch[1], 10) * 60 + parseInt(timeMatch[2], 10);
                if (timeMatch[3] && timeMatch[4]) {
                  remainingSeconds = parseInt(timeMatch[3], 10) * 60 + parseInt(timeMatch[4], 10);
                }
              }

              // Update last progress time
              const currentDownloadInfo = activeDownloads.get(modelId);
              if (currentDownloadInfo) {
                currentDownloadInfo.lastProgressUpdate = Date.now();
                // Track if percentage actually increased
                if (percentage > currentDownloadInfo.lastPercentage) {
                  currentDownloadInfo.lastPercentage = percentage;
                }
              }

              // Calculate downloaded size and total size
              let downloadedSize = null; // Use null to indicate "not available" vs 0 which means "0 bytes"
              let totalSize = null;
              let remainingSize = null;

              const downloadInfo = activeDownloads.get(modelId);
              if (downloadInfo && downloadInfo.targetDir) {
                try {
                  // Check if directory exists (might not exist at start)
                  if (fs.existsSync(downloadInfo.targetDir)) {
                    // Calculate downloaded size from actual files (include .cache for in-progress bytes)
                    const calculateDirSize = dirPath => {
                      let total = 0;
                      try {
                        const files = fs.readdirSync(dirPath, { withFileTypes: true });
                        for (const file of files) {
                          const filePath = path.join(dirPath, file.name);
                          // Skip only . and .. to include .cache and all downloaded bytes
                          if (file.name === '.' || file.name === '..') {
                            continue;
                          }
                          if (file.isDirectory()) {
                            total += calculateDirSize(filePath);
                          } else if (file.isFile()) {
                            try {
                              const stats = fs.statSync(filePath);
                              total += stats.size;
                            } catch (e) {
                              // Skip files we can't stat
                            }
                          }
                        }
                      } catch (e) {
                        // Skip directories we can't read
                      }
                      return total;
                    };

                    downloadedSize = calculateDirSize(downloadInfo.targetDir);

                    // Estimate total size based on percentage
                    if (percentage > 0 && downloadedSize > 0) {
                      totalSize = Math.round((downloadedSize / percentage) * 100);
                      remainingSize = Math.max(0, totalSize - downloadedSize);
                    }
                  }
                } catch (error) {
                  console.warn(`[IPC] Failed to calculate download size: ${error.message}`);
                }
              }

              // Calculate download speed
              let downloadSpeed = null;
              if (downloadedSize > 0 && elapsedSeconds !== null && elapsedSeconds > 0) {
                downloadSpeed = downloadedSize / elapsedSeconds;
              }

              // Update progress in activeDownloads Map
              const progressData = {
                percentage,
                currentFile,
                totalFiles,
                elapsedSeconds,
                remainingSeconds,
                downloadedSize,
                totalSize,
                remainingSize,
                downloadSpeed,
                message: `Downloading ${currentFile}/${totalFiles} files (${percentage}%)`,
                timestamp: Date.now()
              };

              if (downloadInfo) {
                downloadInfo.progress = progressData;
                activeDownloads.set(modelId, downloadInfo);
              }

              // Send progress event to frontend
              if (mainWindow && !mainWindow.isDestroyed()) {
                console.log(`[IPC] Sending progress for ${modelId}:`, progressData);
                mainWindow.webContents.send('hf-download-progress', {
                  modelId,
                  progress: progressData
                });
              } else {
                console.warn(`[IPC] Cannot send progress: mainWindow is ${mainWindow ? 'destroyed' : 'null'}`);
              }
          }
        });

        pythonProcess.on('close', code => {
          // Remove from activeDownloads when complete
          activeDownloads.delete(modelId);

          if (code === 0) {
            try {
              // Try to parse JSON from stdout
              const result = JSON.parse(stdout.trim() || '{}');
              resolve(result);
            } catch (parseError) {
              // If no JSON, check if download was successful based on stderr
              if (stderr.includes('downloaded successfully') || stderr.includes('Model downloaded')) {
                // Extract path from stderr
                const pathMatch = stderr.match(/Target directory: (.+)/);
                resolve({
                  success: true,
                  model_id: modelId,
                  local_path: pathMatch ? pathMatch[1] : null
                });
              } else {
                resolve({
                  success: false,
                  error: 'Download completed but could not parse result',
                  stdout,
                  stderr
                });
              }
            }
          } else {
            reject(new Error(`Python script exited with code ${code}. ${stderr}`));
          }
        });

        pythonProcess.on('error', error => {
          // Remove from activeDownloads on error
          activeDownloads.delete(modelId);
          reject(new Error(`Failed to start Python process: ${error.message}`));
        });
      });
    } catch (error) {
      console.error('[IPC] Failed to download HF model:', error);
      return {
        success: false,
        error: error.message
      };
    }
  });
  console.log('[IPC] download-hf-model handler registered');

  // Get active downloads
  ipcMain.handle('get-active-downloads', async () => {
    try {
      const activeModelIds = Array.from(activeDownloads.keys());
      const downloads = activeModelIds.map(modelId => {
        const downloadInfo = activeDownloads.get(modelId);
        return {
          modelId,
          progress: downloadInfo.progress,
          startTime: downloadInfo.startTime
        };
      });
      return { success: true, downloads };
    } catch (error) {
      console.error('[IPC] Failed to get active downloads:', error);
      return { success: false, error: error.message, downloads: [] };
    }
  });
  console.log('[IPC] get-active-downloads handler registered');

  // Check if a model is already downloaded
  ipcMain.handle('check-model-downloaded', async (event, modelId) => {
    try {
      const { app } = require('electron');
      const userDataDir = app.getPath('userData');
      const modelsDir = path.join(userDataDir, 'models', 'downloaded');

      // Parse modelId: "org/model-name" -> "org/model-name"
      const parts = modelId.split('/');
      let modelPath;
      if (parts.length === 2) {
        modelPath = path.join(modelsDir, parts[0], parts[1]);
      } else {
        modelPath = path.join(modelsDir, modelId.replace('/', '_'));
      }

      if (!fs.existsSync(modelPath)) {
        return { success: true, downloaded: false };
      }

      // Check if model is complete (similar to isCompleteModel in local-huggingface route)
      try {
        const files = fs.readdirSync(modelPath);

        // Check for incomplete download indicators
        const hasTempFiles = files.some(
          f => f.endsWith('.tmp') || f.endsWith('.incomplete') || f.endsWith('.part') || f.includes('.tmp.')
        );

        if (hasTempFiles) {
          return { success: true, downloaded: false, incomplete: true };
        }

        // Check for model weight files
        const modelFiles = files.filter(file => {
          const lowerFile = file.toLowerCase();
          return (
            file === 'pytorch_model.bin' ||
            file === 'model.safetensors' ||
            file.startsWith('pytorch_model') ||
            file.startsWith('model-') ||
            lowerFile.endsWith('.safetensors') ||
            lowerFile.endsWith('.bin')
          );
        });

        if (modelFiles.length === 0) {
          return { success: true, downloaded: false };
        }

        // Verify model files are not empty
        for (const file of modelFiles) {
          const filePath = path.join(modelPath, file);
          try {
            const stats = fs.statSync(filePath);
            if (stats.size < 1024 * 1024 && !file.includes('index')) {
              return { success: true, downloaded: false };
            }
          } catch (e) {
            return { success: true, downloaded: false };
          }
        }

        // Check for sharded models
        const hasIndexFile = files.some(
          f => f === 'model.safetensors.index.json' || f === 'pytorch_model.bin.index.json'
        );

        if (hasIndexFile) {
          try {
            const indexFile = files.find(
              f => f === 'model.safetensors.index.json' || f === 'pytorch_model.bin.index.json'
            );
            const indexPath = path.join(modelPath, indexFile);
            const indexContent = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
            const weightMap = indexContent.weight_map || {};
            const expectedShards = new Set(Object.values(weightMap).map(v => v.split('/').pop()));

            // Check if all shards exist
            for (const shard of expectedShards) {
              const shardPath = path.join(modelPath, shard);
              if (!fs.existsSync(shardPath)) {
                return { success: true, downloaded: false, incomplete: true };
              }
            }
          } catch (e) {
            // If we can't parse index, assume incomplete
            return { success: true, downloaded: false, incomplete: true };
          }
        }

        return { success: true, downloaded: true, path: modelPath };
      } catch (error) {
        return { success: false, error: error.message, downloaded: false };
      }
    } catch (error) {
      console.error('[IPC] Failed to check if model is downloaded:', error);
      return { success: false, error: error.message, downloaded: false };
    }
  });
  console.log('[IPC] check-model-downloaded handler registered');

  // Shell: Show item in folder
  ipcMain.handle('shell-show-item-in-folder', async (event, filePath) => {
    try {
      const { shell } = require('electron');
      const fs = require('fs');

      if (!filePath) {
        return { success: false, error: 'File path is required' };
      }

      // Check if file/directory exists
      if (!fs.existsSync(filePath)) {
        return { success: false, error: 'File or directory does not exist' };
      }

      // Use shell.showItemInFolder to open in Finder/Explorer
      shell.showItemInFolder(filePath);
      return { success: true };
    } catch (error) {
      console.error('[IPC] Failed to show item in folder:', error);
      return { success: false, error: error.message };
    }
  });
  console.log('[IPC] shell-show-item-in-folder handler registered');

  // Get incomplete downloads (detect partial downloads on disk)
  ipcMain.handle('get-incomplete-downloads', async () => {
    try {
      const { app } = require('electron');
      const userDataDir = app.getPath('userData');
      const modelsDir = path.join(userDataDir, 'models', 'downloaded');
      const incompleteDownloads = [];

      if (!fs.existsSync(modelsDir)) {
        return { success: true, downloads: [] };
      }

      // Scan for directories with incomplete downloads
      const orgDirs = fs
        .readdirSync(modelsDir, { withFileTypes: true })
        .filter(dirent => dirent.isDirectory())
        .map(dirent => dirent.name);

      for (const org of orgDirs) {
        const orgPath = path.join(modelsDir, org);
        const modelDirs = fs
          .readdirSync(orgPath, { withFileTypes: true })
          .filter(dirent => dirent.isDirectory())
          .map(dirent => dirent.name);

        for (const modelName of modelDirs) {
          const modelPath = path.join(orgPath, modelName);
          const cachePath = path.join(modelPath, '.cache', 'huggingface', 'download');

          // Check for incomplete files
          const hasIncompleteFiles = (() => {
            try {
              if (!fs.existsSync(cachePath)) return false;
              const files = fs.readdirSync(cachePath);
              return files.some(f => f.endsWith('.incomplete') || f.endsWith('.lock'));
            } catch {
              return false;
            }
          })();

          // Check if model files are incomplete (check for missing shards)
          const isIncomplete = (() => {
            try {
              const files = fs.readdirSync(modelPath);
              const modelFiles = files.filter(f => f.startsWith('model-') && f.endsWith('.safetensors'));

              if (modelFiles.length === 0) return false;

              // Check for index file to determine expected shards
              const indexFile = files.find(f => f === 'model.safetensors.index.json');
              if (indexFile) {
                try {
                  const indexContent = JSON.parse(fs.readFileSync(path.join(modelPath, indexFile), 'utf8'));
                  const expectedShards = Object.keys(indexContent.weight_map || {}).length;
                  const uniqueShards = new Set(
                    Object.values(indexContent.weight_map || {}).map(v => v.split('/').pop())
                  );
                  return uniqueShards.size !== modelFiles.length;
                } catch {
                  // If we can't parse index, assume incomplete if we have incomplete files
                  return hasIncompleteFiles;
                }
              }

              // If no index, check for incomplete files in cache
              return hasIncompleteFiles;
            } catch {
              return false;
            }
          })();

          if (isIncomplete || hasIncompleteFiles) {
            incompleteDownloads.push({
              modelId: `${org}/${modelName}`,
              path: modelPath
            });
          }
        }
      }

      return { success: true, downloads: incompleteDownloads };
    } catch (error) {
      console.error('[IPC] Failed to get incomplete downloads:', error);
      return { success: false, error: error.message, downloads: [] };
    }
  });
  console.log('[IPC] get-incomplete-downloads handler registered');

  // Runtime check handler - uses full validation for UI
  ipcMain.handle('runtime-check-ready', async () => {
    try {
      // CRITICAL FIX: Use checkReady() which does full validation (now async)
      return await checkReady();
    } catch (error) {
      console.error('[IPC] Failed to check runtime ready:', error);
      return false;
    }
  });
  console.log('[IPC] runtime-check-ready handler registered');

  // ============================================================================
  // NEW DOWNLOAD MANAGER API (v2)
  // These handlers use the new DownloadManager for better download management
  // ============================================================================

  // Initialize download manager with mainWindow
  let downloadManager = null;
  try {
    downloadManager = getDownloadManager({ mainWindow });
    console.log('[IPC] Download Manager initialized');
  } catch (error) {
    console.error('[IPC] Failed to initialize Download Manager:', error);
  }

  // Helper to check if download manager is available
  const checkDownloadManager = () => {
    if (!downloadManager) {
      return { success: false, error: 'Download Manager not available. Please restart the app.' };
    }
    return null;
  };

  // Add download to queue
  ipcMain.handle('dm:add', async (event, modelId, options = {}) => {
    const check = checkDownloadManager();
    if (check) return check;
    
    try {
      console.log(`[IPC] dm:add - Adding download: ${modelId}`);
      return await downloadManager.addDownload(modelId, options);
    } catch (error) {
      console.error('[IPC] dm:add failed:', error);
      return { success: false, error: error.message };
    }
  });
  console.log('[IPC] dm:add handler registered');

  // Cancel download
  ipcMain.handle('dm:cancel', async (event, downloadId) => {
    const check = checkDownloadManager();
    if (check) return check;
    
    try {
      console.log(`[IPC] dm:cancel - Cancelling download: ${downloadId}`);
      return await downloadManager.cancelDownload(downloadId);
    } catch (error) {
      console.error('[IPC] dm:cancel failed:', error);
      return { success: false, error: error.message };
    }
  });
  console.log('[IPC] dm:cancel handler registered');

  // Pause download
  ipcMain.handle('dm:pause', async (event, downloadId) => {
    const check = checkDownloadManager();
    if (check) return check;
    
    try {
      console.log(`[IPC] dm:pause - Pausing download: ${downloadId}`);
      return await downloadManager.pauseDownload(downloadId);
    } catch (error) {
      console.error('[IPC] dm:pause failed:', error);
      return { success: false, error: error.message };
    }
  });
  console.log('[IPC] dm:pause handler registered');

  // Resume download
  ipcMain.handle('dm:resume', async (event, downloadId) => {
    const check = checkDownloadManager();
    if (check) return check;
    
    try {
      console.log(`[IPC] dm:resume - Resuming download: ${downloadId}`);
      return await downloadManager.resumeDownload(downloadId);
    } catch (error) {
      console.error('[IPC] dm:resume failed:', error);
      return { success: false, error: error.message };
    }
  });
  console.log('[IPC] dm:resume handler registered');

  // Remove download from queue/history
  ipcMain.handle('dm:remove', async (event, downloadId) => {
    const check = checkDownloadManager();
    if (check) return check;
    
    try {
      console.log(`[IPC] dm:remove - Removing download: ${downloadId}`);
      return await downloadManager.removeDownload(downloadId);
    } catch (error) {
      console.error('[IPC] dm:remove failed:', error);
      return { success: false, error: error.message };
    }
  });
  console.log('[IPC] dm:remove handler registered');

  // Get all downloads (queue + history)
  ipcMain.handle('dm:get-downloads', async () => {
    const check = checkDownloadManager();
    if (check) return { ...check, downloads: [] };
    
    try {
      return { success: true, downloads: downloadManager.getDownloads() };
    } catch (error) {
      console.error('[IPC] dm:get-downloads failed:', error);
      return { success: false, error: error.message, downloads: [] };
    }
  });
  console.log('[IPC] dm:get-downloads handler registered');

  // Get single download by ID
  ipcMain.handle('dm:get-download', async (event, downloadId) => {
    const check = checkDownloadManager();
    if (check) return { ...check, download: null };
    
    try {
      const download = downloadManager.getDownload(downloadId);
      return { success: true, download };
    } catch (error) {
      console.error('[IPC] dm:get-download failed:', error);
      return { success: false, error: error.message, download: null };
    }
  });
  console.log('[IPC] dm:get-download handler registered');

  // Clear completed/failed/cancelled downloads from history
  ipcMain.handle('dm:clear-history', async () => {
    const check = checkDownloadManager();
    if (check) return check;
    
    try {
      const cleared = downloadManager.clearHistory();
      return { success: true, cleared };
    } catch (error) {
      console.error('[IPC] dm:clear-history failed:', error);
      return { success: false, error: error.message };
    }
  });
  console.log('[IPC] dm:clear-history handler registered');

  // Set HF token
  ipcMain.handle('dm:set-token', async (event, token) => {
    const check = checkDownloadManager();
    if (check) return check;
    
    try {
      downloadManager.setToken(token);
      return { success: true };
    } catch (error) {
      console.error('[IPC] dm:set-token failed:', error);
      return { success: false, error: error.message };
    }
  });
  console.log('[IPC] dm:set-token handler registered');

  // Get HF token (masked for security)
  ipcMain.handle('dm:get-token', async () => {
    const check = checkDownloadManager();
    if (check) return { ...check, hasToken: false, maskedToken: null };
    
    try {
      const token = downloadManager.getToken();
      return { 
        success: true, 
        hasToken: !!token,
        // Return masked token for display (first 4 and last 4 chars)
        maskedToken: token ? `${token.slice(0, 4)}...${token.slice(-4)}` : null
      };
    } catch (error) {
      console.error('[IPC] dm:get-token failed:', error);
      return { success: false, error: error.message, hasToken: false, maskedToken: null };
    }
  });
  console.log('[IPC] dm:get-token handler registered');

  // Check disk space for a model
  ipcMain.handle('dm:check-space', async (event, modelId) => {
    const check = checkDownloadManager();
    if (check) return check;
    
    try {
      return await downloadManager.checkDiskSpace(modelId);
    } catch (error) {
      console.error('[IPC] dm:check-space failed:', error);
      return { success: false, error: error.message };
    }
  });
  console.log('[IPC] dm:check-space handler registered');

  // Get error messages reference (for UI to display user-friendly errors)
  ipcMain.handle('dm:get-error-messages', async () => {
    return { success: true, errorMessages: ERROR_MESSAGES };
  });
  console.log('[IPC] dm:get-error-messages handler registered');

  // ============================================================================
  // END NEW DOWNLOAD MANAGER API
  // ============================================================================

  // Log that handlers are registered
  console.log(
    '[IPC] All IPC handlers registered successfully, including training handlers, system info handler (with caching), file dialog handler, system resources handler (with caching), HF model download handler, Download Manager v2 handlers, and runtime check handler'
  );
}

module.exports = {
  setupIpcHandlers
};
