const { app, dialog, ipcMain, BrowserWindow } = require("electron");
const path = require("path");
const fs = require("fs");

// CRITICAL: Setup module resolution for Prisma client in packaged app
// This ensures .prisma/client can be found when @prisma/client requires it
if (app.isPackaged) {
  const appPath = app.getAppPath();

  // Where .prisma/client can live, in resolution order.
  //
  // electron-builder refuses to pack node_modules/.prisma - dot-directories
  // are skipped by its globber no matter how the pattern is written - so the
  // generated client is delivered through extraResources to
  //   resources/app/node_modules/.prisma
  // That path is OUTSIDE the asar, which is why the asar build previously
  // failed with "Cannot find module '.prisma/client/default'": the resolver
  // below only searched inside app.getAppPath().
  //
  // Searching all three makes the patch work with asar on or off.
  const prismaSearchRoots = [
    path.join(appPath, "node_modules"),
    path.join(process.resourcesPath || "", "app", "node_modules"),
    path.join(process.resourcesPath || "", "app.asar.unpacked", "node_modules"),
  ].filter(Boolean);

  const appNodeModules = prismaSearchRoots[0];

  // Add app's node_modules to NODE_PATH for module resolution
  if (process.env.NODE_PATH) {
    process.env.NODE_PATH = `${appNodeModules}:${process.env.NODE_PATH}`;
  } else {
    process.env.NODE_PATH = appNodeModules;
  }

  // Patch Module._resolveFilename to ensure .prisma/client resolution works
  // When @prisma/client/default.js requires('.prisma/client/default'),
  // Node.js needs to resolve it from node_modules root, not from @prisma/client directory
  const Module = require("module");
  const originalResolve = Module._resolveFilename;
  Module._resolveFilename = function (request, parent, isMain, options) {
    // Handle .prisma/client/* resolution - must resolve from node_modules root
    if (request.startsWith(".prisma/")) {
      for (const root of prismaSearchRoots) {
        const prismaPath = path.join(root, request);
        // Try with .js extension first
        if (fs.existsSync(prismaPath + ".js")) {
          return prismaPath + ".js";
        }
        // Try without extension (directory/index.js)
        if (fs.existsSync(prismaPath)) {
          const indexPath = path.join(prismaPath, "index.js");
          if (fs.existsSync(indexPath)) {
            return indexPath;
          }
          // If it's a file without extension, return as-is
          const stats = fs.statSync(prismaPath);
          if (stats.isFile()) {
            return prismaPath;
          }
        }
      }
    }

    // Fall back to default resolution
    try {
      return originalResolve.call(this, request, parent, isMain, options);
    } catch (err) {
      // If resolution fails and it's a relative path starting with .
      // try resolving from app's node_modules
      if (err.code === "MODULE_NOT_FOUND" && request.startsWith(".")) {
        const altPath = path.join(appNodeModules, request);
        if (fs.existsSync(altPath + ".js")) {
          return altPath + ".js";
        }
        if (fs.existsSync(altPath)) {
          const stats = fs.statSync(altPath);
          if (stats.isFile()) {
            return altPath;
          }
          const indexPath = path.join(altPath, "index.js");
          if (fs.existsSync(indexPath)) {
            return indexPath;
          }
        }
      }
      throw err;
    }
  };
}

const { setupLogging, setupIpcLogging } = require("./modules/logger");
const {
  createWindow,
  loadAppUrl,
  openDevTools,
  getMainWindow,
} = require("./modules/window-manager");
const { createMenu } = require("./modules/menu");
const { startNextServer } = require("./modules/server");
const { setupAutoUpdater } = require("./modules/updater");
const { initializeDatabase } = require("./modules/database");
const { clearCache } = require("./modules/cache");
const { setupIpcHandlers } = require("./modules/ipc-handlers");
const { cleanupAllTrainings } = require("./modules/training-handler");
const {
  ensureRuntimeReady,
  cleanupBootstrapProcess,
  getRuntimePythonPath,
} = require("./modules/runtime-manager");

/**
 * Set CUDAWEB_RUNTIME_PYTHON_PATH so Local HF (CUDA) provider (used by API routes) can find
 * the runtime venv without requiring electron/runtime-manager from Next.js context.
 */
/**
 * Flag file marking "don't warn me about the GPU again".
 *
 * A one-byte file in userData rather than a settings-store entry: the cache
 * module only exposes clearCache(), and this has to be readable before the
 * database is up.
 */
function cudaWarningFlagPath() {
  return path.join(app.getPath("userData"), ".cuda-warning-dismissed");
}

/**
 * Bring up the cudawebDC coordinator.
 *
 * Loopback only, and deliberately not fatal: a machine that is not a parent
 * still runs one, idle, costing a small Python process. That is the simplest
 * correct behaviour, because any machine can become the parent of its own
 * organization, and the alternative - asking the renderer which role the
 * signed-in user has before starting anything - puts an authorization decision
 * in the browser process where it does not belong.
 *
 * The admin token it generates lands in this process's environment, which is
 * where the Next API routes read it from.
 */
function startSwarmCoordinator() {
  try {
    const { superviseCoordinator } = require("./modules/coordinator");
    const dataDir = path.join(app.getPath("userData"), "coordinator");
    // Bind every interface, not loopback.
    //
    // The coordinator defaulted to 127.0.0.1 and was started without a host,
    // so it was reachable only from the machine running it. A member that
    // discovered the correct LAN address still had its connection refused,
    // because nothing was listening on that interface - the coordinator's own
    // startup log says as much: "bound to loopback - pass --host 0.0.0.0 to
    // let other machines enroll".
    //
    // This does expose the coordinator to the local network. That is the
    // point of a LAN swarm, and the routes that matter are authenticated:
    // mutating calls need the admin token, enrolling needs a code, and
    // heartbeats need a node token. /v1/health and /v1/nodes are readable,
    // and carry no secrets by design.
    // Supervised rather than attempted once: on a fresh install the Python
    // runtime is minutes away, and a single early attempt left the machine
    // without a coordinator - and its admin without any way to issue an
    // enrollment code - until the app was restarted at just the right moment.
    superviseCoordinator({ dataDir, host: "0.0.0.0" });
  } catch (err) {
    console.error("[Main] coordinator module unavailable:", err.message);
  }
}

/**
 * Bring up this machine's half of a distributed model.
 *
 * The block server holds whichever layers this machine is given; the gateway
 * turns prompts into tokens by walking those layers wherever they live. Both
 * bind loopback - see electron/modules/swarm.js for why that is the point
 * rather than a limitation.
 *
 * Started on every machine and not only the admin's: any member can be the one
 * running a model across the cluster, and a machine that starts its worker
 * only when asked cannot contribute for the first minute of every session.
 */
function startSwarmProcesses() {
  try {
    const swarm = require("./modules/swarm");
    swarm.superviseSwarm(app);

    // Handed to the API routes, which run in THIS process - see
    // electron/modules/server.js. A route that needs the gateway can then
    // start it on the spot instead of failing and waiting for the next
    // supervision tick. Passed through a global rather than imported from
    // lib/, because importing electron/ from a Next module would put a
    // main-process file through the client bundler.
    globalThis.__cudawebSwarm = swarm;
    globalThis.__cudawebElectronApp = app;

    // Do not let Windows suspend this machine while it is holding layers on
    // its card, and let the card go if it suspends regardless. Two bugchecks
    // came out of sleeping with a loaded GPU - see electron/modules/power-guard.js.
    try {
      require("./modules/power-guard").startPowerGuard();
    } catch (err) {
      console.error("[Main] power guard unavailable:", err.message);
    }

    // Same reason: /api/cudawebdc/models/request lets one machine ask another
    // to fetch a checkpoint, and the manager that does it lives here.
    try {
      globalThis.__cudawebDownloadManager =
        require("./modules/download-manager").getDownloadManager();
    } catch (err) {
      console.error("[Main] download manager unavailable to routes:", err.message);
    }
  } catch (err) {
    console.error("[Main] swarm module unavailable:", err.message);
  }
}

function setRuntimePythonPathEnvIfReady() {
  if (!app.isPackaged) return;
  try {
    const p = getRuntimePythonPath();
    if (p && fs.existsSync(p)) {
      process.env.CUDAWEB_RUNTIME_PYTHON_PATH = p;
      console.log("[Main] Set CUDAWEB_RUNTIME_PYTHON_PATH for Local HF (CUDA)");
    }
  } catch (_) {
    // ignore
  }
}

// 是否是开发环境
const isDev = process.env.NODE_ENV === "development";
const port = 1717;
let mainWindow;

// ONE cudaweb PER USER.
//
// A second launch used to start a second everything: it found 1717 busy and
// pointed a window at the first copy's server, while its own coordinator,
// block server and gateway supervisors fought the first copy for 31329-31333.
// It now hands its arguments to the running copy and exits.
//
// NVIDIA PAIR is the main second-launcher: its engine manifest starts cudaweb
// with --pair-engine and stops it with --pair-engine-stop (lib/pair/pair.js).
// Those arrive here as arguments to the running app rather than as new apps.
const launchedToStopPairEngine = process.argv.includes("--pair-engine-stop");
if (!app.requestSingleInstanceLock()) {
  app.exit(0);
} else if (launchedToStopPairEngine) {
  // Asked to stop an engine that is not running - nothing to do.
  app.exit(0);
} else {
  app.on("second-instance", (_event, argv) => {
    const pairEngine = require("./modules/pair-engine");
    if (argv.includes("--pair-engine-stop")) {
      pairEngine.stopPairEngine();
      return;
    }
    if (argv.includes("--pair-engine")) {
      pairEngine.startPairEngine().catch(() => {});
      // PAIR starting the engine is not a request to show the window.
      return;
    }
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });
}

// 当 Electron 完成初始化时创建窗口
app.whenReady().then(async () => {
  try {
    console.log("[Main] Electron app ready, starting initialization...");

    // CRITICAL: Set CUDAWEB_USER_DATA env var as single source of truth for all child processes.
    // This ensures Python scripts, Next.js API routes, and other components use the same
    // user data directory regardless of environment (dev vs production).
    const userDataPath = app.getPath('userData');
    process.env.CUDAWEB_USER_DATA = userDataPath;
    // Where organization documents and chat attachment bytes are kept. They
    // live on this machine and are served peer to peer - there is no object
    // store - so this directory IS the storage, not a cache that can be
    // cleared without losing the only copy of something.
    process.env.CUDAWEB_DOCUMENT_DIR = path.join(userDataPath, 'documents');

    // The port peers actually reach this machine on.
    //
    // This is the app's own HTTP server, which is what serves /api/files/peer
    // and /api/messages/inbound. The peer code defaulted to 31340 - a port
    // nothing has ever listened on - so every machine registered a data
    // address that refused connections, and peer-to-peer document transfer
    // could not have worked regardless of discovery.
    process.env.CUDAWEB_PEER_PORT = String(port);
    console.log(`[Main] Set CUDAWEB_USER_DATA=${userDataPath}`);

    // The coordinator's admin token, established before the Next server can
    // serve a single request.
    //
    // It used to be minted inside the coordinator's startup, after the Python
    // runtime check - so on a machine where the runtime was still
    // bootstrapping, the token never existed, and the API routes told the
    // organization's own admin that "the coordinator only runs on an
    // organization admin machine". They could not mint an enrollment code, so
    // nobody could join, on the one machine where that has to work.
    try {
      require("./modules/coordinator").ensureAdminToken(app);
      console.log("[Main] cudawebDC admin token ready");
      // Beats from the main process, which is idle, rather than only from the
      // renderer, which is not: a machine running a dataset generation was
      // dropping off the network precisely because it was busy working.
      require("./modules/node-heartbeat").startNodeHeartbeat(app);
      // Revokes machines NVIDIA PAIR has removed, on the machine that hosts.
      require("./modules/pair-sync").startPairSync(port);
    } catch (err) {
      console.error("[Main] could not establish the coordinator admin token:", err.message);
    }

    // So Local HF (CUDA) (question generation, etc.) can use runtime venv from API routes
    setRuntimePythonPathEnvIfReady();

    // 设置日志系统
    setupLogging(app);
    console.log("[Main] Logging system setup complete");

    // 初始化数据库
    console.log("[Main] Initializing database...");
    await initializeDatabase(app);
    console.log("[Main] Database initialization complete");

    // 创建主窗口
    console.log("[Main] Creating main window...");
    mainWindow = createWindow(isDev, port);
    console.log("[Main] Main window created");

    // 设置 IPC 处理程序 (需要 mainWindow)
    console.log("[Main] Setting up IPC handlers...");
    setupIpcHandlers(app, isDev, mainWindow);
    setupIpcLogging(ipcMain, app, isDev);

    console.log("[Main] IPC handlers setup complete");

    // 创建菜单
    createMenu(mainWindow, () => clearCache(app));

    // 在开发环境中加载 localhost URL
    if (isDev) {
      console.log(`[Main] Loading app URL: http://localhost:${port}`);
      await loadAppUrl(`http://localhost:${port}`, true); // Wait for dev server to be ready
      openDevTools();
      console.log("[Main] Dev tools opened");
    } else {
      // 在生产环境中启动 Next.js 服务
      console.log("[Main] Starting Next.js server...");
      const appUrl = await startNextServer(port, app);
      console.log(`[Main] Next.js server started, loading: ${appUrl}`);
      await loadAppUrl(appUrl, true); // Wait for server to be ready
    }

    console.log("[Main] Application initialization complete");

    // cudaweb as an NVIDIA PAIR engine - loopback only, and harmless when PAIR
    // is not installed. Started with the app so PAIR can adopt a running
    // cudaweb instead of launching one. See electron/modules/pair-engine.js.
    require("./modules/pair-engine")
      .startPairEngine()
      .catch((err) => console.warn("[Main] PAIR engine unavailable:", err.message));

    // Omniverse batch worker: this machine's share of the cluster's jobs.
    // It checks its own conditions every cycle - the owner's consent switch
    // (off by default), node credentials, Isaac Sim, no active stream - so
    // starting it here costs nothing on a machine that takes no jobs.
    try {
      const { createWorker } = require("../lib/omniverse/worker");
      const worker = createWorker({ userDataDir: app.getPath("userData") });
      worker.start();
      globalThis.__cudawebOmniverseWorker = worker;
    } catch (err) {
      console.warn("[Main] Omniverse worker unavailable:", err.message);
    }

    // 确保 Python 运行时环境就绪（首次运行时会触发 bootstrap）
    // Run in background (non-blocking) to avoid delaying window display
    console.log("[Main] Ensuring Python runtime is ready (background)...");

    // SUPERVISED, NOT ONE RETRY.
    //
    // This tried once, waited five seconds, tried once more, and then stopped
    // for the life of the process - and the swarm was only ever started from
    // the success branch. So a machine whose first two attempts failed sat on
    // "Checking Python environment" for as long as anyone watched, with no
    // bootstrap running, no coordinator, no block server, and nothing in the
    // window saying why. Seen on a real install where the old venv held one
    // file open and could not be deleted: the same error every five seconds,
    // twice, then silence.
    //
    // Bootstrap is idempotent and already knows how to resume, so retrying is
    // cheap. The interval backs off to a few minutes so a genuinely broken
    // machine is not reinstalling in a loop, and it never gives up, because
    // the thing it is waiting for - a virus scanner letting go of a file, a
    // network coming back - does resolve on its own.
    const RUNTIME_RETRY_MIN_MS = 15000;
    const RUNTIME_RETRY_MAX_MS = 300000;
    let runtimeRetryMs = RUNTIME_RETRY_MIN_MS;
    let runtimeStarted = false;
    let runtimeFailures = 0;

    const onRuntimeReady = () => {
      if (runtimeStarted) return;
      runtimeStarted = true;
      console.log("[Main] Python runtime ready");
      // The bootstrap just proved it. Telling the gate saves every supervisor
      // another torch import to learn the same thing.
      try {
        require("./modules/runtime-gate").markRuntimeReady();
      } catch (_) {
        /* the gate will check for itself */
      }
      setRuntimePythonPathEnvIfReady();
      startSwarmCoordinator();
      startSwarmProcesses();
    };

    const attemptRuntime = () => {
      ensureRuntimeReady(mainWindow)
        .then((result) => {
          if (result?.ready) {
            onRuntimeReady();
            return;
          }
          console.error(`[Main] Python runtime not ready: ${result?.error || "unknown reason"}`);
          if (result?.logFile) console.error(`[Main] Bootstrap log file: ${result.logFile}`);
          scheduleRuntimeRetry();
        })
        .catch((error) => {
          console.error("[Main] Python runtime setup failed:", error);
          scheduleRuntimeRetry();
        });
    };

    const scheduleRuntimeRetry = () => {
      if (runtimeStarted) return;
      const delay = runtimeRetryMs;
      runtimeFailures += 1;
      runtimeRetryMs = Math.min(RUNTIME_RETRY_MAX_MS, Math.round(runtimeRetryMs * 1.5));
      console.log(`[Main] Retrying the Python runtime in ${Math.round(delay / 1000)}s...`);
      // Say so in the window too. An install that is retrying is a different
      // thing from one that has stopped, and the person watching cannot tell
      // them apart from a spinner.
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send("bootstrap-progress", {
          type: "stdout",
          data: `Python environment is not ready yet. Trying again in ${Math.round(delay / 1000)}s...\n`,
        });

        // Three failures in, this has stopped being a wait and started
        // being a problem. Naming the collector here is the difference
        // between someone reporting "it is stuck" and someone arriving
        // with the file that says why.
        if (runtimeFailures === 3 && process.platform !== "win32") {
          // Linux / DGX OS: the PowerShell collector does not apply.
          const runtimeDir = path.join(
            process.env.XDG_CONFIG_HOME || path.join(app.getPath("home"), ".config"),
            "cudaweb",
            "runtime",
          );
          mainWindow.webContents.send("bootstrap-progress", {
            type: "stdout",
            data:
              "This has failed a few times now. The install log is\n  " +
              path.join(runtimeDir, "bootstrap.log") +
              "\nThe most common cause on Ubuntu / DGX OS is a missing venv module:\n" +
              "  sudo apt install -y python3-venv\n",
          });
        } else if (runtimeFailures === 3) {
          const collector = path.join(
            process.resourcesPath || "",
            "scripts",
            "collect-install-diagnostics.ps1",
          );
          mainWindow.webContents.send("bootstrap-progress", {
            type: "stdout",
            data:
              "This has failed a few times now. To collect everything needed " +
              "to diagnose it, run:\n  powershell -ExecutionPolicy Bypass -File " +
              collector +
              "\nIt only reads, and writes one file to your Desktop.\n",
            });
        }
      }
      setTimeout(attemptRuntime, delay);
    };

    attemptRuntime();

    // --- NVIDIA driver check -------------------------------------------
    // Runs once per launch. The NSIS installer checks too, but a driver can
    // be rolled back or a GPU disabled after install, and finding out at the
    // start of a training run is much worse than finding out here.
    //
    // This checks the DRIVER, not the CUDA Toolkit - the cu129 wheels carry
    // their own CUDA runtime, so telling users to fetch the 3-4 GB toolkit
    // would waste their bandwidth for no benefit.
    setTimeout(async () => {
      try {
        const { detectCuda, summarize } = require("./modules/cuda-check");
        const cuda = await detectCuda();
        console.log("[CUDA]", summarize(cuda));

        if (cuda.verdict === "ok") return;

        // An inconclusive probe is not a finding. detectCuda returns 'unknown'
        // when nvidia-smi did not answer but the driver library is on disk,
        // which is the normal state during the first launch while bootstrap is
        // installing the Python runtime. Warning there tells someone with a
        // working GPU that local fine-tuning is unavailable, which is both
        // wrong and the thing they most want to be right.
        if (cuda.verdict === "unknown") {
          console.log("[CUDA] probe inconclusive, not warning:", cuda.probeError || "");
          return;
        }

        if (fs.existsSync(cudaWarningFlagPath())) {
          console.log("[CUDA] warning suppressed by user preference");
          return;
        }

        const { dialog, shell } = require("electron");
        // The automatic download fetches NVIDIA's Windows installer, so it is
        // only offered on Windows. Linux gets the distribution's own command.
        const driverProblem =
          cuda.verdict === "no-driver" || cuda.verdict === "driver-too-old";
        const needsDriver = driverProblem && process.platform === "win32";

        const buttons = needsDriver
          ? ["Download driver", "Continue without", "Don't ask again"]
          : ["OK", "Don't ask again"];

        const { response } = await dialog.showMessageBox(mainWindow, {
          type: needsDriver ? "warning" : "info",
          title: "NVIDIA GPU check",
          message: cuda.message,
          detail:
            "cudaweb runs local fine-tuning and local inference on an NVIDIA " +
            "GPU. Without one it can still connect to a cudawebDC cluster and " +
            "to any OpenAI-compatible endpoint you add in API Manager.\n\n" +
            "You only need the NVIDIA driver - not the CUDA Toolkit. cudaweb " +
            "ships its own CUDA runtime." +
            (driverProblem && process.platform === "linux"
              ? "\n\nOn Ubuntu or DGX OS, install the driver (r580 or newer) with:\n" +
                "  sudo ubuntu-drivers install\nthen reboot."
              : ""),
          buttons,
          defaultId: 0,
          cancelId: needsDriver ? 1 : 0,
          noLink: true,
        });

        if (needsDriver && response === 0) {
          // Fetch and launch NVIDIA's installer directly. Falls back to the
          // download page if the lookup or transfer fails - a broken auto
          // download must not leave the user with no way forward.
          const {
            getLatestDriverInfo,
            fetchAndRunLatestDriver,
          } = require("./modules/cuda-check");

          try {
            const info = await getLatestDriverInfo(cuda);
            const confirm = await dialog.showMessageBox(mainWindow, {
              type: "question",
              title: "Download NVIDIA driver",
              message: info.matchedProduct
                ? `Download ${info.name} ${info.version} for your ${info.matchedProduct}?`
                : `Download ${info.name} ${info.version}?`,
              detail:
                `Released ${info.releaseDate}.

` +
                "This is roughly 700 MB - 1 GB. cudaweb will download it and " +
                "then hand you NVIDIA's own installer, which will ask for " +
                "administrator permission and may require a restart.",
              buttons: ["Download", "Open download page instead", "Cancel"],
              defaultId: 0,
              cancelId: 2,
              noLink: true,
            });

            if (confirm.response === 1) {
              await shell.openExternal(cuda.downloadUrl);
            } else if (confirm.response === 0) {
              mainWindow.webContents.send("driver-download-started", info);
              const res = await fetchAndRunLatestDriver((prog) => {
                if (prog.phase === "downloading" && prog.total) {
                  // Drive the taskbar progress bar; the transfer is long
                  // enough that silence reads as a hang.
                  mainWindow.setProgressBar(prog.percent / 100);
                }
                if (!mainWindow.webContents.isDestroyed()) {
                  mainWindow.webContents.send("driver-download-progress", prog);
                }
              }, undefined, cuda);
              mainWindow.setProgressBar(-1);

              if (res && res.error) throw new Error(res.error);
              await dialog.showMessageBox(mainWindow, {
                type: "info",
                title: "NVIDIA installer launched",
                message: `Driver ${res.version} downloaded.`,
                detail:
                  "NVIDIA's installer is now running in its own window. " +
                  "Follow its prompts, then restart cudaweb so it can pick up " +
                  "the new driver.",
                buttons: ["OK"],
              });
            }
          } catch (err) {
            mainWindow.setProgressBar(-1);
            await dialog.showMessageBox(mainWindow, {
              type: "error",
              title: "Automatic download failed",
              message: "Could not download the driver automatically.",
              detail: `${err.message}

Opening NVIDIA's download page instead.`,
              buttons: ["OK"],
            });
            await shell.openExternal(cuda.downloadUrl);
          }
        }
        const dismissIndex = needsDriver ? 2 : 1;
        if (response === dismissIndex) {
          try {
            fs.writeFileSync(cudaWarningFlagPath(), "1", "utf8");
          } catch (_) {
            // Best effort - failing to persist just means we ask again.
          }
        }
      } catch (err) {
        console.error("[CUDA] detection failed:", err.message);
      }
    }, 4000);

    // 设置自动更新
    setupAutoUpdater(mainWindow);

    // 应用启动完成后的一段时间后自动检查更新
    setTimeout(() => {
      if (isDev) return;
      // Skip entirely when the build has no publish provider: electron-builder
      // only emits resources/app-update.yml when one is configured, and
      // without it every check throws ENOENT and logs three times.
      const updateConfig = path.join(process.resourcesPath || "", "app-update.yml");
      if (!fs.existsSync(updateConfig)) {
        console.log("[Updater] No app-update.yml; skipping update check for this build");
        return;
      }
      const { autoUpdater } = require("electron-updater");
      autoUpdater.checkForUpdates().catch((err) => {
        console.error("Automatic update check failed:", err);
      });
    }, 10000); // Check for updates after 10 seconds
  } catch (error) {
    console.error(
      "An error occurred during application initialization:",
      error,
    );
    dialog.showErrorBox(
      "Application Initialization Error",
      `An error occurred during startup, which may affect application functionality.
    Error details: ${error.message}`,
    );
  }
});

// 当所有窗口关闭时退出应用
app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});

app.on("activate", () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    mainWindow = createWindow(isDev, port);
    // Re-register IPC handlers for the new window
    setupIpcHandlers(app, isDev, mainWindow);
    setupIpcLogging(ipcMain, app, isDev);
  }
});

// 应用退出前清理
app.on("before-quit", async () => {
  console.log("应用正在退出...");
  cleanupAllTrainings();
  cleanupBootstrapProcess();

  // The block server and gateway are child processes holding model weights
  // and, on a GPU machine, a CUDA context. Leaving them behind keeps VRAM
  // reserved after the app is gone, and the next launch finds its ports taken.
  try {
    require("./modules/power-guard").stopPowerGuard();
  } catch (error) {
    console.error("[Main] Failed to stop the power guard:", error);
  }

  try {
    require("./modules/pair-engine").stopPairEngine();
  } catch (error) {
    console.error("[Main] Failed to stop the PAIR engine:", error);
  }

  // An Omniverse app streaming from this machine holds the GPU and ports
  // 49100/47998; it was started by cudaweb, so it ends with cudaweb.
  // (lib/omniverse/sessions.js registers stopAll on this global.)
  try {
    globalThis.__cudawebOmniverseWorker?.stop?.();
  } catch (error) {
    console.error("[Main] Failed to stop the Omniverse worker:", error);
  }

  try {
    globalThis.__cudawebOmniverse?.stopAll?.();
  } catch (error) {
    console.error("[Main] Failed to stop the Omniverse stream:", error);
  }

  try {
    require("./modules/swarm").stopSwarm();
  } catch (error) {
    console.error("[Main] Failed to stop swarm processes:", error);
  }

  try {
    require("./modules/node-heartbeat").stopNodeHeartbeat();
    require("./modules/pair-sync").stopPairSync();
  } catch (error) {
    console.error("[Main] Failed to stop the node heartbeat:", error);
  }
  
  // Shutdown Download Manager to save state and kill active downloads
  try {
    const { getDownloadManager } = require("./modules/download-manager");
    const downloadManager = getDownloadManager();
    await downloadManager.shutdown();
  } catch (error) {
    console.error("[Main] Failed to shutdown download manager:", error);
  }
});

/**
 * Describe a thrown value in a way the log can actually carry.
 *
 * `console.error("...", err)` wrote **"[Main] Uncaught exception: {}"** - an
 * Error's `message` and `stack` are non-enumerable, so whatever serialises
 * the buffered log saw an object with no own properties. Every occurrence in
 * a real session logged `{}`, which is worse than useless: it proves
 * something broke and refuses to say what.
 */
function describeThrown(value) {
  if (value instanceof Error) {
    return value.stack || `${value.name}: ${value.message}`;
  }
  if (value && typeof value === "object") {
    try {
      return JSON.stringify(value);
    } catch (_) {
      return Object.prototype.toString.call(value);
    }
  }
  return String(value);
}

// AN UNRELATED CRASH MUST NOT ABORT AN INSTALL IN PROGRESS.
//
// Both handlers called cleanupBootstrapProcess(), which kills the running
// bootstrap. So any uncaught exception anywhere in the main process - from a
// window, an IPC handler, a stray promise - tore down a three-gigabyte
// install that had nothing to do with it. Observed on a real machine: 122
// exceptions in one session, the first one second in, and the bootstrap
// detached from the app for the rest of the run.
//
// The bootstrap is a child process supervised on its own and is cleaned up on
// quit, which is where that belongs. Here we log and let it carry on.
process.on("uncaughtException", (error) => {
  console.error("[Main] Uncaught exception:", describeThrown(error));
});

process.on("unhandledRejection", (reason) => {
  console.error("[Main] Unhandled rejection:", describeThrown(reason));
});
