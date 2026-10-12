'use client';

/**
 * The organization's connection mode: PAIR, PAIR + Tailscale, Tailscale only.
 *
 * The selector sits at the top right of the Organization tab; the card below
 * it says what each half needs on this machine - NVIDIA PAIR for the local
 * network, a Tailscale address for everywhere else. See lib/network/modes.js.
 */

import { useCallback, useEffect, useState } from 'react';
import {
  Alert, Box, Button, Card, CardContent, Chip, Stack, ToggleButton, ToggleButtonGroup, Typography
} from '@mui/material';
import WifiIcon from '@mui/icons-material/Wifi';
import { toast } from 'sonner';

import { NETWORK_MODES, modeAllows, networkMode } from '@/lib/network/modes';

export function useNetworkConnection(onModeChanged) {
  const [info, setInfo] = useState(null);
  const [saving, setSaving] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const res = await fetch('/api/network', { cache: 'no-store' });
      setInfo(await res.json());
    } catch {
      setInfo(null);
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const setMode = async (mode) => {
    if (!mode || mode === info?.mode) return;
    setSaving(true);
    try {
      const res = await fetch('/api/network', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode })
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
      toast.success(`Connection: ${networkMode(mode).label}. Machines switch on their next heartbeat.`);
      await refresh();
      onModeChanged?.();
    } catch (err) {
      toast.error(`Could not change the connection: ${err.message}`);
    } finally {
      setSaving(false);
    }
  };

  return { info, saving, setMode, refresh };
}

export function ConnectionModeSelect({ info, saving, setMode }) {
  return (
    <ToggleButtonGroup
      size="small"
      exclusive
      color="primary"
      value={info?.mode || null}
      disabled={saving || !info?.coordinator}
      onChange={(_, mode) => setMode(mode)}
      aria-label="Connection"
    >
      {/* title, not Tooltip: the group injects selection props into its direct children. */}
      {NETWORK_MODES.map((m) => (
        <ToggleButton key={m.id} value={m.id} title={m.summary} sx={{ px: 1.5, textTransform: 'none' }}>
          {m.label}
        </ToggleButton>
      ))}
    </ToggleButtonGroup>
  );
}

function StatusRow({ label, ok, text, action }) {
  return (
    <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap" useFlexGap>
      <Typography variant="body2" sx={{ minWidth: 150, fontWeight: 600 }}>
        {label}
      </Typography>
      <Chip size="small" color={ok ? 'success' : 'default'} variant={ok ? 'filled' : 'outlined'} label={ok ? 'ready' : 'not ready'} />
      <Typography variant="body2" color="text.secondary">
        {text}
      </Typography>
      <Box sx={{ flexGrow: 1 }} />
      {action}
    </Stack>
  );
}

export function ConnectionStatusCard({ info, refresh }) {
  const [registering, setRegistering] = useState(false);
  if (!info) return null;

  const mode = networkMode(info.mode);
  const usesLan = modeAllows(info.mode, 'lan');
  const usesTailscale = modeAllows(info.mode, 'overlay');
  const pair = info.pair || {};

  const servePair = async () => {
    setRegistering(true);
    try {
      const res = await fetch('/api/pair', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'register' })
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok || !body.ok) throw new Error(body.error || `HTTP ${res.status}`);
      toast.success('cudaweb is registered with PAIR. Restart NVIDIA PAIR to pick it up.');
      refresh();
    } catch (err) {
      toast.error(err.message);
    } finally {
      setRegistering(false);
    }
  };

  const pairText = !pair.installed
    ? 'Not installed on this machine (github.com/NVIDIA/Personal-AI-Router). The local network path works without it.'
    : !pair.running
      ? 'Installed but not running - start NVIDIA PAIR.'
      : pair.registered
        ? 'Running; PAIR devices on this network can use cudaweb models.'
        : 'Running. Serve cudaweb through PAIR so PAIR devices on this network can use its models.';

  return (
    <Card variant="outlined" sx={{ mb: 3 }}>
      <CardContent>
        <Stack direction="row" spacing={1} alignItems="center" sx={{ mb: 1 }}>
          <WifiIcon fontSize="small" color="action" />
          <Typography variant="subtitle1" fontWeight={600}>
            Connection: {mode?.label}
          </Typography>
        </Stack>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
          {mode?.summary}
        </Typography>

        {!info.coordinator && (
          <Alert severity="info" sx={{ mb: 2 }}>
            The coordinator on this machine is still starting; the connection can be changed once it answers.
          </Alert>
        )}

        <Stack spacing={1.25}>
          {usesLan && (
            <>
              <StatusRow
                label="Local network"
                ok={Boolean(info.lan)}
                text={info.lan ? `${info.lan.address} (${info.lan.interface})` : 'No local network address on this machine.'}
              />
              <StatusRow
                label="NVIDIA PAIR"
                ok={Boolean(pair.running)}
                text={pairText}
                action={
                  pair.running && !pair.registered ? (
                    <Button size="small" variant="outlined" onClick={servePair} disabled={registering}>
                      {registering ? 'Registering…' : 'Serve cudaweb through PAIR'}
                    </Button>
                  ) : null
                }
              />
            </>
          )}
          {usesTailscale && (
            <StatusRow
              label="Tailscale"
              ok={Boolean(info.tailscale)}
              text={
                info.tailscale
                  ? `${info.tailscale.address} - machines on other networks reach this one here.`
                  : 'No Tailscale address. Install Tailscale and sign in to reach machines on other networks.'
              }
            />
          )}
        </Stack>

        {pair.running && pair.registered === false && usesLan && (
          <Typography variant="caption" color="text.secondary" display="block" sx={{ mt: 1.5 }}>
            Serving through PAIR takes PAIR&apos;s LM Studio slot on this machine; undo it under API Manager &gt; NVIDIA PAIR.
          </Typography>
        )}
      </CardContent>
    </Card>
  );
}
