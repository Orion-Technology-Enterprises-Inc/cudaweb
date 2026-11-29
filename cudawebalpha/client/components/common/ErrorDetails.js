'use client';

import { Alert, AlertTitle, Box, Button, Collapse } from '@mui/material';
import { useState } from 'react';

/**
 * A readable error with the technical text one click away.
 *
 * Raw errors (Prisma, fetch, Python tracebacks) are useful to support and
 * meaningless to everyone else; dumping them inline made pages look broken
 * even when the rest of the page was fine. The full text stays available and
 * copyable for a bug report.
 */
export default function ErrorDetails({ title, message, details, severity = 'warning', onRetry, sx }) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const text = typeof details === 'string' ? details : details ? JSON.stringify(details, null, 2) : '';

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard can be unavailable (permissions); the text is still visible.
    }
  };

  return (
    <Alert
      severity={severity}
      sx={{ alignItems: 'flex-start', '& .MuiAlert-message': { width: '100%', minWidth: 0 }, ...sx }}
      action={
        onRetry ? (
          <Button color="inherit" size="small" onClick={onRetry}>
            Retry
          </Button>
        ) : null
      }>
      {title && <AlertTitle>{title}</AlertTitle>}
      {message}
      {text && (
        <>
          <Box sx={{ mt: 0.5 }}>
            <Button size="small" color="inherit" onClick={() => setOpen(v => !v)} sx={{ px: 0.5, minWidth: 0 }}>
              {open ? 'Hide details' : 'Show details'}
            </Button>
            {open && (
              <Button size="small" color="inherit" onClick={copy} sx={{ ml: 1, px: 0.5, minWidth: 0 }}>
                {copied ? 'Copied' : 'Copy'}
              </Button>
            )}
          </Box>
          <Collapse in={open} unmountOnExit>
            <Box
              component="pre"
              sx={{
                mt: 1,
                p: 1.5,
                maxHeight: 220,
                overflow: 'auto',
                fontSize: '0.75rem',
                fontFamily: '"JetBrains Mono", monospace',
                whiteSpace: 'pre-wrap',
                wordBreak: 'break-word',
                borderRadius: 1,
                bgcolor: 'action.hover'
              }}>
              {text}
            </Box>
          </Collapse>
        </>
      )}
    </Alert>
  );
}
