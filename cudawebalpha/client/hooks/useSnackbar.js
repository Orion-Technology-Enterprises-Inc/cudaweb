'use client';

import { useCallback } from 'react';
import { toast } from 'sonner';

/**
 * Legacy notification hook, kept so existing call sites keep working.
 *
 * It used to render its own MUI Snackbar, which put messages in a different
 * place and style from the app-wide sonner toasts. It now forwards to sonner;
 * `SnackbarComponent` renders nothing and can be removed from callers.
 */
export const useSnackbar = () => {
  const showMessage = useCallback((message, severity = 'info') => {
    const show = toast[severity] || toast;
    show(message);
  }, []);

  const showSuccess = useCallback(message => toast.success(message), []);
  const showError = useCallback(message => toast.error(message), []);
  const showInfo = useCallback(message => toast.info(message), []);
  const showWarning = useCallback(message => toast.warning(message), []);
  const SnackbarComponent = useCallback(() => null, []);

  return {
    showMessage,
    showSuccess,
    showError,
    // Older callers use this name; it was never exported, so their error paths threw.
    showErrorMessage: showError,
    showInfo,
    showWarning,
    SnackbarComponent
  };
};
