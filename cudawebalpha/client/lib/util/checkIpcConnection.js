/**
 * Utility functions to check IPC connection status
 */

/**
 * Check if Electron IPC is available
 * @returns {boolean} True if IPC is available
 */
export function isIpcAvailable() {
  return typeof window !== "undefined" && window.electron !== undefined;
}

/**
 * Check if training IPC is available
 * @returns {boolean} True if training IPC is available
 */
export function isTrainingIpcAvailable() {
  return isIpcAvailable() && window.electron.training !== undefined;
}

/**
 * Test IPC connection by calling a test handler
 * @returns {Promise<{success: boolean, message?: string, error?: string}>}
 */
export async function testIpcConnection() {
  if (!isIpcAvailable()) {
    return {
      success: false,
      error:
        "Electron IPC is not available. Make sure you are running in Electron app.",
    };
  }

  try {
    // Test basic IPC connection
    if (window.electron.testConnection) {
      const result = await window.electron.testConnection();
      return {
        success: result.success,
        message: result.message || "IPC connection is working",
        data: result,
      };
    }

    // Fallback: test with getUserDataPath (synchronous)
    try {
      const userDataPath = window.electron.getUserDataPath();
      if (userDataPath) {
        return {
          success: true,
          message: "IPC connection is working (tested with getUserDataPath)",
          data: { userDataPath },
        };
      }
    } catch (error) {
      return {
        success: false,
        error: `IPC connection test failed: ${error.message}`,
      };
    }

    return {
      success: false,
      error: "IPC handlers are not properly registered",
    };
  } catch (error) {
    return {
      success: false,
      error: `IPC connection test failed: ${error.message}`,
    };
  }
}

/**
 * Test training IPC specifically
 * @returns {Promise<{success: boolean, message?: string, error?: string}>}
 */
export async function testTrainingIpc() {
  if (!isTrainingIpcAvailable()) {
    return {
      success: false,
      error:
        "Training IPC is not available. Make sure you are running in Electron app.",
    };
  }

  try {
    // Test by calling getActiveTrainings (should always work)
    const result = await window.electron.training.getActiveTrainings();
    return {
      success: true,
      message: "Training IPC is working",
      data: result,
    };
  } catch (error) {
    return {
      success: false,
      error: `Training IPC test failed: ${error.message}`,
    };
  }
}

/**
 * Comprehensive IPC connection check
 * @returns {Promise<{available: boolean, training: boolean, details: object}>}
 */
export async function checkIpcConnection() {
  const available = isIpcAvailable();
  const training = isTrainingIpcAvailable();

  const details = {
    electron: available,
    training: training,
    getUserDataPath:
      available && typeof window.electron.getUserDataPath === "function",
    testConnection:
      available && typeof window.electron.testConnection === "function",
    startTraining:
      training && typeof window.electron.training.startTraining === "function",
    cancelTraining:
      training && typeof window.electron.training.cancelTraining === "function",
  };

  // Try to test connection if available
  let testResult = null;
  if (available) {
    testResult = await testIpcConnection();
  }

  return {
    available,
    training,
    details,
    testResult,
  };
}
