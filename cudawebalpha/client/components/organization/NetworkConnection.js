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
  Alert, Box, Card, CardContent, Chip, Stack, ToggleButton, ToggleButtonGroup, Typography
} from '@mui/material';
import WifiIcon from '@mui/icons-material/Wifi';
import HubIcon from '@mui/icons-material/Hub';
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

  // Polled: NVIDIA PAIR's state changes outside cudaweb (machines paired or
  // removed, its Ollama switched off) and this card must follow it.
  useEffect(() => {
    refresh();
    const timer = setInterval(refresh, 15000);
    return () => clearInterval(timer);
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

export function ConnectionStatusCard({ info }) {
  if (!info) return null;

  const mode = networkMode(info.mode);
  const usesLan = modeAllows(info.mode, 'lan');
  const usesTailscale = modeAllows(info.mode, 'overlay');
  const pair = info.pair || {};
  const machines = pair.cluster?.members?.length || 0;

  // PAIR works with cudaweb through Ollama; LM Studio is not part of it.
  const pairText = !pair.installed
    ? 'Not installed on this machine (github.com/NVIDIA/Personal-AI-Router). The local network path works without it.'
    : !pair.running
      ? 'Installed but not running - start NVIDIA PAIR.'
      : !pair.ready
        ? "Running, but PAIR's Ollama is not answering - turn on the Ollama engine in NVIDIA PAIR."
        : pair.cluster
          ? `Running over Ollama in cluster "${pair.cluster.name}" with ${machines} machine${machines === 1 ? '' : 's'}; ` +
            'cudaweb follows its membership (below).'
          : 'Running over Ollama. Pair this machine with others in NVIDIA PAIR to share models across them.';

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
              <StatusRow label="NVIDIA PAIR" ok={Boolean(pair.ready)} text={pairText} />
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
      </CardContent>
    </Card>
  );
}

const RUNS_LABEL = {
  cudaweb: 'cudaweb',
  'cudaweb-older': 'cudaweb (older build)',
  'pair-only': 'PAIR only'
};

/**
 * NVIDIA PAIR's cluster, and where each of its machines stands in cudaweb.
 *
 * cudaweb follows PAIR: one cudaweb machine in the cluster hosts, and every
 * other cudaweb machine joins it automatically by proving PAIR membership
 * (lib/pair/cluster.js). Machines that run only PAIR - an Apple Mac running
 * alphaweb, for one - are reached through PAIR's Ollama instead.
 */
export function PairClusterCard() {
  const [data, setData] = useState(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/pair/cluster', { cache: 'no-store' });
      setData(await res.json());
    } catch {
      setData(null);
    }
  }, []);

  useEffect(() => {
    load();
    const timer = setInterval(load, 15000);
    return () => clearInterval(timer);
  }, [load]);

  if (!data?.cluster) return null;

  const standing = (m) => {
    if (m.isHost && m.isSelf) return { label: 'hosts cudaweb', color: 'primary' };
    if (m.isHost) return { label: 'hosts cudaweb', color: 'primary' };
    if (m.runs === 'pair-only') return { label: "via PAIR's Ollama", color: 'default' };
    if (m.cudawebNode?.connected) return { label: 'in this network', color: 'success' };
    if (m.cudawebNode) return { label: `in this network (${m.cudawebNode.state})`, color: 'warning' };
    if (m.runs === 'cudaweb-older') return { label: 'needs the update to join', color: 'warning' };
    return { label: 'joining…', color: 'default' };
  };

  return (
    <Card variant="outlined" sx={{ mb: 3 }}>
      <CardContent>
        <Stack direction="row" spacing={1} alignItems="center" sx={{ mb: 1 }}>
          <HubIcon fontSize="small" color="action" />
          <Typography variant="subtitle1" fontWeight={600}>
            NVIDIA PAIR cluster: {data.cluster.name || data.cluster.id}
          </Typography>
        </Stack>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
          cudaweb follows this cluster. {data.host ? `${data.host.isSelf ? 'This machine' : data.host.name} hosts cudaweb; ` : ''}
          other cudaweb machines in it join automatically, and leave when PAIR removes them. Machines running
          only PAIR are used through PAIR&apos;s Ollama.
        </Typography>
        <Stack spacing={1}>
          {data.members.map((m) => {
            const s = standing(m);
            return (
              <Stack key={m.uuid} direction="row" spacing={1} alignItems="center" flexWrap="wrap" useFlexGap>
                <Typography variant="body2" sx={{ minWidth: 190, fontWeight: 600 }}>
                  {m.name}
                  {m.isSelf ? ' (this machine)' : ''}
                </Typography>
                <Typography variant="body2" color="text.secondary" sx={{ minWidth: 120 }}>
                  {m.ip || 'local'}
                </Typography>
                <Chip size="small" variant="outlined" label={RUNS_LABEL[m.runs] || m.runs} />
                <Chip size="small" color={s.color} variant={s.color === 'default' ? 'outlined' : 'filled'} label={s.label} />
              </Stack>
            );
          })}
        </Stack>
      </CardContent>
    </Card>
  );
}
