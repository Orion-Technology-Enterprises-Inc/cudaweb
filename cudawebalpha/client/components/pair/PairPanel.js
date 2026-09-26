'use client';

/**
 * NVIDIA PAIR on this machine, and cudaweb's place in it.
 *
 * Two relationships, shown separately because they are independent:
 *
 *   cudaweb USES PAIR   - the "NVIDIA PAIR (router)" provider sends requests
 *                         to PAIR's facades on this machine, and PAIR routes
 *                         them to whichever paired PC or DGX Spark has the model.
 *   cudaweb IS AN ENGINE - PAIR routes requests to cudaweb, in the slot it
 *                         otherwise gives LM Studio. Opt-in, because it takes
 *                         that slot, and PAIR must be restarted to notice.
 */

import { useCallback, useEffect, useState } from 'react';
import { Alert, Box, Button, Chip, CircularProgress, Paper, Stack, Typography } from '@mui/material';
import RefreshIcon from '@mui/icons-material/Refresh';
import { toast } from 'sonner';

function Flag({ ok, yes, no }) {
  return <Chip size="small" color={ok ? 'success' : 'default'} label={ok ? yes : no} variant={ok ? 'filled' : 'outlined'} />;
}

export default function PairPanel() {
  const [status, setStatus] = useState(null);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/pair', { cache: 'no-store' });
      setStatus(await res.json());
    } catch (err) {
      setStatus({ error: err.message });
    }
  }, []);

  useEffect(() => {
    load();
    const timer = setInterval(load, 15000);
    return () => clearInterval(timer);
  }, [load]);

  const act = async (action) => {
    setBusy(true);
    try {
      const res = await fetch('/api/pair', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action })
      });
      const data = await res.json();
      if (!data.ok) throw new Error(data.error || `HTTP ${res.status}`);
      toast.success(
        action === 'register'
          ? 'cudaweb registered with PAIR. Restart NVIDIA PAIR so it loads the engine.'
          : 'cudaweb unregistered. Restart NVIDIA PAIR to return the slot to LM Studio.'
      );
      if (data.status) setStatus((s) => ({ ...s, ...data.status }));
    } catch (err) {
      toast.error(err.message);
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  };

  if (!status) {
    return (
      <Paper variant="outlined" sx={{ p: 2, mb: 2 }}>
        <CircularProgress size={18} />
      </Paper>
    );
  }

  const engine = status.cudawebEngine || {};

  return (
    <Paper variant="outlined" sx={{ p: 2, mb: 2 }}>
      <Stack direction="row" alignItems="center" justifyContent="space-between" sx={{ mb: 1 }}>
        <Box>
          <Typography variant="h6" fontWeight={600}>
            NVIDIA PAIR
          </Typography>
          <Typography variant="body2" color="text.secondary">
            Personal AI Router pairs RTX PCs and DGX Sparks on one network and routes each request
            to a machine that has the model. cudaweb can use it, and can be one of its engines.
          </Typography>
        </Box>
        <Button size="small" startIcon={<RefreshIcon />} onClick={load}>
          Refresh
        </Button>
      </Stack>

      {status.error ? (
        <Alert severity="warning">Could not read PAIR status: {status.error}</Alert>
      ) : (
        <Stack spacing={1.5}>
          <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap>
            <Flag ok={status.installed} yes="PAIR installed" no="PAIR not installed" />
            <Flag ok={status.running} yes="PAIR running" no="PAIR not answering" />
            <Flag ok={engine.answering} yes="cudaweb engine up" no="cudaweb engine down" />
            <Flag ok={engine.registered} yes="registered with PAIR" no="not registered" />
          </Stack>

          <Typography variant="body2">
            <b>Use PAIR:</b> the <i>NVIDIA PAIR (router)</i> provider sends to{' '}
            <code>{status.openai?.url}</code>
            {status.openai?.answering ? ` (${status.openai.models.length} models)` : ' (not answering)'}. The Ollama
            provider on <code>{status.ollama?.url}</code> is routed by PAIR too when PAIR is running.
          </Typography>

          <Typography variant="body2">
            <b>Be an engine:</b> PAIR reaches cudaweb at <code>{engine.url}</code>
            {engine.answering ? `, offering ${engine.models.length} model(s)` : ''}. Whatever cudaweb has
            loaded - on this machine or split across machines over Tailscale - becomes available to every
            PAIR-paired device.
          </Typography>

          {!status.installed && (
            <Alert severity="info">
              PAIR is not installed for this user. It is free from NVIDIA
              (nvidia.com/en-us/ai-on-rtx/personal-ai-router) for Windows 11 and Linux, including DGX OS.
            </Alert>
          )}

          {status.installed && !engine.registered && !confirming && (
            <Box>
              <Button variant="contained" disabled={busy || !status.executable} onClick={() => setConfirming(true)}>
                Serve cudaweb through PAIR
              </Button>
              {!status.executable && (
                <Typography variant="caption" color="text.secondary" sx={{ ml: 1 }}>
                  Available in the installed app.
                </Typography>
              )}
            </Box>
          )}

          {confirming && (
            <Alert
              severity="warning"
              action={
                <Stack direction="row" spacing={1}>
                  <Button size="small" onClick={() => setConfirming(false)} disabled={busy}>
                    Cancel
                  </Button>
                  <Button size="small" variant="contained" onClick={() => act('register')} disabled={busy}>
                    Register
                  </Button>
                </Stack>
              }
            >
              PAIR currently routes to Ollama and LM Studio only, so cudaweb takes the LM Studio slot on this
              machine. LM Studio will not be used through PAIR here until you unregister. Restart NVIDIA
              PAIR afterwards.
            </Alert>
          )}

          {engine.registered && (
            <Box>
              <Button color="warning" variant="outlined" disabled={busy} onClick={() => act('unregister')}>
                Stop serving through PAIR
              </Button>
              <Typography variant="caption" color="text.secondary" display="block" sx={{ mt: 0.5 }}>
                Manifest: {engine.manifestPath}
              </Typography>
            </Box>
          )}
        </Stack>
      )}
    </Paper>
  );
}
