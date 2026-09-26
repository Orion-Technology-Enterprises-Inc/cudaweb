'use client';

import { useEffect, useState } from 'react';

import BootstrapProgressDialog from './BootstrapProgressDialog';

export default function BootstrapProgressProvider() {
  const [open, setOpen] = useState(false);
  const [progress, setProgress] = useState(null);
  // Once the runtime has come up, this dialog has nothing left to say. The
  // main process keeps emitting progress for later checks, and without this
  // the dialog reappeared over a working app and took the keyboard with it.
  const [runtimeSettled, setRuntimeSettled] = useState(false);

  useEffect(() => {
    // Only run in Electron environment
    if (typeof window === "undefined" || !window.electron) {
      return;
    }

    // IMPROVEMENT 1: Pre-open dialog immediately to show "Initializing..." state
    // This provides immediate feedback before bootstrap starts
    const checkRuntimeStatus = async () => {
      try {
        if (window.electron.runtime?.checkReady) {
          const ready = await window.electron.runtime.checkReady();
          if (ready) {
            setRuntimeSettled(true);
          } else {
            // Runtime not ready - show dialog immediately
            setOpen(true);
            setProgress({
              type: "stdout",
              data: "Checking Python environment...",
            });
          }
        }
      } catch (error) {
        console.error(
          "[BootstrapProgressProvider] Error checking runtime:",
          error,
        );
        // Show dialog anyway if check fails (might be starting)
        setOpen(true);
        setProgress({
          type: "stdout",
          data: "Initializing Python environment setup...",
        });
      }
    };

    // Check immediately on mount
    checkRuntimeStatus();

    const handleBootstrapProgress = (data) => {
      console.log("[BootstrapProgressProvider] Received progress:", data);

      // After the runtime is ready, progress messages are noise - they must
      // not put a modal back over an app the user is working in.
      if (runtimeSettled) return;

      // Open dialog when first progress is received (if not already open)
      if (!open) {
        setOpen(true);
      }

      setProgress(data);
    };

    const handleBootstrapComplete = () => {
      console.log("[BootstrapProgressProvider] Bootstrap completed");
      // IMPROVEMENT 8: Show success state longer (3 seconds instead of 2)
      // This gives users time to see the completion message and summary
      setTimeout(() => {
        setOpen(false);
        setProgress(null);
      }, 3000);
    };

    // Listen for bootstrap progress events using the runtime API
    let unsubscribeProgress;
    if (window.electron.runtime?.onBootstrapProgress) {
      unsubscribeProgress = window.electron.runtime.onBootstrapProgress(
        handleBootstrapProgress,
      );
    }

    // Check periodically if runtime becomes ready (bootstrap completed)
    // Use longer interval to reduce validation load (10 seconds instead of 2)
    let checkInterval;
    let checkCount = 0;
    let lastReadyState = false;
    if (window.electron.runtime?.checkReady) {
      checkInterval = setInterval(async () => {
        try {
          checkCount++;
          const ready = await window.electron.runtime.checkReady();

          // Only log state changes to reduce noise
          if (ready !== lastReadyState) {
            console.log(
              `[BootstrapProgressProvider] Runtime ready state changed: ${lastReadyState} → ${ready} (check ${checkCount})`,
            );
            lastReadyState = ready;
          }

          if (ready) {
            // Stop polling as soon as the runtime is up, whether or not the
            // progress dialog was ever shown. Gating this on `open` meant that
            // a machine whose runtime was already ready - the common case after
            // the first run - kept polling for the full five minutes, and every
            // poll spawned another torch import.
            console.log(
              `[BootstrapProgressProvider] Runtime ready after ${checkCount} checks`,
            );
            setRuntimeSettled(true);
            if (open) handleBootstrapComplete();
            clearInterval(checkInterval);
          } else if (checkCount > 30) {
            // After 30 checks (300 seconds = 5 minutes), assume something is wrong and close anyway
            // The main process will handle errors
            console.warn(
              "[BootstrapProgressProvider] Runtime check taking too long, closing dialog",
            );
            handleBootstrapComplete();
            clearInterval(checkInterval);
          }
        } catch (error) {
          console.error(
            "[BootstrapProgressProvider] Error checking runtime:",
            error,
          );
        }
      }, 10000); // Check every 10 seconds to reduce validation load
    }

    return () => {
      if (unsubscribeProgress) {
        unsubscribeProgress();
      }
      if (checkInterval) {
        clearInterval(checkInterval);
      }
    };
  }, [open, runtimeSettled]);

  return <BootstrapProgressDialog open={open} progress={progress} />;
}
