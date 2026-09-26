'use client';

/**
 * Robotics - NVIDIA Jetson / Orin edge devices connected to this machine.
 *
 * A robot runs python/services/robotics/cudaweb_robot_agent.py, pairs with a
 * one-time code from this page, then checks in every few seconds with
 * telemetry and collects commands. Software on the robot calls
 * http://127.0.0.1:8765/v1 (the agent) and is answered by whatever cudaweb
 * serves here - one GPU, or a model split across machines over Tailscale.
 *
 * Works the same whether this machine runs Windows or Linux: robots only need
 * to reach port 1717, which the installers already open to private networks
 * and Tailscale.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert, Box, Button, Card, CardContent, Chip, Dialog, DialogActions, DialogContent,
  DialogTitle, Divider, Grid, IconButton, LinearProgress, MenuItem, Paper, Stack, Table,
  TableBody, TableCell, TableHead, TableRow, TextField, Tooltip, Typography
} from '@mui/material';
import ContentCopyIcon from '@mui/icons-material/ContentCopy';
import DeleteIcon from '@mui/icons-material/Delete';
import EditIcon from '@mui/icons-material/Edit';
import PrecisionManufacturingIcon from '@mui/icons-material/PrecisionManufacturing';
import RefreshIcon from '@mui/icons-material/Refresh';
import { toast } from 'sonner';

const POLL_MS = 3000;

function copy(text) {
  navigator.clipboard?.writeText(text);
  toast.success('Copied');
}

function ago(ms) {
  if (!ms) return 'never';
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  return `${Math.round(s / 3600)}h ago`;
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

function Meter({ label, value, suffix = '%', max = 100 }) {
  const known = typeof value === 'number';
  return (
    <Box sx={{ minWidth: 0 }}>
      <Stack direction="row" justifyContent="space-between">
        <Typography variant="caption" color="text.secondary">{label}</Typography>
        <Typography variant="caption">{known ? `${Math.round(value * 10) / 10}${suffix}` : '-'}</Typography>
      </Stack>
      <LinearProgress variant="determinate" value={known ? Math.min(100, (value / max) * 100) : 0} sx={{ height: 6, borderRadius: 3 }} />
    </Box>
  );
}

function resultSummary(command) {
  const r = command.result;
  if (!r) return command.status === 'queued' ? 'waiting for the robot to check in' : command.status === 'delivered' ? 'delivered, waiting for an answer' : '';
  if (r.error) return `error: ${r.error}`;
  if (r.pong) return `pong from ${r.hostname || 'robot'}`;
  if (r.text) return `${r.model}: ${r.text.slice(0, 160)}${r.text.length > 160 ? '…' : ''} (${Math.round((r.elapsedMs || 0) / 100) / 10}s)`;
  return JSON.stringify(r).slice(0, 160);
}

function RobotCard({ robot, models, onChanged }) {
  const [prompt, setPrompt] = useState('Describe what a robot should do if its battery is low, in one sentence.');
  const [model, setModel] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [newName, setNewName] = useState(robot.name);

  const t = robot.latest || {};
  const info = robot.info || {};
  const hottest = Object.entries(t.temps || {}).sort((a, b) => b[1] - a[1])[0];
  const memPct = t.memTotalMb ? (100 * (t.memUsedMb || 0)) / t.memTotalMb : null;

  const send = async (type, payload) => {
    setBusy(true);
    try {
      const res = await fetch(`/api/robotics/robots/${robot.id}/commands`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type, payload })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      toast.success(robot.online ? 'Sent - the robot picks it up within a few seconds' : 'Queued - delivered when the robot comes online');
      onChanged();
    } catch (err) {
      toast.error(err.message);
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    const res = await fetch(`/api/robotics/robots/${robot.id}`, { method: 'DELETE' });
    if (res.ok) toast.success(`${robot.name} unpaired`);
    else toast.error('Could not remove');
    setConfirmRemove(false);
    onChanged();
  };

  const rename = async () => {
    const res = await fetch(`/api/robotics/robots/${robot.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: newName })
    });
    if (!res.ok) toast.error('Could not rename');
    setRenaming(false);
    onChanged();
  };

  return (
    <Card variant="outlined">
      <CardContent>
        <Stack direction="row" justifyContent="space-between" alignItems="flex-start" spacing={1}>
          <Box sx={{ minWidth: 0 }}>
            <Stack direction="row" alignItems="center" spacing={1}>
              <Typography variant="h6" fontWeight={600} noWrap>{robot.name}</Typography>
              <Chip size="small" color={robot.online ? 'success' : 'default'} label={robot.online ? 'online' : `offline · ${ago(robot.lastSeen)}`} />
            </Stack>
            <Typography variant="body2" color="text.secondary" noWrap>
              {info.model || 'unknown device'}{info.arch ? ` · ${info.arch}` : ''}
            </Typography>
            <Typography variant="caption" color="text.secondary">
              {info.isJetson ? `JetPack ${info.jetpack || '?'} · L4T ${info.l4t || '?'}` : info.os || ''}
              {info.cuda ? ` · CUDA ${info.cuda}` : ''}
              {info.ros2 ? ` · ROS 2 ${info.ros2}` : ''}
              {robot.address ? ` · ${robot.address}` : ''}
              {info.agentVersion ? ` · agent ${info.agentVersion}` : ''}
            </Typography>
          </Box>
          <Stack direction="row">
            <Tooltip title="Rename"><IconButton size="small" onClick={() => setRenaming(true)}><EditIcon fontSize="small" /></IconButton></Tooltip>
            <Tooltip title="Unpair"><IconButton size="small" onClick={() => setConfirmRemove(true)}><DeleteIcon fontSize="small" /></IconButton></Tooltip>
          </Stack>
        </Stack>

        <Grid container spacing={2} sx={{ mt: 1 }}>
          <Grid item xs={6} md={3}><Meter label="CPU" value={t.cpuPercent} /></Grid>
          <Grid item xs={6} md={3}><Meter label="GPU" value={t.gpuPercent} /></Grid>
          <Grid item xs={6} md={3}><Meter label={t.memTotalMb ? `RAM of ${Math.round(t.memTotalMb / 102.4) / 10} GB` : 'RAM'} value={memPct} /></Grid>
          <Grid item xs={6} md={3}><Meter label={hottest ? `Temp (${hottest[0]})` : 'Temp'} value={hottest ? hottest[1] : null} suffix="°C" max={100} /></Grid>
        </Grid>
        <Typography variant="caption" color="text.secondary" display="block" sx={{ mt: 1 }}>
          {typeof t.powerMw === 'number' ? `Power ${(t.powerMw / 1000).toFixed(1)} W · ` : ''}
          {t.powerMode ? `Power mode ${t.powerMode} · ` : ''}
          telemetry from {t.source || '-'} · last check-in {ago(robot.lastSeen)}
        </Typography>

        <Divider sx={{ my: 2 }} />

        <Stack spacing={1.5}>
          <Stack direction={{ xs: 'column', md: 'row' }} spacing={1}>
            <Button variant="outlined" size="small" disabled={busy} onClick={() => send('ping', {})}>Ping</Button>
            <TextField size="small" fullWidth label="Test prompt (the robot asks this machine's model)" value={prompt} onChange={(e) => setPrompt(e.target.value)} />
            <TextField size="small" select label="Model" value={model} onChange={(e) => setModel(e.target.value)} sx={{ minWidth: 200 }}>
              <MenuItem value="">first loaded model</MenuItem>
              {models.map((m) => <MenuItem key={m} value={m}>{m}</MenuItem>)}
            </TextField>
            <Button variant="contained" size="small" disabled={busy || !prompt.trim()} onClick={() => send('prompt', { prompt, model: model || undefined })}>
              Run
            </Button>
          </Stack>
          <Stack direction={{ xs: 'column', md: 'row' }} spacing={1}>
            <TextField size="small" fullWidth label="Message to robot software (agent /commands, ROS 2 /cudaweb/command)" value={message} onChange={(e) => setMessage(e.target.value)} />
            <Button variant="outlined" size="small" disabled={busy || !message.trim()} onClick={() => { send('message', { text: message }); setMessage(''); }}>
              Send
            </Button>
          </Stack>
        </Stack>

        {robot.commands?.length > 0 && (
          <Table size="small" sx={{ mt: 2 }}>
            <TableHead>
              <TableRow>
                <TableCell>When</TableCell><TableCell>Type</TableCell><TableCell>Status</TableCell><TableCell>Result</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {robot.commands.slice(0, 6).map((c) => (
                <TableRow key={c.id}>
                  <TableCell sx={{ whiteSpace: 'nowrap' }}>{ago(c.createdAt)}</TableCell>
                  <TableCell>{c.type}</TableCell>
                  <TableCell>
                    <Chip size="small" variant="outlined" label={c.status}
                      color={c.status === 'done' ? 'success' : c.status === 'failed' ? 'error' : 'default'} />
                  </TableCell>
                  <TableCell sx={{ wordBreak: 'break-word' }}>{resultSummary(c)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>

      <Dialog open={confirmRemove} onClose={() => setConfirmRemove(false)}>
        <DialogTitle>Unpair {robot.name}?</DialogTitle>
        <DialogContent>
          <Typography variant="body2">Its token stops working immediately. To connect it again, create a new pairing code and run the pair command on the robot.</Typography>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setConfirmRemove(false)}>Cancel</Button>
          <Button color="error" variant="contained" onClick={remove}>Unpair</Button>
        </DialogActions>
      </Dialog>

      <Dialog open={renaming} onClose={() => setRenaming(false)}>
        <DialogTitle>Rename robot</DialogTitle>
        <DialogContent>
          <TextField autoFocus fullWidth sx={{ mt: 1 }} value={newName} onChange={(e) => setNewName(e.target.value)} />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setRenaming(false)}>Cancel</Button>
          <Button variant="contained" onClick={rename}>Save</Button>
        </DialogActions>
      </Dialog>
    </Card>
  );
}

export default function RoboticsPage() {
  const [status, setStatus] = useState(null);
  const [error, setError] = useState(null);
  const [models, setModels] = useState([]);
  const [name, setName] = useState('');
  const [host, setHost] = useState('');
  const [code, setCode] = useState(null);
  const [now, setNow] = useState(Date.now());

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/robotics', { cache: 'no-store' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      setStatus(data);
      setError(null);
    } catch (err) {
      setError(err.message);
    }
  }, []);

  useEffect(() => {
    load();
    const timer = setInterval(load, POLL_MS);
    const clock = setInterval(() => setNow(Date.now()), 1000);
    fetch('/api/cudawebdc/v1/models', { cache: 'no-store' })
      .then((r) => r.json())
      .then((d) => setModels((d.data || []).map((m) => m.id)))
      .catch(() => {});
    return () => {
      clearInterval(timer);
      clearInterval(clock);
    };
  }, [load]);

  // Default to the overlay address: it works from anywhere in the tailnet.
  const endpoints = useMemo(() => (status?.hostEndpoints || []).filter((e) => !e.virtual), [status]);
  useEffect(() => {
    if (!host && endpoints.length) setHost(endpoints[0].endpoint);
  }, [endpoints, host]);

  const createCode = async () => {
    try {
      const res = await fetch('/api/robotics/pair', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      setCode(data);
      load();
    } catch (err) {
      toast.error(err.message);
    }
  };

  const hostForCommand = host || '<this-machine-ip>:1717';
  const installLine =
    `curl -fsSL http://${hostForCommand}/api/robotics/agent -o cudaweb_robot_agent.py && ` +
    `python3 cudaweb_robot_agent.py pair --host ${hostForCommand} --code ${code?.code || '<code>'}`;
  const secondsLeft = code ? Math.max(0, Math.round((code.expiresAt - now) / 1000)) : 0;
  const robots = status?.robots || [];
  const online = robots.filter((r) => r.online).length;

  return (
    <Box sx={{ p: 3, maxWidth: 1400, mx: 'auto' }}>
      <Stack direction="row" alignItems="center" justifyContent="space-between" sx={{ mb: 1 }}>
        <Stack direction="row" spacing={1.5} alignItems="center">
          <PrecisionManufacturingIcon fontSize="large" color="primary" />
          <Box>
            <Typography variant="h4" fontWeight={600}>Robotics</Typography>
            <Typography variant="body2" color="text.secondary">
              Connect NVIDIA Jetson and Orin edge devices to this machine. Robots report live telemetry, take
              commands, and run on the models cudaweb serves - on this GPU or across your cluster.
            </Typography>
          </Box>
        </Stack>
        <Button startIcon={<RefreshIcon />} onClick={load}>Refresh</Button>
      </Stack>

      {error && <Alert severity="error" sx={{ my: 2 }}>{error}</Alert>}

      <Grid container spacing={2} sx={{ mt: 1 }}>
        <Grid item xs={12} lg={5}>
          <Paper variant="outlined" sx={{ p: 2 }}>
            <Typography variant="h6" fontWeight={600} gutterBottom>Connect a device</Typography>
            <Stack spacing={1.5}>
              <TextField size="small" label="Robot name (optional)" value={name} onChange={(e) => setName(e.target.value)} />
              <TextField size="small" select label="Address the robot uses to reach this machine" value={host} onChange={(e) => setHost(e.target.value)}
                helperText="A 100.x Tailscale address works from any network in your tailnet; a LAN address only on this network.">
                {endpoints.map((e) => (
                  <MenuItem key={e.endpoint} value={e.endpoint}>
                    {e.endpoint} · {e.kind === 'overlay' ? 'Tailscale / overlay' : 'LAN'} ({e.interface})
                  </MenuItem>
                ))}
              </TextField>
              <Button variant="contained" onClick={createCode}>Create pairing code</Button>

              {code && (
                <>
                  <Alert severity={secondsLeft ? 'success' : 'warning'}>
                    Code <b style={{ fontFamily: 'monospace', fontSize: 16 }}>{code.code}</b>{' '}
                    {secondsLeft ? `- valid for ${Math.floor(secondsLeft / 60)}:${String(secondsLeft % 60).padStart(2, '0')}, one use` : '- expired, create a new one'}
                  </Alert>
                  <Typography variant="body2"><b>1.</b> On the Jetson, in a terminal:</Typography>
                  <CommandLine text={installLine} />
                  <Typography variant="body2"><b>2.</b> Start it, and keep it running across reboots:</Typography>
                  <CommandLine text="python3 cudaweb_robot_agent.py install-service" />
                  <Typography variant="caption" color="text.secondary">
                    Or run it in the foreground with <code>python3 cudaweb_robot_agent.py run</code>. Needs only Python 3.8+
                    (stock JetPack 5 and 6). The robot opens no ports; it calls this machine on port 1717.
                  </Typography>
                </>
              )}
            </Stack>
          </Paper>

          <Paper variant="outlined" sx={{ p: 2, mt: 2 }}>
            <Typography variant="h6" fontWeight={600} gutterBottom>For software on the robot</Typography>
            <Typography variant="body2" gutterBottom>
              Any OpenAI client on the robot can use this machine&apos;s models through the agent - no key needed:
            </Typography>
            <CommandLine text={'base_url = "http://127.0.0.1:8765/v1"'} />
            <Typography variant="body2" sx={{ mt: 1.5 }} gutterBottom>
              Messages sent from this page arrive at <code>GET http://127.0.0.1:8765/commands?wait=25</code>; answer with{' '}
              <code>POST /commands/&lt;id&gt;/result</code>. ROS 2 robots can use the bridge instead
              (topics <code>/cudaweb/prompt</code>, <code>/cudaweb/response</code>, <code>/cudaweb/command</code>):
            </Typography>
            <CommandLine text={`curl -fsSL "http://${hostForCommand}/api/robotics/agent?file=ros2" -o cudaweb_ros2_bridge.py`} />
          </Paper>
        </Grid>

        <Grid item xs={12} lg={7}>
          <Stack direction="row" justifyContent="space-between" alignItems="center" sx={{ mb: 1 }}>
            <Typography variant="h6" fontWeight={600}>Devices</Typography>
            <Typography variant="body2" color="text.secondary">
              {robots.length ? `${online} of ${robots.length} online` : ''}
            </Typography>
          </Stack>
          {!status && !error && <LinearProgress />}
          {status && robots.length === 0 && (
            <Paper variant="outlined" sx={{ p: 3, textAlign: 'center' }}>
              <Typography color="text.secondary">
                No robots yet. Create a pairing code and run the command on your Jetson.
              </Typography>
            </Paper>
          )}
          <Stack spacing={2}>
            {robots.map((robot) => (
              <RobotCard key={robot.id} robot={robot} models={models} onChanged={load} />
            ))}
          </Stack>
        </Grid>
      </Grid>
    </Box>
  );
}
