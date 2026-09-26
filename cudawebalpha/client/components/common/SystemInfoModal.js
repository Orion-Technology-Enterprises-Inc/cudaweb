"use client";

import {
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  Button,
  Box,
  Typography,
  LinearProgress,
  Grid,
  Paper,
  Divider,
  Chip,
  CircularProgress,
} from "@mui/material";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import MemoryIcon from "@mui/icons-material/Memory";
import CpuIcon from "@mui/icons-material/Computer";
import SpeedIcon from "@mui/icons-material/Speed";
import StorageIcon from "@mui/icons-material/Storage";
import NetworkIcon from "@mui/icons-material/NetworkCheck";
import InfoIcon from "@mui/icons-material/Info";
import GpuIcon from "@mui/icons-material/VideogameAsset";

/**
 * Format bytes to human readable format
 */
function formatBytes(bytes) {
  if (bytes === 0) return "0 Bytes";
  const k = 1024;
  const sizes = ["Bytes", "KB", "MB", "GB", "TB"];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return Math.round((bytes / Math.pow(k, i)) * 100) / 100 + " " + sizes[i];
}

/**
 * Format uptime to human readable format
 */
function formatUptime(seconds) {
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);

  if (days > 0) {
    return `${days}d ${hours}h ${minutes}m`;
  } else if (hours > 0) {
    return `${hours}h ${minutes}m`;
  } else {
    return `${minutes}m`;
  }
}

/**
 * System Information Modal Component
 * Shows live CPU, RAM, and other system information
 */
export default function SystemInfoModal({ open, onClose }) {
  const { t } = useTranslation();
  const [systemInfo, setSystemInfo] = useState(null);
  const [systemResources, setSystemResources] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [updateInterval, setUpdateInterval] = useState(null);

  const fetchSystemInfo = async () => {
    try {
      if (typeof window === "undefined") {
        setError(
          "System information is only available in Electron desktop app"
        );
        setLoading(false);
        return;
      }

      if (!window.electron) {
        setError(
          "Electron API not available. Please ensure you are running the desktop app."
        );
        setLoading(false);
        return;
      }

      if (!window.electron.system) {
        setError(
          "System API not available. Please restart the application to load the latest features."
        );
        setLoading(false);
        return;
      }

      if (!window.electron.system.getSystemInfo) {
        setError(
          "System info handler not available. Please restart the application."
        );
        setLoading(false);
        return;
      }

      const result = await window.electron.system.getSystemInfo();
      if (result && result.success) {
        setSystemInfo(result.data);
        setError(null);
      } else {
        setError(
          result?.error ||
            "Failed to get system information. Please restart the application."
        );
      }

      // Also fetch system resources to get GPU info
      if (window.electron.system.getSystemResources) {
        try {
          const resourcesResult =
            await window.electron.system.getSystemResources();
          if (resourcesResult && resourcesResult.success) {
            setSystemResources(resourcesResult.resources);
          }
        } catch (err) {
          console.debug("Failed to fetch system resources:", err);
        }
      }
    } catch (err) {
      console.error("Failed to fetch system info:", err);
      const errorMessage = err.message || "Failed to fetch system information";
      if (errorMessage.includes("No handler registered")) {
        setError(
          "System info handler not registered. Please restart the Electron application to load the new handler."
        );
      } else {
        setError(errorMessage);
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (open) {
      // Fetch immediately
      fetchSystemInfo();

      // Use event-driven updates if available (more efficient)
      if (
        window.electron?.system?.onSystemInfoUpdate &&
        window.electron?.system?.subscribeSystemInfo
      ) {
        // Subscribe to events
        window.electron.system.subscribeSystemInfo();

        const unsubscribe = window.electron.system.onSystemInfoUpdate(
          (result) => {
            if (result && result.success) {
              setSystemInfo(result.data);
              setError(null);
              setLoading(false);
            }
          }
        );

        // Also subscribe to system resources updates for GPU info
        let unsubscribeResources = null;
        if (
          window.electron.system.onSystemResourcesUpdate &&
          window.electron.system.subscribeSystemResources
        ) {
          window.electron.system.subscribeSystemResources();
          unsubscribeResources = window.electron.system.onSystemResourcesUpdate(
            (result) => {
              if (result && result.success) {
                setSystemResources(result.resources);
              }
            }
          );
        }

        setUpdateInterval(unsubscribe); // Store unsubscribe function

        return () => {
          if (unsubscribe) unsubscribe();
          if (unsubscribeResources) unsubscribeResources();
          window.electron.system.unsubscribeSystemInfo();
          if (unsubscribeResources) {
            window.electron.system.unsubscribeSystemResources();
          }
        };
      } else {
        // Fallback to polling if events not available (backward compatibility)
        // Reduced from 2s to 5s to match cache TTL
        const interval = setInterval(() => {
          fetchSystemInfo();
        }, 5000);

        setUpdateInterval(interval);

        return () => {
          if (interval) {
            clearInterval(interval);
          }
        };
      }
    } else {
      // Clear interval/subscription when modal closes
      if (updateInterval) {
        if (typeof updateInterval === "function") {
          // It's an unsubscribe function
          updateInterval();
        } else {
          // It's a setInterval
          clearInterval(updateInterval);
        }
        setUpdateInterval(null);
      }
    }
  }, [open]);

  const handleClose = () => {
    if (updateInterval) {
      clearInterval(updateInterval);
      setUpdateInterval(null);
    }
    onClose();
  };

  if (!open) return null;

  return (
    <Dialog
      open={open}
      onClose={handleClose}
      maxWidth="md"
      fullWidth>
      <DialogTitle sx={{ display: "flex", alignItems: "center", gap: 1 }}>
        <InfoIcon /> System Information
      </DialogTitle>
      <DialogContent dividers>
        {loading && !systemInfo ? (
          <Box
            sx={{
              display: "flex",
              justifyContent: "center",
              alignItems: "center",
              py: 4,
            }}>
            <CircularProgress />
          </Box>
        ) : error ? (
          <Box sx={{ py: 2 }}>
            <Typography color="error">{error}</Typography>
          </Box>
        ) : systemInfo ? (
          <Box sx={{ display: "flex", flexDirection: "column", gap: 3 }}>
            {/* System Overview */}
            <Paper sx={{ p: 2, bgcolor: "background.paper" }}>
              <Typography
                variant="h6"
                sx={{ mb: 2, display: "flex", alignItems: "center", gap: 1 }}>
                <InfoIcon fontSize="small" /> System Overview
              </Typography>
              <Grid
                container
                spacing={2}>
                <Grid
                  item
                  xs={6}>
                  <Typography
                    variant="caption"
                    color="text.secondary">
                    Platform
                  </Typography>
                  <Typography
                    variant="body2"
                    fontWeight={500}>
                    {systemInfo.platform} ({systemInfo.arch})
                  </Typography>
                </Grid>
                <Grid
                  item
                  xs={6}>
                  <Typography
                    variant="caption"
                    color="text.secondary">
                    Hostname
                  </Typography>
                  <Typography
                    variant="body2"
                    fontWeight={500}>
                    {systemInfo.hostname}
                  </Typography>
                </Grid>
                <Grid
                  item
                  xs={6}>
                  <Typography
                    variant="caption"
                    color="text.secondary">
                    OS Type
                  </Typography>
                  <Typography
                    variant="body2"
                    fontWeight={500}>
                    {systemInfo.type} {systemInfo.release}
                  </Typography>
                </Grid>
                <Grid
                  item
                  xs={6}>
                  <Typography
                    variant="caption"
                    color="text.secondary">
                    Uptime
                  </Typography>
                  <Typography
                    variant="body2"
                    fontWeight={500}>
                    {formatUptime(systemInfo.uptime)}
                  </Typography>
                </Grid>
              </Grid>
            </Paper>

            {/* CPU Information */}
            <Paper sx={{ p: 2, bgcolor: "background.paper" }}>
              <Typography
                variant="h6"
                sx={{ mb: 2, display: "flex", alignItems: "center", gap: 1 }}>
                <CpuIcon fontSize="small" /> CPU Information
              </Typography>
              <Box sx={{ mb: 2 }}>
                <Box
                  sx={{
                    display: "flex",
                    justifyContent: "space-between",
                    mb: 1,
                  }}>
                  <Typography variant="body2">CPU Usage</Typography>
                  <Typography
                    variant="body2"
                    fontWeight={600}>
                    {systemInfo.cpu.usage.toFixed(1)}%
                  </Typography>
                </Box>
                <LinearProgress
                  variant="determinate"
                  value={systemInfo.cpu.usage}
                  color={
                    systemInfo.cpu.usage > 80
                      ? "error"
                      : systemInfo.cpu.usage > 60
                      ? "warning"
                      : "primary"
                  }
                  sx={{ height: 8, borderRadius: 1 }}
                />
              </Box>
              <Grid
                container
                spacing={2}>
                <Grid
                  item
                  xs={6}>
                  <Typography
                    variant="caption"
                    color="text.secondary">
                    Model
                  </Typography>
                  <Typography
                    variant="body2"
                    fontWeight={500}>
                    {systemInfo.cpu.model}
                  </Typography>
                </Grid>
                <Grid
                  item
                  xs={3}>
                  <Typography
                    variant="caption"
                    color="text.secondary">
                    Cores
                  </Typography>
                  <Typography
                    variant="body2"
                    fontWeight={500}>
                    {systemInfo.cpu.cores}
                  </Typography>
                </Grid>
                <Grid
                  item
                  xs={3}>
                  <Typography
                    variant="caption"
                    color="text.secondary">
                    Speed
                  </Typography>
                  <Typography
                    variant="body2"
                    fontWeight={500}>
                    {systemInfo.cpu.speed} MHz
                  </Typography>
                </Grid>
                <Grid
                  item
                  xs={4}>
                  <Typography
                    variant="caption"
                    color="text.secondary">
                    Load Average (1min)
                  </Typography>
                  <Typography
                    variant="body2"
                    fontWeight={500}>
                    {systemInfo.loadAverage["1min"].toFixed(2)}
                  </Typography>
                </Grid>
                <Grid
                  item
                  xs={4}>
                  <Typography
                    variant="caption"
                    color="text.secondary">
                    Load Average (5min)
                  </Typography>
                  <Typography
                    variant="body2"
                    fontWeight={500}>
                    {systemInfo.loadAverage["5min"].toFixed(2)}
                  </Typography>
                </Grid>
                <Grid
                  item
                  xs={4}>
                  <Typography
                    variant="caption"
                    color="text.secondary">
                    Load Average (15min)
                  </Typography>
                  <Typography
                    variant="body2"
                    fontWeight={500}>
                    {systemInfo.loadAverage["15min"].toFixed(2)}
                  </Typography>
                </Grid>
              </Grid>
            </Paper>

            {/* Memory Information */}
            <Paper sx={{ p: 2, bgcolor: "background.paper" }}>
              <Typography
                variant="h6"
                sx={{ mb: 2, display: "flex", alignItems: "center", gap: 1 }}>
                <MemoryIcon fontSize="small" /> Memory Information
              </Typography>
              <Box sx={{ mb: 2 }}>
                <Box
                  sx={{
                    display: "flex",
                    justifyContent: "space-between",
                    mb: 1,
                  }}>
                  <Typography variant="body2">Memory Usage</Typography>
                  <Typography
                    variant="body2"
                    fontWeight={600}>
                    {systemInfo.memory.usage.toFixed(1)}%
                  </Typography>
                </Box>
                <LinearProgress
                  variant="determinate"
                  value={systemInfo.memory.usage}
                  color={
                    systemInfo.memory.usage > 80
                      ? "error"
                      : systemInfo.memory.usage > 60
                      ? "warning"
                      : "primary"
                  }
                  sx={{ height: 8, borderRadius: 1 }}
                />
              </Box>
              <Grid
                container
                spacing={2}>
                <Grid
                  item
                  xs={4}>
                  <Typography
                    variant="caption"
                    color="text.secondary">
                    Total
                  </Typography>
                  <Typography
                    variant="body2"
                    fontWeight={500}>
                    {formatBytes(systemInfo.memory.total)}
                  </Typography>
                </Grid>
                <Grid
                  item
                  xs={4}>
                  <Typography
                    variant="caption"
                    color="text.secondary">
                    Used
                  </Typography>
                  <Typography
                    variant="body2"
                    fontWeight={500}
                    color="error.main">
                    {formatBytes(systemInfo.memory.used)}
                  </Typography>
                </Grid>
                <Grid
                  item
                  xs={4}>
                  <Typography
                    variant="caption"
                    color="text.secondary">
                    Free
                  </Typography>
                  <Typography
                    variant="body2"
                    fontWeight={500}
                    color="success.main">
                    {formatBytes(systemInfo.memory.free)}
                  </Typography>
                </Grid>
              </Grid>
            </Paper>

            {/* GPU Information */}
            {systemResources && systemResources.gpu && (
              <Paper sx={{ p: 2, bgcolor: "background.paper" }}>
                <Typography
                  variant="h6"
                  sx={{ mb: 2, display: "flex", alignItems: "center", gap: 1 }}>
                  <GpuIcon fontSize="small" /> GPU Information
                </Typography>
                {systemResources.gpu.available !== false &&
                systemResources.gpu.memoryTotal > 0 ? (
                  <>
                    {systemResources.gpu.utilization !== undefined && (
                      <Box sx={{ mb: 2 }}>
                        <Box
                          sx={{
                            display: "flex",
                            justifyContent: "space-between",
                            mb: 1,
                          }}>
                          <Typography variant="body2">
                            GPU Utilization
                          </Typography>
                          <Typography
                            variant="body2"
                            fontWeight={600}>
                            {systemResources.gpu.utilization.toFixed(1)}%
                          </Typography>
                        </Box>
                        <LinearProgress
                          variant="determinate"
                          value={systemResources.gpu.utilization}
                          color={
                            systemResources.gpu.utilization > 80
                              ? "error"
                              : systemResources.gpu.utilization > 60
                              ? "warning"
                              : "primary"
                          }
                          sx={{ height: 8, borderRadius: 1 }}
                        />
                      </Box>
                    )}
                    <Grid
                      container
                      spacing={2}>
                      {systemResources.gpu.name && (
                        <Grid
                          item
                          xs={12}>
                          <Typography
                            variant="caption"
                            color="text.secondary">
                            Name
                          </Typography>
                          <Typography
                            variant="body2"
                            fontWeight={500}>
                            {systemResources.gpu.name}
                          </Typography>
                        </Grid>
                      )}
                      {systemResources.gpu.type && (
                        <Grid
                          item
                          xs={6}>
                          <Typography
                            variant="caption"
                            color="text.secondary">
                            Type
                          </Typography>
                          <Typography
                            variant="body2"
                            fontWeight={500}>
                            {systemResources.gpu.type}
                          </Typography>
                        </Grid>
                      )}
                      {(systemResources.gpu.type || "").toLowerCase().includes("cuda") ? (
                        <Grid item xs={12}>
                          <Typography
                            variant="caption"
                            color="primary.main"
                            sx={{ fontStyle: "italic" }}>
                            {t("models.localHfGpuTip", {
                              defaultValue:
                                "Local fine-tuning and Local HF inference run on this GPU."
                            })}
                          </Typography>
                        </Grid>
                      ) : null}
                      {systemResources.gpu.memoryTotal > 0 && (
                        <>
                          <Grid
                            item
                            xs={4}>
                            <Typography
                              variant="caption"
                              color="text.secondary">
                              Total VRAM
                            </Typography>
                            <Typography
                              variant="body2"
                              fontWeight={500}>
                              {formatBytes(systemResources.gpu.memoryTotal)}
                            </Typography>
                          </Grid>
                          {systemResources.gpu.memoryUsed > 0 && (
                            <>
                              <Grid
                                item
                                xs={4}>
                                <Typography
                                  variant="caption"
                                  color="text.secondary">
                                  Used VRAM
                                </Typography>
                                <Typography
                                  variant="body2"
                                  fontWeight={500}
                                  color="error.main">
                                  {formatBytes(systemResources.gpu.memoryUsed)}
                                </Typography>
                              </Grid>
                              <Grid
                                item
                                xs={4}>
                                <Typography
                                  variant="caption"
                                  color="text.secondary">
                                  Free VRAM
                                </Typography>
                                <Typography
                                  variant="body2"
                                  fontWeight={500}
                                  color="success.main">
                                  {formatBytes(
                                    systemResources.gpu.memoryTotal -
                                      systemResources.gpu.memoryUsed
                                  )}
                                </Typography>
                              </Grid>
                            </>
                          )}
                        </>
                      )}
                    </Grid>
                  </>
                ) : (
                  <Box sx={{ py: 1 }}>
                    <Typography
                      variant="body2"
                      color="text.secondary">
                      {systemResources.gpu === null
                        ? "No GPU detected"
                        : "GPU information not available"}
                    </Typography>
                    <Typography
                      variant="caption"
                      color="text.secondary"
                      sx={{ mt: 1, display: "block" }}>
                      {systemResources.gpu === null &&
                        "The system only tried nvidia-smi. If you have a non-NVIDIA GPU or nvidia-smi is not installed, it will not be detected."}
                    </Typography>
                    <Typography
                      variant="caption"
                      color="primary.main"
                      sx={{ mt: 1, display: "block" }}>
                      {t("models.localHfGpuNoteUnavailable", {
                        defaultValue:
                          "No NVIDIA GPU detected. This node can drive a cudawebDC cluster but cannot host blocks or train locally."
                      })}
                    </Typography>
                  </Box>
                )}
              </Paper>
            )}

            {/* Network Interfaces */}
            {systemInfo.networkInterfaces &&
              Object.keys(systemInfo.networkInterfaces).length > 0 && (
                <Paper sx={{ p: 2, bgcolor: "background.paper" }}>
                  <Typography
                    variant="h6"
                    sx={{
                      mb: 2,
                      display: "flex",
                      alignItems: "center",
                      gap: 1,
                    }}>
                    <NetworkIcon fontSize="small" /> Network Interfaces
                  </Typography>
                  <Box
                    sx={{ display: "flex", flexDirection: "column", gap: 1 }}>
                    {Object.entries(systemInfo.networkInterfaces).map(
                      ([name, interfaces]) => (
                        <Box
                          key={name}
                          sx={{ mb: 1 }}>
                          <Typography
                            variant="subtitle2"
                            fontWeight={600}
                            sx={{ mb: 0.5 }}>
                            {name}
                          </Typography>
                          {interfaces.map((iface, idx) => (
                            <Box
                              key={idx}
                              sx={{ ml: 2, mb: 0.5 }}>
                              <Box
                                sx={{
                                  display: "flex",
                                  gap: 1,
                                  flexWrap: "wrap",
                                }}>
                                {iface.address && (
                                  <Chip
                                    label={`${iface.family}: ${iface.address}`}
                                    size="small"
                                    variant="outlined"
                                  />
                                )}
                                {iface.netmask && (
                                  <Chip
                                    label={`Netmask: ${iface.netmask}`}
                                    size="small"
                                    variant="outlined"
                                  />
                                )}
                                {iface.mac && (
                                  <Chip
                                    label={`MAC: ${iface.mac}`}
                                    size="small"
                                    variant="outlined"
                                  />
                                )}
                                {iface.internal !== undefined && (
                                  <Chip
                                    label={
                                      iface.internal ? "Internal" : "External"
                                    }
                                    size="small"
                                    color={
                                      iface.internal ? "default" : "primary"
                                    }
                                  />
                                )}
                              </Box>
                            </Box>
                          ))}
                        </Box>
                      )
                    )}
                  </Box>
                </Paper>
              )}

            {/* Last Update Time */}
            <Box sx={{ display: "flex", justifyContent: "flex-end" }}>
              <Typography
                variant="caption"
                color="text.secondary">
                Last updated:{" "}
                {new Date(systemInfo.timestamp).toLocaleTimeString()}
              </Typography>
            </Box>
          </Box>
        ) : null}
      </DialogContent>
      <DialogActions>
        <Button onClick={handleClose}>{t("common.close", "Close")}</Button>
      </DialogActions>
    </Dialog>
  );
}
