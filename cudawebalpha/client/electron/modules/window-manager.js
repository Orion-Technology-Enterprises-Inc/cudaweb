const electron = require('electron');
const { shell, dialog } = electron;
// Use BrowserWindow from main.js's hooked version if available, otherwise use original
// This ensures our hook catches all window creations
const BrowserWindow = electron.BrowserWindow;
const path = require('path');
const url = require('url');
const http = require('http');
const net = require('net');
const fs = require('fs');
const { getAppVersion } = require('../util');

let mainWindow = null;

/**
 * 创建主窗口
 * @param {boolean} isDev 是否为开发环境
 * @param {number} port 服务端口
 * @returns {BrowserWindow} 创建的主窗口
 */
function createWindow(isDev, port) {
  // CRITICAL: Guard against duplicate window creation
  // This prevents race conditions where createWindow() might be called multiple times
  // before the first window is fully initialized
  if (mainWindow && !mainWindow.isDestroyed()) {
    console.log(`[Window] Main window already exists, returning existing window (PID: ${process.pid})`);
    return mainWindow;
  }

  const preloadPath = path.join(__dirname, "..", "preload.js");
  console.log(`[Window] Creating new main window (PID: ${process.pid})`);
  console.log(`[Window] Preload script path: ${preloadPath}`);

  // Verify preload script exists
  if (!fs.existsSync(preloadPath)) {
    console.error(
      `[Window] ERROR: Preload script not found at ${preloadPath}`,
    );
  } else {
    console.log(`[Window] Preload script found`);
  }

  // Determine icon path based on platform
  const iconPath = process.platform === 'win32'
    ? path.join(__dirname, '..', '..', 'public', 'icon.ico')
    : path.join(__dirname, '..', '..', 'public', 'icon.png');

  // Create window and assign immediately to make guard atomic (prevent race condition)
  // CRITICAL: Assign to mainWindow BEFORE any async operations to prevent race conditions
  const newWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    show: false,
    frame: true,
    icon: iconPath,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: preloadPath,
      // The renderer keeps this machine on its organization's node network.
      //
      // Chromium throttles timers in a hidden or minimized window to about one
      // per minute. The swarm heartbeat runs in the renderer, and the
      // coordinator declares a node DOWN long before a minute is out - so
      // minimizing cudaweb was enough to drop the machine off the network,
      // and restoring the window brought it back, which made it look like an
      // intermittent network fault rather than a paused timer.
      backgroundThrottling: false,
    },
  });
  
  // CRITICAL: Assign immediately to prevent race condition if createWindow() is called again
  mainWindow = newWindow;

  // 设置窗口标题
  mainWindow.setTitle(`cudaweb v${getAppVersion()}`);
  const loadingPath = url.format({
    pathname: path.join(__dirname, "..", "loading.html"),
    protocol: "file:",
    slashes: true,
  });

  // 加载 loading 页面时使用专门的 preload 脚本
  mainWindow.webContents.on("did-finish-load", () => {
    const currentUrl = mainWindow.webContents.getURL();
    console.log(`[Window] Page loaded successfully: ${currentUrl}`);
    mainWindow.show();
  });

  // 处理页面加载失败
  mainWindow.webContents.on(
    "did-fail-load",
    (event, errorCode, errorDescription, validatedURL) => {
      console.error(`[Window] Failed to load URL: ${validatedURL}`);
      console.error(
        `[Window] Error code: ${errorCode}, Description: ${errorDescription}`,
      );

      // 只处理应用URL的加载失败，忽略loading.html的失败
      if (validatedURL && validatedURL.startsWith("http://localhost:")) {
        const errorMessage =
          `Failed to load application: ${errorDescription}\n\n` +
          `URL: ${validatedURL}\n` +
          `Error Code: ${errorCode}\n\n` +
          `Please ensure the Next.js server is running on port ${port}.`;

        dialog.showErrorBox("Application Load Error", errorMessage);

        // 尝试重新加载
        setTimeout(() => {
          if (mainWindow && !mainWindow.isDestroyed()) {
            console.log(`[Window] Retrying to load: ${validatedURL}`);
            mainWindow.loadURL(validatedURL);
          }
        }, 2000);
      }
    },
  );

  mainWindow.loadURL(loadingPath);

  // 处理窗口导航事件，将外部链接在浏览器中打开
  mainWindow.webContents.on("will-navigate", (event, navigationUrl) => {
    // 解析当前 URL 和导航 URL
    const parsedUrl = new URL(navigationUrl);
    const currentHostname = isDev ? "localhost" : "localhost";
    const currentPort = port.toString();

    // 检查是否是外部链接
    if (
      parsedUrl.hostname !== currentHostname ||
      (parsedUrl.port !== currentPort && parsedUrl.port !== "")
    ) {
      event.preventDefault();
      shell.openExternal(navigationUrl);
    }
  });

  // 处理新窗口打开请求，将外部链接在浏览器中打开
  mainWindow.webContents.setWindowOpenHandler(({ url: navigationUrl }) => {
    // 解析导航 URL
    const parsedUrl = new URL(navigationUrl);
    const currentHostname = isDev ? "localhost" : "localhost";
    const currentPort = port.toString();

    // 检查是否是外部链接
    if (
      parsedUrl.hostname !== currentHostname ||
      (parsedUrl.port !== currentPort && parsedUrl.port !== "")
    ) {
      shell.openExternal(navigationUrl);
      return { action: "deny" };
    }
    return { action: "allow" };
  });

  // 监听渲染进程的 console 消息
  mainWindow.webContents.on(
    "console-message",
    (event, level, message, line, sourceId) => {
      const levelMap = { 0: "DEBUG", 1: "INFO", 2: "WARN", 3: "ERROR" };
      console.log(`[Renderer ${levelMap[level] || "LOG"}] ${message}`);
    },
  );

  // 监听渲染进程的未捕获异常
  mainWindow.webContents.on("unresponsive", () => {
    console.error("[Window] Renderer process became unresponsive");
  });

  mainWindow.webContents.on("responsive", () => {
    console.log("[Window] Renderer process became responsive again");
  });

  mainWindow.on("closed", () => {
    mainWindow = null;
  });

  mainWindow.maximize();
  return mainWindow;
}

/**
 * Wait until the local Next server is ready to serve.
 *
 * This used to do `http.get(url, { timeout: 2000 })` against "/". Two problems:
 *
 *  1. Requesting "/" makes Next render the homepage. On a cold packaged app
 *     that first render is disk-bound and routinely takes 10-30s, far more
 *     than the 2s socket timeout - so every attempt aborted mid-render and
 *     the app gave up after ~30s with "Server timeout after 10 attempts"
 *     while the server was in fact working. The stdout log showed the
 *     matching stream of abandoned `GET /` requests.
 *  2. `timeout` on http.get is an inactivity timeout, not a deadline, so it
 *     fired while the server was actively working on the response.
 *
 * Readiness for loadURL purposes only means "something is listening". A TCP
 * connect answers that in microseconds and never triggers a render, so the
 * window opens as soon as the server binds and Electron does the waiting for
 * the page content itself.
 *
 * @param {string} url URL to probe
 * @param {number} maxRetries attempts before giving up
 * @param {number} retryDelay ms between attempts
 * @returns {Promise<boolean>}
 */
function checkUrlAvailability(url, maxRetries = 60, retryDelay = 1000) {
  return new Promise((resolve) => {
    const parsedUrl = new URL(url);
    const port = Number(parsedUrl.port || (parsedUrl.protocol === 'https:' ? 443 : 80));
    const hostname = parsedUrl.hostname;
    const startedAt = Date.now();

    let retries = 0;

    function attemptConnection() {
      const socket = net.connect({ port, host: hostname });
      let settled = false;

      const finish = (ok, why) => {
        if (settled) return;
        settled = true;
        socket.destroy();

        if (ok) {
          console.log(`[Window] Server listening after ${Date.now() - startedAt}ms`);
          resolve(true);
          return;
        }

        retries++;
        if (retries < maxRetries) {
          // Only log every 5th attempt; a cold start legitimately takes a
          // while and a line per second is just noise.
          if (retries % 5 === 0) {
            console.log(
              `[Window] Waiting for server on ${hostname}:${port} ` +
                `(${retries}/${maxRetries}, ${why})`
            );
          }
          setTimeout(attemptConnection, retryDelay);
        } else {
          console.error(
            `[Window] Server never came up on ${hostname}:${port} ` +
              `after ${maxRetries} attempts (${Date.now() - startedAt}ms): ${why}`
          );
          resolve(false);
        }
      };

      socket.setTimeout(2000);
      socket.once('connect', () => finish(true));
      socket.once('timeout', () => finish(false, 'connect timeout'));
      socket.once('error', (err) => finish(false, err.code || err.message));
    }

    attemptConnection();
  });
}

/**
 * 加载应用URL
 * @param {string} appUrl 应用URL
 * @param {boolean} waitForServer 是否等待服务器就绪
 */
async function loadAppUrl(appUrl, waitForServer = true) {
  if (!mainWindow) {
    console.error('[Window] Main window not available');
    return;
  }

  // Validate URL before proceeding
  if (!appUrl || appUrl.trim() === '') {
    console.error('[Window] Invalid or empty URL provided:', appUrl);
    throw new Error('Invalid URL: Server failed to start or returned empty URL');
  }

  if (waitForServer) {
    console.log(`[Window] Checking if server is ready at ${appUrl}...`);
    const isAvailable = await checkUrlAvailability(appUrl);
    
    if (!isAvailable) {
      console.warn(`[Window] Server not ready, but loading URL anyway: ${appUrl}`);
      // 仍然尝试加载，让错误处理器处理
    } else {
      console.log(`[Window] Server is ready, loading: ${appUrl}`);
    }
  }

  try {
    mainWindow.loadURL(appUrl);
  } catch (error) {
    console.error(`[Window] Error loading URL: ${appUrl}`, error);
    dialog.showErrorBox(
      'Load Error',
      `Failed to load application URL:\n${appUrl}\n\nError: ${error.message}`
    );
  }
}

/**
 * 在开发环境中打开开发者工具
 */
function openDevTools() {
  if (mainWindow) {
    mainWindow.webContents.openDevTools();
  }
}

/**
 * 获取主窗口
 * @returns {BrowserWindow} 主窗口
 */
function getMainWindow() {
  return mainWindow;
}

module.exports = {
  createWindow,
  loadAppUrl,
  openDevTools,
  getMainWindow
};
