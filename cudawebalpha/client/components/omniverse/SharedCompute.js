'use client';

/**
 * Omniverse shared computation: sharded batch jobs across the cluster.
 *
 *   WorkerCard     - whether THIS machine takes shards (the owner's consent),
 *                    what it is running, what it has finished
 *   JobsPanel      - create a job on this machine's coordinator and follow it
 *
 * Omniverse does not split one viewport across machines; batch work does
 * split. A job is one Isaac Sim Python script run once per shard, each shard
 * on a consenting machine. See cudawebDC/src/cudawebdc/coordinator/jobs.py.
 */

import { useCallback, useEffect, useState } from 'react';
import {
  Alert, Box, Button, Chip, Collapse, FormControlLabel, IconButton, LinearProgress, Paper, Stack,
  Switch, Table, TableBody, TableCell, TableHead, TableRow, TextField, Tooltip, Typography
} from '@mui/material';
import ExpandLessIcon from '@mui/icons-material/ExpandLess';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import { toast } from 'sonner';

// A starting point, not a tested pipeline: Replicator's API moves between
// Isaac Sim releases. It shows the contract every job script follows.
export const EXAMPLE_SCRIPT = `# cudaweb batch job - Isaac Sim Replicator synthetic data (EXAMPLE).
# Every shard runs this same script with its own slice:
#   --shard i --num-shards N --output DIR   (also CUDAWEB_SHARD_INDEX,
#   CUDAWEB_SHARD_COUNT, CUDAWEB_OUTPUT_DIR). Write results under --output.
# Adapt the Replicator calls to your Isaac Sim version before a real run.
import argparse

parser = argparse.ArgumentParser()
parser.add_argument("--shard", type=int, default=0)
parser.add_argument("--num-shards", type=int, default=1)
parser.add_argument("--output", default="_out")
parser.add_argument("--frames", type=int, default=50)
args, _ = parser.parse_known_args()

from isaacsim import SimulationApp
simulation_app = SimulationApp({"headless": True})

import omni.replicator.core as rep

# A different seed per shard, so every machine renders different frames.
rep.set_global_seed(1000 + args.shard)

with rep.new_layer():
    camera = rep.create.camera(position=(0, 0, 1000))
    render_product = rep.create.render_product(camera, (1024, 1024))
    shapes = rep.create.group([
        rep.create.torus(semantics=[("class", "torus")]),
        rep.create.sphere(semantics=[("class", "sphere")]),
        rep.create.cube(semantics=[("class", "cube")]),
    ])
    with rep.trigger.on_frame(num_frames=args.frames):
        with shapes:
            rep.modify.pose(
                position=rep.distribution.uniform((-300, -300, -100), (300, 300, 100)),
                rotation=rep.distribution.uniform((0, -180, 0), (0, 180, 0)),
            )
    writer = rep.WriterRegistry.get("BasicWriter")
    writer.initialize(output_dir=args.output, rgb=True, bounding_box_2d_tight=True)
    writer.attach([render_product])

rep.orchestrator.run_until_complete()
simulation_app.close()
print(f"shard {args.shard + 1}/{args.num_shards}: wrote {args.frames} frames to {args.output}")
`;

function bytes(n) {
  if (typeof n !== 'number') return '-';
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

const STATE_COLOR = { done: 'success', failed: 'error', cancelled: 'default', running: 'info', claimed: 'info', pending: 'default', queued: 'default' };

export function WorkerCard() {
  const [status, setStatus] = useState(null);
  const [confirming, setConfirming] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/omniverse/worker', { cache: 'no-store' });
      setStatus(await res.json());
    } catch (_) {
      /* next poll */
    }
  }, []);

  useEffect(() => {
    load();
    const t = setInterval(load, 4000);
    return () => clearInterval(t);
  }, [load]);

  const setEnabled = async (enabled) => {
    const res = await fetch('/api/omniverse/worker', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled })
    });
    setStatus(await res.json());
    setConfirming(false);
    toast.success(enabled ? 'This machine now takes Omniverse jobs' : 'This machine no longer takes Omniverse jobs');
  };

  if (!status) return <Paper variant="outlined" sx={{ p: 2, mt: 2 }}><LinearProgress /></Paper>;
  const cur = status.current;

  return (
    <Paper variant="outlined" sx={{ p: 2, mt: 2 }}>
      <Stack direction="row" justifyContent="space-between" alignItems="center">
        <Typography variant="h6" fontWeight={600}>This machine takes jobs</Typography>
        <FormControlLabel
          control={<Switch checked={Boolean(status.enabled)} onChange={(e) => (e.target.checked ? setConfirming(true) : setEnabled(false))} />}
          label={status.enabled ? 'On' : 'Off'}
        />
      </Stack>
      {confirming && (
        <Alert severity="warning" sx={{ mt: 1 }}
          action={<Stack direction="row" spacing={1}>
            <Button size="small" onClick={() => setConfirming(false)}>Cancel</Button>
            <Button size="small" variant="contained" onClick={() => setEnabled(true)}>Allow</Button>
          </Stack>}>
          Allowing this lets your organization&apos;s cudawebDC admin run Python scripts in Isaac Sim on this machine, using
          its GPU and disk. Turn it off at any time; a running shard is stopped when cudaweb quits.
        </Alert>
      )}
      <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap sx={{ mt: 1 }}>
        <Chip size="small" label={status.joined ? 'joined a cluster' : 'not in a cluster'} color={status.joined ? 'success' : 'default'} variant="outlined" />
        <Chip size="small" label={status.isaacSim ? `${status.isaacSim.name} ${status.isaacSim.version || ''}` : 'no Isaac Sim'} color={status.isaacSim ? 'success' : 'default'} variant="outlined" />
        {status.streaming && <Chip size="small" label="streaming - jobs wait" color="warning" variant="outlined" />}
      </Stack>
      {status.note && <Typography variant="caption" color="text.secondary" display="block" sx={{ mt: 1 }}>{status.note}</Typography>}
      {status.enabled && !cur && status.waitingBecause && (
        <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>Waiting: {status.waitingBecause}.</Typography>
      )}
      {status.lastError && <Typography variant="caption" color="error" display="block" sx={{ mt: 1 }}>{status.lastError}</Typography>}

      {cur && (
        <Box sx={{ mt: 1.5 }}>
          <Typography variant="body2"><b>Running:</b> {cur.name} - shard {cur.shard + 1} of {cur.numShards}, {bytes(cur.outputSoFar?.bytes)} written so far</Typography>
          <LinearProgress sx={{ my: 1 }} />
          <Paper variant="outlined" sx={{ p: 1, maxHeight: 160, overflow: 'auto', bgcolor: 'action.hover' }}>
            <Typography component="pre" sx={{ m: 0, fontFamily: 'monospace', fontSize: 11.5, whiteSpace: 'pre-wrap' }}>{(cur.log || []).join('\n') || '(starting)'}</Typography>
          </Paper>
        </Box>
      )}
      {status.history?.length > 0 && (
        <Table size="small" sx={{ mt: 1 }}>
          <TableHead><TableRow><TableCell>Job</TableCell><TableCell>Shard</TableCell><TableCell>Result</TableCell><TableCell>Output here</TableCell></TableRow></TableHead>
          <TableBody>
            {status.history.slice(0, 5).map((h) => (
              <TableRow key={`${h.jobId}-${h.shard}-${h.finishedAt}`}>
                <TableCell>{h.name}</TableCell>
                <TableCell>{h.shard + 1}/{h.numShards}</TableCell>
                <TableCell><Chip size="small" variant="outlined" label={h.state} color={STATE_COLOR[h.state]} /></TableCell>
                <TableCell sx={{ wordBreak: 'break-all' }}><Typography variant="caption">{h.outputFiles} files, {bytes(h.outputBytes)} - {h.outputDir}</Typography></TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </Paper>
  );
}

function JobRow({ job, onCancel }) {
  const [open, setOpen] = useState(false);
  const total = job.shards.length;
  const done = job.counts?.done || 0;
  const active = (job.counts?.running || 0) + (job.counts?.claimed || 0);
  const outBytes = job.shards.reduce((sum, s) => sum + (s.outputBytes || 0), 0);
  return (
    <>
      <TableRow hover>
        <TableCell padding="checkbox"><IconButton size="small" onClick={() => setOpen((v) => !v)}>{open ? <ExpandLessIcon /> : <ExpandMoreIcon />}</IconButton></TableCell>
        <TableCell><Typography variant="body2" fontWeight={600}>{job.name}</Typography><Typography variant="caption" color="text.secondary">{new Date(job.createdAt * 1000).toLocaleString()}</Typography></TableCell>
        <TableCell><Chip size="small" label={job.status} color={STATE_COLOR[job.status]} /></TableCell>
        <TableCell sx={{ minWidth: 140 }}>
          <Typography variant="caption">{done}/{total} done{active ? ` · ${active} running` : ''}</Typography>
          <LinearProgress variant="determinate" value={(100 * done) / total} sx={{ height: 5, borderRadius: 3 }} />
        </TableCell>
        <TableCell>{bytes(outBytes)}</TableCell>
        <TableCell align="right">
          {['queued', 'running'].includes(job.status) && <Button size="small" color="warning" onClick={() => onCancel(job)}>Cancel</Button>}
        </TableCell>
      </TableRow>
      <TableRow>
        <TableCell colSpan={6} sx={{ py: 0, borderBottom: open ? undefined : 'none' }}>
          <Collapse in={open}>
            <Table size="small" sx={{ my: 1 }}>
              <TableHead><TableRow><TableCell>Shard</TableCell><TableCell>Machine</TableCell><TableCell>State</TableCell><TableCell>Output (on that machine)</TableCell><TableCell>Note</TableCell></TableRow></TableHead>
              <TableBody>
                {job.shards.map((s) => (
                  <TableRow key={s.index}>
                    <TableCell>{s.index + 1}</TableCell>
                    <TableCell>{s.hostname || '-'}</TableCell>
                    <TableCell><Chip size="small" variant="outlined" label={s.state} color={STATE_COLOR[s.state]} /></TableCell>
                    <TableCell sx={{ wordBreak: 'break-all' }}><Typography variant="caption">{s.outputFiles != null ? `${s.outputFiles} files, ${bytes(s.outputBytes)}` : ''}{s.outputPath ? ` - ${s.outputPath}` : ''}</Typography></TableCell>
                    <TableCell sx={{ wordBreak: 'break-word' }}><Typography variant="caption">{s.message || ''}{s.attempts > 1 ? ` (attempt ${s.attempts})` : ''}</Typography></TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Collapse>
        </TableCell>
      </TableRow>
    </>
  );
}

export function JobsPanel() {
  const [data, setData] = useState(null);
  const [form, setForm] = useState({ name: 'Synthetic data', shards: 4, args: '', script: '' });
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/omniverse/jobs', { cache: 'no-store' });
      setData(await res.json());
    } catch (err) {
      setData({ jobs: [], workers: [], error: err.message });
    }
  }, []);

  useEffect(() => {
    load();
    const t = setInterval(load, 4000);
    return () => clearInterval(t);
  }, [load]);

  const submit = async () => {
    setBusy(true);
    try {
      const res = await fetch('/api/omniverse/jobs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: form.name,
          shards: Number(form.shards),
          script: form.script,
          args: form.args.trim() ? form.args.trim().split(/\s+/) : []
        })
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
      toast.success(`${body.job.name}: ${body.job.shards.length} shards queued`);
      load();
    } catch (err) {
      toast.error(err.message);
    } finally {
      setBusy(false);
    }
  };

  const cancel = async (job) => {
    const res = await fetch(`/api/omniverse/jobs/${job.id}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'cancel' })
    });
    if (!res.ok) toast.error('Could not cancel');
    load();
  };

  const workers = data?.workers || [];

  return (
    <Paper variant="outlined" sx={{ p: 2, mt: 2 }}>
      <Typography variant="h6" fontWeight={600}>Shared computation</Typography>
      <Typography variant="body2" color="text.secondary" gutterBottom>
        Omniverse renders a scene on one GPU; it does not split one viewport across computers. Batch work does split: a job
        here is one Isaac Sim script run as N shards, each on a machine in your cluster that has switched &quot;takes jobs&quot; on.
        Results stay on the machine that made them.
      </Typography>
      {data?.error && <Alert severity="info" sx={{ my: 1 }}>{data.error}</Alert>}
      <Alert severity={workers.length ? 'success' : 'warning'} sx={{ my: 1 }}>
        {workers.length
          ? `${workers.length} approved machine(s) enrolled in this machine's coordinator (${workers.filter((w) => w.connected).length} online now): ${workers.map((w) => `${w.hostname}${w.connected ? '' : ' (offline)'}`).join(', ')}. Shards go to those that take jobs and have Isaac Sim; an offline machine picks up work when it returns.`
          : "No other machines are enrolled in this machine's coordinator, so jobs created here have nowhere to run. Create jobs on your organization admin's machine."}
      </Alert>

      <Stack spacing={1.2} sx={{ mt: 1 }}>
        <Stack direction={{ xs: 'column', md: 'row' }} spacing={1}>
          <TextField size="small" label="Job name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} sx={{ flex: 2 }} />
          <TextField size="small" type="number" label="Shards" value={form.shards} inputProps={{ min: 1, max: 256 }}
            onChange={(e) => setForm({ ...form, shards: e.target.value })} sx={{ flex: 1 }} />
          <TextField size="small" label="Extra arguments" placeholder="--frames 200" value={form.args}
            onChange={(e) => setForm({ ...form, args: e.target.value })} sx={{ flex: 2 }} />
        </Stack>
        <TextField label="Isaac Sim Python script" multiline minRows={6} maxRows={18} value={form.script}
          onChange={(e) => setForm({ ...form, script: e.target.value })}
          InputProps={{ sx: { fontFamily: 'monospace', fontSize: 12.5 } }}
          helperText="Runs with Isaac Sim's python on each machine: script --shard i --num-shards N --output DIR [extra arguments]." />
        <Stack direction="row" spacing={1}>
          <Button variant="contained" disabled={busy || !form.script.trim()} onClick={submit}>Queue job</Button>
          <Tooltip title="A Replicator synthetic-data example to adapt - not a tested pipeline">
            <Button onClick={() => setForm({ ...form, script: EXAMPLE_SCRIPT })}>Insert example</Button>
          </Tooltip>
        </Stack>
      </Stack>

      {data?.jobs?.length > 0 && (
        <Table size="small" sx={{ mt: 2 }}>
          <TableHead><TableRow><TableCell padding="checkbox" /><TableCell>Job</TableCell><TableCell>Status</TableCell><TableCell>Progress</TableCell><TableCell>Output</TableCell><TableCell /></TableRow></TableHead>
          <TableBody>{data.jobs.map((job) => <JobRow key={job.id} job={job} onCancel={cancel} />)}</TableBody>
        </Table>
      )}
    </Paper>
  );
}
