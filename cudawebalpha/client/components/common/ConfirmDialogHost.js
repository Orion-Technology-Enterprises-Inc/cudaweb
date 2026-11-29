'use client';

import { Button, Dialog, DialogActions, DialogContent, DialogContentText, DialogTitle } from '@mui/material';
import { useEffect, useState } from 'react';

/**
 * Themed replacement for window.confirm().
 *
 *   if (!(await confirmAction('Delete this file?', { destructive: true }))) return;
 *
 * Native confirm/alert dialogs render as an unstyled OS popup titled
 * "localhost:1717 says..." inside the desktop app. This keeps the same
 * one-line call shape, so call sites only gain an `await`. The host is mounted
 * once in app/layout.js.
 */

let openDialog = null;
const pending = [];

export function confirmAction(message, options = {}) {
  return new Promise(resolve => {
    const request = { message, resolve, ...options };
    if (openDialog) openDialog(request);
    else pending.push(request);
  });
}

export default function ConfirmDialogHost() {
  const [request, setRequest] = useState(null);

  useEffect(() => {
    openDialog = setRequest;
    if (pending.length) setRequest(pending.shift());
    return () => {
      openDialog = null;
    };
  }, []);

  const close = answer => {
    request?.resolve(answer);
    setRequest(pending.length ? pending.shift() : null);
  };

  return (
    <Dialog open={Boolean(request)} onClose={() => close(false)} maxWidth="xs" fullWidth>
      <DialogTitle sx={{ fontWeight: 700 }}>{request?.title || 'Are you sure?'}</DialogTitle>
      <DialogContent>
        <DialogContentText sx={{ whiteSpace: 'pre-line' }}>{request?.message}</DialogContentText>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2 }}>
        <Button onClick={() => close(false)}>{request?.cancelText || 'Cancel'}</Button>
        <Button
          variant="contained"
          color={request?.destructive ? 'error' : 'primary'}
          onClick={() => close(true)}
          autoFocus>
          {request?.confirmText || (request?.destructive ? 'Delete' : 'Confirm')}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
