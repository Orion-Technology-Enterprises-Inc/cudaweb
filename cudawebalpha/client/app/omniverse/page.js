'use client';

/**
 * Omniverse - run NVIDIA Omniverse apps (Isaac Sim, Kit apps) on the GPU
 * machine that has them and use them from another device.
 *
 * The app runs headless here and streams over WebRTC (TCP 49100 signaling,
 * UDP 47998 media). A viewer on another device connects to one of this
 * machine's addresses - a Tailscale address works from any network in the
 * tailnet, which is how a laptop elsewhere uses a workstation's GPU.
 *
 * Starting apps is local to this machine. The cluster panel shows what every
 * other cudaweb machine has and is streaming, so you know where to connect.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert, Box, Button, Checkbox, Chip, Collapse, Divider, FormControlLabel, Grid, IconButton,
  LinearProgress, MenuItem, Paper, Stack, Table, TableBody, TableCell, TableHead, TableRow,
  TextField, Tooltip, Typography
} from '@mui/material';
import ContentCopyIcon from '@mui/icons-material/ContentCopy';
import DeleteIcon from '@mui/icons-material/Delete';
import RefreshIcon from '@mui/icons-material/Refresh';
import ViewInArIcon from '@mui/icons-material/ViewInAr';
import { toast } from 'sonner';

const POLL_MS = 3000;

function copy(text) {
  navigator.clipboard?.writeText(text);
  toast.success('Copied');
}

function CommandLine({ text }) {
  return (
    <Paper variant="outlined" sx={{ p: 1, pr: 5, position: 'relative', bgcolor: 'action.hover', overflowX: 'auto' }}>
      <Typography component="pre" sx={{ m: 0, fontFamily: 'monospace', fontSize: 12.5, whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}>
        {text}
      </Typography>
      <IconButton size="small" onClick={() => copy(text)} sx={{ position: 'absolute', top: 4, right: 4 }} aria-label="Copy">
        <ContentCopyIcon fontSize="small" />
      </IconButton>
    </Paper>
  );
}

function duration(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`;
  return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
}

function SessionPanel({ session, onStop, now }) {
  const [showLog, setShowLog] = useState(false);
  if (!session) return null;
  const endpoint = session.publicIp || '<this machine>';
  const stateChip = session.running
    ? session.listening
      ? <Chip size="small" color="success" label="streaming - ready for a viewer" />
      : <Chip size="small" color="warning" label="starting (first launch can take several minutes)" />
    : <Chip size="small" label={`stopped${session.exitCode !== null ? ` (exit ${session.exitCode})` : ''}`} />;

  return (
    <Paper variant="outlined" sx={{ p: 2, mt: 2 }}>
      <Stack direction="row" justifyContent="space-between" alignItems="center" spacing={1}>
        <Box>
          <Typography variant="h6" fontWeight={600}>
            {session.appName}{session.appVersion ? ` ${session.appVersion}` : ''}
          </Typography>
          <Stack direction="row" spacing={1} alignItems="center" sx={{ mt: 0.5 }}>
            {stateChip}
            <Typography variant="caption" color="text.secondary">
              {session.running ? `up ${duration(now - session.startedAt)}` : ''}
            </Typography>
          </Stack>
        </Box>
        {session.running && <Button color="warning" variant="outlined" onClick={onStop}>Stop</Button>}
      </Stack>

      {session.running && (
        <>
          <Divider sx={{ my: 2 }} />
          <Typography variant="subtitle2" gutterBottom>Connect a viewer (one at a time)</Typography>
          <Typography variant="body2" gutterBottom>
            Server address: <b style={{ fontFamily: 'monospace' }}>{endpoint}</b> - signaling TCP {session.signalPort}, media UDP {session.streamPort}.
          </Typography>
          <Typography variant="body2" component="div">
            <ul style={{ margin: '4px 0 8px 18px', padding: 0 }}>
              <li><b>Isaac Sim:</b> open NVIDIA&apos;s <i>Isaac Sim WebRTC Streaming Client</i> (Windows, macOS, Linux) on the viewing device and enter <code>{endpoint}</code>.</li>
              <li><b>Kit apps from kit-app-template:</b> NVIDIA&apos;s web viewer sample, pointed at <code>{endpoint}</code> port {session.signalPort}.</li>
              <li>The viewing device must reach this address: same network, or both on your Tailscale.</li>
            </ul>
          </Typography>
        </>
      )}

      <Button size="small" sx={{ mt: 1 }} onClick={() => setShowLog((v) => !v)}>{showLog ? 'Hide' : 'Show'} app output</Button>
      <Collapse in={showLog}>
        <Paper variant="outlined" sx={{ p: 1, mt: 1, maxHeight: 260, overflow: 'auto', bgcolor: 'action.hover' }}>
          <Typography component="pre" sx={{ m: 0, fontFamily: 'monospace', fontSize: 11.5, whiteSpace: 'pre-wrap' }}>
            {(session.log || []).join('\n') || '(no output yet)'}
          </Typography>
        </Paper>
        <Typography variant="caption" color="text.secondary" sx={{ wordBreak: 'break-all' }}>Command: {session.command}</Typography>
      </Collapse>
    </Paper>
  );
}

export default function OmniversePage() {
  const [local, setLocal] = useState(null);
  const [cluster, setCluster] = useState(null);
  const [error, setError] = useState(null);
  const [address, setAddress] = useState('');
  const [acceptEula, setAcceptEula] = useState(false);
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState({ name: '', launcher: '', args: '', appendStreamArgs: true });
  const [now, setNow] = useState(Date.now());

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/omniverse', { cache: 'no-store' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      setLocal(data);
      setError(null);
    } catch (err) {
      setError(err.message);
    }
  }, []);

  const loadCluster = useCallback(async () => {
    try {
      const res = await fetch('/api/omniverse/cluster', { cache: 'no-store' });
      setCluster(await res.json());
    } catch (err) {
      setCluster({ nodes: [], coordinatorError: err.message });
    }
  }, []);

  useEffect(() => {
    load();
    loadCluster();
    const t1 = setInterval(load, POLL_MS);
    const t2 = setInterval(loadCluster, 15000);
    const clock = setInterval(() => setNow(Date.now()), 1000);
    return () => { clearInterval(t1); clearInterval(t2); clearInterval(clock); };
  }, [load, loadCluster]);

  useEffect(() => {
    if (!address && local?.addresses?.length) setAddress(local.addresses[0].address);
  }, [local, address]);

  const session = local?.session;
  const streaming = session?.running;
  const hasRtx = useMemo(() => (local?.gpus || []).some((g) => /RTX|Quadro|GB10|A\d{2,4}|L\d{2}/i.test(g.name || '')), [local]);

  const start = async (app) => {
    setBusy(true);
    try {
      const res = await fetch('/api/omniverse/session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ appId: app.id, publicIp: address || undefined, acceptEula })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      toast.success(`${app.name} starting - it streams once it has loaded`);
      load();
    } catch (err) {
      toast.error(err.message);
    } finally {
      setBusy(false);
    }
  };

  const stop = async () => {
    const res = await fetch('/api/omniverse/session', { method: 'DELETE' });
    if (!res.ok) toast.error('Could not stop the stream');
    load();
  };

  const addApp = async () => {
    try {
      const res = await fetch('/api/omniverse/apps', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(form)
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      toast.success(`${data.app.name} added`);
      setAdding(false);
      setForm({ name: '', launcher: '', args: '', appendStreamArgs: true });
      load();
    } catch (err) {
      toast.error(err.message);
    }
  };

  const removeApp = async (app) => {
    const res = await fetch(`/api/omniverse/apps?id=${encodeURIComponent(app.id)}`, { method: 'DELETE' });
    if (!res.ok) toast.error('Could not remove');
    load();
  };

  const isWin = (local?.platform || '').startsWith('win32');
  const firewall = isWin
    ? 'New-NetFirewallRule -DisplayName "Omniverse stream (TCP 49100)" -Direction Inbound -Protocol TCP -LocalPort 49100 -RemoteAddress LocalSubnet,100.64.0.0/10 -Action Allow\n' +
      'New-NetFirewallRule -DisplayName "Omniverse stream (UDP 47998)" -Direction Inbound -Protocol UDP -LocalPort 47998 -RemoteAddress LocalSubnet,100.64.0.0/10 -Action Allow'
    : 'for src in 10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 100.64.0.0/10; do\n' +
      '  sudo ufw allow from $src to any port 49100 proto tcp\n' +
      '  sudo ufw allow from $src to any port 47998 proto udp\n' +
      'done';

  return (
    <Box sx={{ p: 3, maxWidth: 1400, mx: 'auto' }}>
      <Stack direction="row" alignItems="center" justifyContent="space-between" sx={{ mb: 1 }}>
        <Stack direction="row" spacing={1.5} alignItems="center">
          <ViewInArIcon fontSize="large" color="primary" />
          <Box>
            <Typography variant="h4" fontWeight={600}>Omniverse</Typography>
            <Typography variant="body2" color="text.secondary">
              Run NVIDIA Omniverse apps - Isaac Sim, USD Composer and other Kit apps - on the GPU machine that has them,
              and use them from any other device over your network or Tailscale.
            </Typography>
          </Box>
        </Stack>
        <Button startIcon={<RefreshIcon />} onClick={() => { load(); loadCluster(); }}>Refresh</Button>
      </Stack>

      {error && <Alert severity="error" sx={{ my: 2 }}>{error}</Alert>}
      {!local && !error && <LinearProgress sx={{ my: 2 }} />}

      {local && (
        <Grid container spacing={2} sx={{ mt: 1 }}>
          <Grid item xs={12} lg={7}>
            <Paper variant="outlined" sx={{ p: 2 }}>
              <Stack direction="row" justifyContent="space-between" alignItems="center">
                <Typography variant="h6" fontWeight={600}>This machine - {local.hostname}</Typography>
                <Typography variant="caption" color="text.secondary">
                  {(local.gpus || []).map((g) => g.name).join(', ') || 'no NVIDIA GPU detected'}
                </Typography>
              </Stack>
              {(local.platform || '').startsWith('linux-arm64') && (
                <Alert severity="info" sx={{ mt: 1 }}>
                  This is an arm64 Linux machine (such as DGX Spark). Isaac Sim runs here, but NVIDIA does not support
                  livestreaming on DGX Spark, so streams from this machine may not start. It can still view streams from
                  other machines, and it is well suited to headless batch work.
                </Alert>
              )}
              {!hasRtx && (
                <Alert severity="warning" sx={{ mt: 1 }}>
                  Omniverse apps need an NVIDIA RTX-class GPU. Without one this machine can still view streams from others.
                </Alert>
              )}

              <TextField size="small" select fullWidth sx={{ mt: 2 }} label="Address viewers will use to reach this machine"
                value={address} onChange={(e) => setAddress(e.target.value)} disabled={streaming}
                helperText="A 100.x Tailscale address works from any network in your tailnet; a LAN address only on this network.">
                {(local.addresses || []).map((a) => (
                  <MenuItem key={a.address} value={a.address}>
                    {a.address} · {a.kind === 'overlay' ? 'Tailscale / overlay' : 'LAN'} ({a.interface})
                  </MenuItem>
                ))}
              </TextField>
              <FormControlLabel sx={{ mt: 1 }}
                control={<Checkbox checked={acceptEula} onChange={(e) => setAcceptEula(e.target.checked)} />}
                label={<Typography variant="body2">I have read and accept the NVIDIA Omniverse / Isaac Sim license agreement (needed for a headless first run - Isaac Sim cannot ask on screen).</Typography>}
              />

              <Table size="small" sx={{ mt: 1 }}>
                <TableHead>
                  <TableRow><TableCell>App</TableCell><TableCell>Version</TableCell><TableCell>Location</TableCell><TableCell align="right" /></TableRow>
                </TableHead>
                <TableBody>
                  {local.apps.length === 0 && (
                    <TableRow><TableCell colSpan={4}>
                      <Typography variant="body2" color="text.secondary">
                        No Omniverse apps found. Isaac Sim is looked for in {isWin ? 'C:\\isaacsim, %USERPROFILE%\\isaacsim' : '~/isaacsim, /isaac-sim'} and old Launcher folders.
                        Installed somewhere else, or using a Kit app? Add it below.
                      </Typography>
                    </TableCell></TableRow>
                  )}
                  {local.apps.map((app) => (
                    <TableRow key={app.id}>
                      <TableCell>
                        <Typography variant="body2" fontWeight={600}>{app.name}</Typography>
                        <Typography variant="caption" color="text.secondary">{app.kind === 'isaac-sim' ? 'found automatically' : 'added'}</Typography>
                      </TableCell>
                      <TableCell>{app.version || '-'}</TableCell>
                      <TableCell sx={{ wordBreak: 'break-all', maxWidth: 280 }}><Typography variant="caption">{app.launcher}</Typography></TableCell>
                      <TableCell align="right" sx={{ whiteSpace: 'nowrap' }}>
                        <Button size="small" variant="contained" disabled={busy || streaming} onClick={() => start(app)}>Stream</Button>
                        {app.source === 'added' && (
                          <Tooltip title="Forget this app (files stay)"><IconButton size="small" onClick={() => removeApp(app)}><DeleteIcon fontSize="small" /></IconButton></Tooltip>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>

              <Button size="small" sx={{ mt: 1 }} onClick={() => setAdding((v) => !v)}>{adding ? 'Cancel' : 'Add a Kit app or another install'}</Button>
              <Collapse in={adding}>
                <Stack spacing={1.2} sx={{ mt: 1 }}>
                  <TextField size="small" label="Name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
                  <TextField size="small" label="Full path to the launcher"
                    placeholder={isWin ? 'C:\\my-kit-app\\_build\\windows-x86_64\\release\\my_company.my_usd_composer_streaming.kit.bat' : '/home/me/isaacsim/isaac-sim.streaming.sh'}
                    value={form.launcher} onChange={(e) => setForm({ ...form, launcher: e.target.value })} />
                  <TextField size="small" label="Extra arguments (optional)" placeholder="--no-window"
                    value={form.args} onChange={(e) => setForm({ ...form, args: e.target.value })} />
                  <FormControlLabel control={<Checkbox checked={form.appendStreamArgs} onChange={(e) => setForm({ ...form, appendStreamArgs: e.target.checked })} />}
                    label={<Typography variant="body2">Add cudaweb&apos;s stream settings (ports and address) to the command</Typography>} />
                  <Box><Button variant="outlined" size="small" onClick={addApp} disabled={!form.launcher.trim()}>Add app</Button></Box>
                </Stack>
              </Collapse>
            </Paper>

            <SessionPanel session={session} onStop={stop} now={now} />
          </Grid>

          <Grid item xs={12} lg={5}>
            <Paper variant="outlined" sx={{ p: 2 }}>
              <Typography variant="h6" fontWeight={600} gutterBottom>Across your cluster</Typography>
              {!cluster && <LinearProgress />}
              {cluster?.coordinatorError && <Alert severity="info">{cluster.coordinatorError}</Alert>}
              {cluster?.nodes?.length > 0 && (
                <Table size="small">
                  <TableHead><TableRow><TableCell>Machine</TableCell><TableCell>Omniverse</TableCell></TableRow></TableHead>
                  <TableBody>
                    {cluster.nodes.map((n) => {
                      const ov = n.omniverse;
                      const s = ov?.session;
                      return (
                        <TableRow key={n.id}>
                          <TableCell>
                            <Typography variant="body2" fontWeight={600}>{n.hostname}{n.isSelf ? ' (this machine)' : ''}</Typography>
                            <Typography variant="caption" color="text.secondary">{n.gpuName} · {n.dataAddress || 'no address'}</Typography>
                          </TableCell>
                          <TableCell>
                            {n.error && <Typography variant="caption" color="text.secondary">{n.error}</Typography>}
                            {ov && (ov.apps.length
                              ? <Typography variant="body2">{ov.apps.map((a) => `${a.name}${a.version ? ` ${a.version}` : ''}`).join(', ')}</Typography>
                              : <Typography variant="caption" color="text.secondary">no Omniverse apps</Typography>)}
                            {s?.running && (
                              <Chip size="small" color={s.listening ? 'success' : 'warning'} sx={{ mt: 0.5 }}
                                label={s.listening ? `streaming ${s.appName} - connect to ${s.publicIp || n.dataAddress?.split(':')[0]}` : `starting ${s.appName}`} />
                            )}
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              )}
              <Typography variant="caption" color="text.secondary" display="block" sx={{ mt: 1 }}>
                Streams are started on the machine that runs them. To use a machine elsewhere, start its stream there
                (or ask its owner) and connect your viewer to the address shown.
              </Typography>
            </Paper>

            <Paper variant="outlined" sx={{ p: 2, mt: 2 }}>
              <Typography variant="h6" fontWeight={600} gutterBottom>Let viewers in</Typography>
              <Typography variant="body2" gutterBottom>
                The streaming app needs TCP 49100 and UDP 47998 open on this machine for your private network and Tailscale.
                {isWin ? ' Windows usually asks the first time the app streams - choose Allow. Or run in an administrator PowerShell:' : ' With ufw enabled:'}
              </Typography>
              <CommandLine text={firewall} />
            </Paper>

            <Paper variant="outlined" sx={{ p: 2, mt: 2 }}>
              <Typography variant="h6" fontWeight={600} gutterBottom>Shared computation - next</Typography>
              <Typography variant="body2" color="text.secondary">
                Omniverse renders a scene on one machine; it does not split one viewport across computers. What does share
                well is batch work - synthetic data generation and simulation runs - spread across every GPU in the cluster.
                That is the next step for this tab.
              </Typography>
            </Paper>
          </Grid>
        </Grid>
      )}
    </Box>
  );
}
