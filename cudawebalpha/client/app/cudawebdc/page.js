'use client';

/**
 * cudawebDC — distributed CUDA cluster.
 *
 * Shows the approved devices in this organization that are currently
 * connected, lets a model be loaded either onto this machine alone or spread
 * across the approved nodes, and once loaded gives a chat surface that also
 * accepts documents for the model to read.
 *
 * A machine with a GPU is always shown, coordinator or not: one node IS a
 * valid cluster, and with llama.cpp CPU offload it can run models larger than
 * its VRAM. Only PEER discovery needs the coordinator, so its absence is
 * reported as "no peers yet", not as a failure.
 *
 * Remote nodes are never invented while the coordinator is down — a fake
 * device list is indistinguishable from a real one and would waste an
 * afternoon.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Alert, AlertTitle, Box, Button, Card, CardContent, Chip, CircularProgress,
  Dialog, DialogActions, DialogContent, DialogTitle,
  Divider, FormControl, FormControlLabel, Grid, InputLabel, LinearProgress, MenuItem, Paper,
  Select, Slider, Stack, Switch, Table, TableBody, TableCell, TableContainer,
  TableHead, TableRow, TextField, ToggleButton, ToggleButtonGroup, Tooltip,
  Typography
} from '@mui/material';
import MemoryIcon from '@mui/icons-material/Memory';
import HubIcon from '@mui/icons-material/Hub';
import ComputerIcon from '@mui/icons-material/Computer';
import RefreshIcon from '@mui/icons-material/Refresh';
import DescriptionIcon from '@mui/icons-material/Description';
import SendIcon from '@mui/icons-material/Send';
import UploadFileIcon from '@mui/icons-material/UploadFile';
import LayersIcon from '@mui/icons-material/Layers';
import TuneIcon from '@mui/icons-material/Tune';
import CloudDownloadIcon from '@mui/icons-material/CloudDownload';
import SaveAltIcon from '@mui/icons-material/SaveAlt';
import PlayArrowIcon from '@mui/icons-material/PlayArrow';
import StopIcon from '@mui/icons-material/Stop';
import StorageIcon from '@mui/icons-material/Storage';
import { toast } from 'sonner';

import { saveTranscript } from '@/lib/chat/saveTranscript';

import { MODEL_BY_ID } from '@/constant/finetune-models';
import { canHoldSpans } from '@/lib/cudawebdc/engineNodes';

const COORDINATOR =
  process.env.NEXT_PUBLIC_CUDAWEBDC_COORDINATOR_URL || 'http://127.0.0.1:31330';

function fmtGb(bytes) {
  if (!bytes) return '—';
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
}

/**
 * How a machine's worker reads in one word.
 *
 * States rather than a boolean, because they need different responses: wait,
 * wait considerably longer, look at that machine's runtime, look at its
 * firewall, or go ahead. The tooltip carries the machine's own words.
 */
const BLOCK_SERVER_LABEL = {
  ready: 'ready',
  starting: 'starting',
  'no-runtime': 'installing runtime',
  broken: 'runtime failed',
  unavailable: 'unavailable',
  down: 'not running',
  unreachable: 'unreachable'
};

const BLOCK_SERVER_COLOR = {
  ready: 'success',
  // Starting is not a problem - the load waits for it - so it is not coloured
  // like one.
  starting: 'info',
  'no-runtime': 'warning',
  broken: 'error',
  unavailable: 'error',
  down: 'warning',
  unreachable: 'error'
};

export default function CudawebDCPage() {
  const [nodes, setNodes] = useState([]);
  const [clusterError, setClusterError] = useState(null);
  const [hasLocalGpu, setHasLocalGpu] = useState(false);
  // Why this machine cannot share compute, when it cannot. The nodes route has
  // always returned this and nothing rendered it, so a machine whose GPU was
  // not detected simply did not appear - with no statement anywhere of what
  // was looked for or what was found.
  const [localIneligible, setLocalIneligible] = useState(null);
  const [capacity, setCapacity] = useState(null);
  const [localModels, setLocalModels] = useState([]);
  const [loadingModels, setLoadingModels] = useState(true);
  const [loadingNodes, setLoadingNodes] = useState(true);

  const [placement, setPlacement] = useState('single');
  const [modelId, setModelId] = useState('');
  const [loadState, setLoadState] = useState({ status: 'idle', progress: 0, message: '' });

  // Memory placement. 'shared' is the llama.cpp/Ollama behaviour: fill the
  // card, then keep the remaining layers in system RAM and run them on the
  // CPU. 'gpu' refuses to spill, which is the right choice when speed matters
  // more than being able to load the model at all.
  const [offloadMode, setOffloadMode] = useState('shared');
  // Share of each budget this load may claim. Below 1 the machine keeps more
  // for itself - the card keeps VRAM for the desktop, and the OS keeps RAM for
  // everything else. They are separate knobs because they are separate
  // resources: wanting the GPU left alone says nothing about how much system
  // memory you are willing to give up.
  const [gpuShare, setGpuShare] = useState(1);
  const [ramShare, setRamShare] = useState(1);
  const [loadInfo, setLoadInfo] = useState(null);

  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  // Reasoning costs a round trip PER THOUGHT across the cluster: a thousand
  // thinking tokens before "Paris" is ten minutes of waiting, not a slow
  // model. Off by default in the chat box for that reason; the OpenAI route
  // leaves the model's own default alone.
  const [thinking, setThinking] = useState(false);
  const [documents, setDocuments] = useState([]);
  // Placing layers by hand. Open by choice - the solver is the default and
  // right nearly always; this is for the times somebody knows better.
  const [shardPanel, setShardPanel] = useState(null);
  const [shardPlan, setShardPlan] = useState([]);
  const [shardBusy, setShardBusy] = useState(false);
  const [shardNote, setShardNote] = useState(null);

  // Joining another machine's swarm. This machine has no coordinator of its
  // own unless its owner is the org admin, so the address is typed in.
  const [joinAddress, setJoinAddress] = useState('');
  const [joinCode, setJoinCode] = useState('');
  const [joining, setJoining] = useState(false);
  const [joinResult, setJoinResult] = useState(null);
  const fileRef = useRef(null);

  // Credentials from a successful join, kept so this machine can put itself
  // back on the network automatically the next time it starts. Without this a
  // member would have to re-enter a code on every launch, and the swarm would
  // only ever contain machines whose owner had just typed something in.
  const JOIN_KEY = 'cudaweb_node_credentials';

  const joinSwarm = useCallback(async () => {
    setJoining(true);
    setJoinResult(null);
    try {
      const res = await fetch('/api/cudawebdc/join', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ coordinatorUrl: joinAddress, code: joinCode })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `Join failed (${res.status})`);

      localStorage.setItem(
        JOIN_KEY,
        JSON.stringify({
          coordinatorUrl: data.coordinatorUrl,
          nodeId: data.nodeId,
          nodeToken: data.nodeToken,
          dataAddress: data.dataAddress
        })
      );
      setJoinResult({ ok: true, ...data });
      setJoinCode('');
      refreshNodes();
    } catch (err) {
      setJoinResult({ error: err.message });
    } finally {
      setJoining(false);
    }
  }, [joinAddress, joinCode]);

  const refreshNodes = useCallback(async () => {
    setLoadingNodes(true);
    try {
      const res = await fetch('/api/cudawebdc/nodes');
      const data = await res.json();
      setNodes(data.nodes || []);
      setClusterError(data.coordinatorError || null);
      setHasLocalGpu(Boolean(data.hasLocalGpu));
      setLocalIneligible(data.localIneligible || null);
    } catch (err) {
      setNodes([]);
      setClusterError(err.message);
    } finally {
      setLoadingNodes(false);
    }
  }, []);

  // Only models already on disk can be loaded.
  //
  // The picker previously listed the whole fine-tuning catalogue, so it offered
  // models that had never been downloaded - selecting one produced a load that
  // could only fail, and a freshly downloaded model did not appear at all.
  // This reads the same local scan the Hugging Face and Training tabs use.
  const refreshLocalModels = useCallback(async () => {
    setLoadingModels(true);
    try {
      const res = await fetch('/api/models/local-huggingface?trainableOnly=false');
      const data = await res.json();
      const list = Array.isArray(data) ? data : data.models || [];
      // isComplete means every shard and the config are present - a partial
      // download is worse than none, because it fails deep into loading.
      setLocalModels(list.filter((m) => m.isComplete !== false));
    } catch (_) {
      setLocalModels([]);
    } finally {
      setLoadingModels(false);
    }
  }, []);

  // What is actually resident, according to the server.
  //
  // The model lives in a worker owned by the Next process, not in this
  // component, and nothing unloads it when the tab unmounts. But loadState is
  // React state, so navigating to another tab and back reset it to "idle" -
  // the model was still loaded and serving, while the page claimed nothing was
  // and disabled the chat box. Asking the server on mount is what keeps the
  // two in agreement.
  const restoreLoadedModel = useCallback(async () => {
    try {
      const res = await fetch('/api/cudawebdc/load', { cache: 'no-store' });
      if (!res.ok) return;
      const { loaded } = await res.json();

      // Nothing loaded anywhere. Say so, rather than leaving a machine showing
      // a model that whoever placed it has since unloaded - a chat box for a
      // model nobody is serving is worse than an empty one.
      if (!loaded?.modelId) {
        setLoadState((current) =>
          current.status === 'loaded'
            ? { status: 'idle', progress: 0, message: '' }
            : current
        );
        setLoadInfo(null);
        return;
      }

      const distributed = loaded.placement === 'distributed';
      setModelId(loaded.modelId);
      setPlacement(distributed ? 'distributed' : 'single');
      setLoadState({
        status: 'loaded',
        progress: 100,
        message: distributed
          ? `${loaded.modelId} is running across the cluster`
          : `${loaded.modelId} is loaded`
      });
      setLoadInfo({
        ok: true,
        model: loaded.modelId,
        offload: loaded.offload || null,
        placementInfo: loaded.split ? { split: loaded.split } : null
      });

      // Put the sliders back where they were, so the readout matches what is
      // actually resident rather than the defaults.
      const requested = loaded.offload?.requested;
      if (requested) {
        if (requested.mode) setOffloadMode(requested.mode);
        if (requested.gpuFraction != null) setGpuShare(Number(requested.gpuFraction));
        if (requested.ramFraction != null) setRamShare(Number(requested.ramFraction));
      }
    } catch (_) {
      /* nothing resident, or the server is not up yet */
    }
  }, []);

  const refreshCapacity = useCallback(async () => {
    try {
      const res = await fetch('/api/cudawebdc/capacity?quant=q4_k_m');
      if (res.ok) setCapacity(await res.json());
    } catch (_) {
      /* capacity is advisory; failing to fetch it must not break the page */
    }
  }, []);

  useEffect(() => {
    refreshNodes();
    refreshCapacity();
    refreshLocalModels();
    restoreLoadedModel();
    // Poll what is loaded, not only who is connected.
    //
    // A model placed by the admin's machine becomes available to everyone the
    // moment it is placed, but this tab only asked at mount - so on every
    // other machine it went on showing nothing loaded until the page was
    // reopened. Asking on the same tick means a member sees the model appear
    // by itself, which is what "shared" has to mean.
    const t = setInterval(() => {
      refreshNodes();
      restoreLoadedModel();
    }, 15000);
    return () => clearInterval(t);
  }, [refreshNodes, refreshCapacity, refreshLocalModels, restoreLoadedModel]);

  // Pick a sensible default once we know what is actually on disk, and drop a
  // stale selection if that model was deleted.
  useEffect(() => {
    if (!localModels.length) {
      setModelId('');
      return;
    }
    const ids = localModels.map((m) => m.modelName || m.modelId || m.path);
    // Leave a restored selection alone even if that model is not in the list
    // this instant - the scan and the restore race on mount, and stomping the
    // loaded model's id here made the page offer to load something else. The
    // same applies to a model the CLUSTER is serving, which this machine may
    // not have on disk at all.
    if (loadState.status === 'loaded') return;
    if (!modelId || !ids.includes(modelId)) setModelId(ids[0]);
  }, [localModels]); // eslint-disable-line react-hooks/exhaustive-deps

  const connected = nodes.filter((n) => n.connected);
  const totalVram = connected.reduce((a, n) => a + (n.vramTotal || 0), 0);
  const freeVram = connected.reduce((a, n) => a + (n.vramFree || 0), 0);

  // What the whole cluster has, and what is in use right now.
  //
  // Summed from the same per-node figures the cards show, which every machine
  // re-measures on each heartbeat - so loading a model moves these numbers
  // within a beat or two, and unloading moves them back. Nothing here is
  // remembered from load time: a number that only changes when this tab is the
  // one that pressed the button is worse than no number at all.
  const clusterRamTotal = connected.reduce((a, n) => a + (Number(n.ramTotal) || 0), 0);
  const clusterRamFree = connected.reduce((a, n) => a + (Number(n.ramFree) || 0), 0);
  const vramUsed = Math.max(0, totalVram - freeVram);
  const ramUsed = Math.max(0, clusterRamTotal - clusterRamFree);
  const nodesReportingRam = connected.filter((n) => Number(n.ramTotal) > 0).length;

  const allModels = localModels.map((m) => {
    const known = MODEL_BY_ID[m.modelName] || MODEL_BY_ID[m.modelId] || null;
    return {
      id: m.modelName || m.modelId || m.path,
      label: m.modelName || m.modelId || m.path,
      path: m.path,
      sizeBytes: m.sizeBytes ?? null,
      modality: known?.modality || (m.isVlm ? 'vision' : 'text'),
      minVramGb: known?.minVramGb ?? null,
      gated: known?.gated ?? false
    };
  });

  // A model the cluster is already serving belongs in this list even when this
  // machine has no copy of it on disk.
  //
  // The picker is built from the local download scan, so on the machine that
  // did NOT press Load the placed model was simply absent: the tab knew a model
  // was loaded, set it as the selection, and then showed an empty box because
  // nothing in the list matched. Anyone can talk to a model the cluster holds,
  // so anyone should be able to see it selected.
  if (modelId && !allModels.some((m) => m.id === modelId)) {
    allModels.unshift({
      id: modelId,
      label: `${modelId} (loaded on the cluster)`,
      path: null,
      sizeBytes: null,
      modality: 'text',
      minVramGb: null,
      gated: false,
      servedRemotely: true
    });
  }
  const selected = allModels.find((m) => m.id === modelId);
  const budgetGb = freeVram / 1024 ** 3;
  // minVramGb is only known for catalogued models; treat unknown as 'fits'
  // rather than blocking a model the user deliberately downloaded.
  const fits = selected?.minVramGb ? selected.minVramGb <= budgetGb : true;

  // ---- memory placement ----
  //
  // The same three budgets the capacity endpoint reports, restated for the
  // model actually selected so the split is a number rather than a promise.
  const localNode = connected.find((n) => n.isSelf) || null;
  const vramCeilingGb = capacity?.capability?.vramOnly?.gb ?? 0;
  const ramCeilingGb = Math.max(
    0,
    (capacity?.capability?.vramPlusRam?.gb ?? 0) - vramCeilingGb
  );
  const vramShareGb = vramCeilingGb * (offloadMode === 'shared' ? gpuShare : 1);
  const ramShareGb = offloadMode === 'shared' ? ramCeilingGb * ramShare : 0;

  // On-disk size is the honest estimate of what has to be held somewhere. For
  // catalogued models minVramGb is a better number, because it accounts for
  // the 4-bit load the worker will actually do.
  const needGb = selected?.minVramGb ?? (selected?.sizeBytes ? selected.sizeBytes / 1024 ** 3 : null);
  const onGpuGb = needGb == null ? null : Math.min(needGb, vramShareGb);
  const inRamGb =
    needGb == null ? null : Math.min(Math.max(0, needGb - vramShareGb), ramShareGb);
  const sharedCeilingGb = vramShareGb + ramShareGb;
  // Until the capacity probe answers there are no ceilings to judge against,
  // and flashing a "will not fit" warning at a model that fits perfectly well
  // is worse than saying nothing for a moment.
  const willLoad = needGb == null || !capacity ? true : needGb <= sharedCeilingGb;

  const loadModel = async () => {
    setLoadState({
      status: 'loading',
      progress: 0,
      message:
        offloadMode === 'shared'
          ? 'Placing layers across VRAM and RAM…'
          : 'Loading onto the GPU…'
    });
    setLoadInfo(null);
    try {
      const res = await fetch('/api/cudawebdc/load', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          modelId,
          // Sent so the server need not resolve it again: this came from the
          // same scan that filled the picker, so it is authoritative.
          modelPath: selected?.path || null,
          placement,
          // The server recomputes the ceilings from these totals; sending the
          // measured hardware keeps the two ends agreeing on the numbers the
          // user was shown.
          offload: {
            mode: offloadMode,
            gpuFraction: gpuShare,
            ramFraction: ramShare,
            vramTotalBytes: localNode?.vramTotal ?? 0,
            ramTotalBytes: localNode?.ramTotal ?? 0
          }
        })
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(payload.error || `HTTP ${res.status}`);
      setLoadInfo(payload);

      // A distributed load has, by this point, actually loaded: the layers are
      // resident on every machine in the chain and the gateway is holding the
      // embedding table and the head. The route waits for that before it
      // answers, so there is one "loaded" state rather than a placement that
      // looks ready and a first message that pays for the loading.
      if (payload.placement === 'assigned') {
        const participants = payload.participants || 0;
        const seconds = payload.warm?.seconds;
        setLoadState({
          status: 'loaded',
          progress: 100,
          message:
            `${modelId} is running across ${participants} machine${participants === 1 ? '' : 's'} ` +
            `(${payload.totalLayers} layers${seconds ? `, loaded in ${seconds}s` : ''}).`
        });
        toast.success(`${modelId} loaded across ${participants} machines`);
        // The cluster's memory has just changed on several machines. Ask now,
        // and again shortly: each node re-measures on its own heartbeat, so the
        // first answer can still be from before the weights landed.
        refreshNodes();
        refreshCapacity();
        setTimeout(() => { refreshNodes(); refreshCapacity(); }, 6000);
        return;
      }

      setLoadState({ status: 'loaded', progress: 100, message: payload.note || `${modelId} ready` });
      toast.success(`${modelId} loaded`);
      refreshNodes();
      refreshCapacity();
      setTimeout(() => { refreshNodes(); refreshCapacity(); }, 6000);
    } catch (err) {
      setLoadState({ status: 'error', progress: 0, message: err.message });
      toast.error(`Load failed: ${err.message}`);
    }
  };

  const unloadModel = async () => {
    try {
      await fetch('/api/cudawebdc/load', { method: 'DELETE' });
    } catch (_) {
      /* best effort */
    }
    setLoadState({ status: 'idle', progress: 0, message: '' });
    setLoadInfo(null);
    setMessages([]);
    // Show the memory coming back. Freeing is not instant - the OS reclaims
    // VRAM when the process releases it - so this asks twice.
    refreshNodes();
    refreshCapacity();
    setTimeout(() => { refreshNodes(); refreshCapacity(); }, 6000);
  };

  /**
   * What could be placed, and where it could go.
   *
   * The layer count comes from the checkpoint on this machine; whether each
   * OTHER machine has that checkpoint is asked of the machine itself, because
   * layers are read locally and a node without the model will refuse the
   * layers it is given.
   */
  const openShardControl = async () => {
    if (!modelId) {
      toast.error('Choose a model first');
      return;
    }
    setShardBusy(true);
    setShardNote(null);
    try {
      const res = await fetch(`/api/cudawebdc/place?model=${encodeURIComponent(modelId)}`, {
        cache: 'no-store'
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      setShardPanel(data);

      // Seed with an even split over the machines that can actually take
      // layers, so the common edit is a nudge rather than typing it all out.
      const usable = (data.nodes || []).filter((n) => n.connected && canHoldSpans(n));
      const total = data.modelShape?.layers || 0;
      if (usable.length && total) {
        const each = Math.floor(total / usable.length);
        let cursor = 0;
        setShardPlan(
          usable.map((node, i) => {
            const start = cursor;
            const end = i === usable.length - 1 ? total : start + each;
            cursor = end;
            return { nodeId: node.id, hostname: node.hostname, start, end };
          })
        );
      } else {
        setShardPlan([]);
      }
    } catch (err) {
      toast.error(err.message);
    } finally {
      setShardBusy(false);
    }
  };

  const applyShardPlan = async () => {
    setShardBusy(true);
    setShardNote(null);
    try {
      const res = await fetch('/api/cudawebdc/place', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: modelId,
          assignments: shardPlan.map(({ nodeId, start, end }) => ({
            nodeId,
            start: Number(start),
            end: Number(end)
          }))
        })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      setShardNote({ ok: true, text: `${modelId} placed as specified across ${data.participants} machine(s).` });
      toast.success('Placement applied');
      refreshNodes();
    } catch (err) {
      setShardNote({ ok: false, text: err.message });
    } finally {
      setShardBusy(false);
    }
  };

  /** Ask the machines without the checkpoint to fetch it. */
  const sendModelToNodes = async () => {
    setShardBusy(true);
    setShardNote(null);
    try {
      const missing = (shardPanel?.nodes || []).filter((n) => n.hasModel === false).map((n) => n.id);
      const res = await fetch('/api/cudawebdc/place', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: modelId, action: 'send', nodeIds: missing })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      const failed = (data.results || []).filter((r) => !r.ok);
      setShardNote({
        ok: failed.length === 0,
        text:
          `Asked ${data.started} machine(s) to download ${modelId}.` +
          (failed.length
            ? ` Could not ask: ${failed.map((f) => `${f.node} (${f.reason})`).join('; ')}`
            : ' They download in the background; re-open this panel to see when they have it.')
      });
    } catch (err) {
      setShardNote({ ok: false, text: err.message });
    } finally {
      setShardBusy(false);
    }
  };

  /** The whole conversation with this model, as a text file. */
  const saveChat = () => {
    if (!messages.length) {
      toast.error('There is nothing in this chat yet');
      return;
    }
    const { name } = saveTranscript({
      title: `cudawebDC chat - ${modelId || 'model'}`,
      subtitle: documents.length
        ? `Documents attached: ${documents.map((d) => d.name).join(', ')}`
        : null,
      entries: messages,
      format: (m) => ({
        who: m.role === 'user' ? 'You' : modelId || 'Model',
        text: m.content,
        note: m.error ? 'this reply was an error' : null
      })
    });
    toast.success(`Saved ${name}`);
  };

  const onUpload = async (event) => {
    const files = Array.from(event.target.files || []);
    if (!files.length) return;
    for (const file of files) {
      const form = new FormData();
      form.append('file', file);
      try {
        const res = await fetch('/api/cudawebdc/documents', { method: 'POST', body: form });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
        setDocuments((d) => [...d, { name: file.name, chars: data.chars, id: data.id }]);
        toast.success(`${file.name} attached`);
      } catch (err) {
        toast.error(`${file.name}: ${err.message}`);
      }
    }
    if (fileRef.current) fileRef.current.value = '';
  };

  const send = async () => {
    const text = input.trim();
    if (!text || loadState.status !== 'loaded') return;
    setInput('');
    setMessages((m) => [...m, { role: 'user', content: text }]);
    setSending(true);
    try {
      const res = await fetch('/api/cudawebdc/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: modelId,
          messages: [...messages, { role: 'user', content: text }],
          documentIds: documents.map((d) => d.id),
          options: { enable_thinking: thinking }
        })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      setMessages((m) => [...m, { role: 'assistant', content: data.text || '' }]);
    } catch (err) {
      setMessages((m) => [...m, { role: 'assistant', content: `Error: ${err.message}`, error: true }]);
    } finally {
      setSending(false);
    }
  };

  return (
    <Box sx={{ p: 3, maxWidth: 1500, mx: 'auto' }}>
      <Stack direction="row" alignItems="center" justifyContent="space-between" sx={{ mb: 2 }}>
        <Box>
          <Typography variant="h4" fontWeight={600}>cudawebDC</Typography>
          <Typography variant="body2" color="text.secondary">
            Run a model on this machine, or spread it across the approved nodes in your
            organization.
          </Typography>
        </Box>
        <Button
          startIcon={<DescriptionIcon />}
          onClick={() => {
            // Saved rather than shown: the point is to produce a file that can
            // be sent from a machine nobody can log into.
            const link = document.createElement('a');
            link.href = '/api/diagnostics?download=1';
            link.download = 'cudaweb-diagnostics.txt';
            link.click();
          }}
          sx={{ mr: 1 }}
        >
          Save diagnostics
        </Button>
        <Button
          startIcon={<TuneIcon />}
          onClick={openShardControl}
          disabled={!modelId || shardBusy}
          sx={{ mr: 1 }}
        >
          Shards
        </Button>
        <Button
          startIcon={<SaveAltIcon />}
          onClick={saveChat}
          disabled={messages.length === 0}
          sx={{ mr: 1 }}
        >
          Save chat
        </Button>
        <Button startIcon={<RefreshIcon />} onClick={refreshNodes} disabled={loadingNodes}>
          Refresh
        </Button>
      </Stack>

      {clusterError && hasLocalGpu && (
        <Alert severity="info" sx={{ mb: 2 }}>
          <AlertTitle>Running as a single-node cluster</AlertTitle>
          No coordinator is running at <code>{COORDINATOR}</code>, so no peer machines have joined
          yet. This machine works on its own — load a model below. With CPU offload it can run
          models larger than its VRAM.
        </Alert>
      )}

      {clusterError && !hasLocalGpu && (
        <Alert severity="warning" sx={{ mb: 2 }}>
          <AlertTitle>No GPU and no coordinator</AlertTitle>
          No NVIDIA GPU was detected on this machine, and no coordinator is running at{' '}
          <code>{COORDINATOR}</code>. You can still use any endpoint configured in API Manager.
        </Alert>
      )}

      {!clusterError && !hasLocalGpu && localIneligible && (
        <Alert severity="warning" sx={{ mb: 2 }}>
          <AlertTitle>This machine is not sharing compute</AlertTitle>
          {localIneligible.reason}{' '}
          {localIneligible.memory
            ? `It has ${(localIneligible.memory.total / 1024 ** 3).toFixed(0)} GB of RAM and ` +
              `${localIneligible.cpu?.physicalCores || '?'} CPU cores, which are not enough on ` +
              'their own — cudaweb runs a model as a chain across GPUs.'
            : ''}
        </Alert>
      )}

      {/* ---- what the whole cluster is holding, right now ---- */}
      <Paper variant="outlined" sx={{ p: 2, mb: 2 }}>
        <Stack direction="row" alignItems="center" spacing={1} sx={{ mb: 1.5 }}>
          <StorageIcon fontSize="small" color="primary" />
          <Typography variant="subtitle1" fontWeight={600}>
            Shared memory across {connected.length} machine{connected.length === 1 ? '' : 's'}
          </Typography>
          {loadingNodes && <CircularProgress size={14} />}
        </Stack>

        <Grid container spacing={3}>
          <Grid item xs={12} md={6}>
            <Typography variant="caption" color="text.secondary">
              GPU memory (VRAM)
            </Typography>
            <Typography variant="h6" fontWeight={600}>
              {fmtGb(vramUsed)} used of {fmtGb(totalVram)}
            </Typography>
            <LinearProgress
              variant="determinate"
              sx={{ mt: 0.5, height: 8, borderRadius: 1 }}
              value={totalVram ? (vramUsed / totalVram) * 100 : 0}
            />
            <Typography variant="caption" color="text.secondary" display="block" sx={{ mt: 0.5 }}>
              {fmtGb(freeVram)} free for model weights
            </Typography>
          </Grid>

          <Grid item xs={12} md={6}>
            <Typography variant="caption" color="text.secondary">
              System memory (RAM)
            </Typography>
            <Typography variant="h6" fontWeight={600}>
              {fmtGb(ramUsed)} used of {fmtGb(clusterRamTotal)}
            </Typography>
            <LinearProgress
              variant="determinate"
              color="secondary"
              sx={{ mt: 0.5, height: 8, borderRadius: 1 }}
              value={clusterRamTotal ? (ramUsed / clusterRamTotal) * 100 : 0}
            />
            <Typography variant="caption" color="text.secondary" display="block" sx={{ mt: 0.5 }}>
              {fmtGb(clusterRamFree)} free
              {nodesReportingRam < connected.length &&
                ` · ${connected.length - nodesReportingRam} machine(s) have not reported memory yet`}
            </Typography>
          </Grid>
        </Grid>

        <Typography variant="caption" color="text.secondary" display="block" sx={{ mt: 1.5 }}>
          Measured on each machine and refreshed every few seconds, so loading a model raises
          these and unloading lowers them. Layers are placed in proportion to what each machine
          has free.
        </Typography>
      </Paper>

      {capacity && (
        <Alert severity="success" sx={{ mb: 2 }} icon={<MemoryIcon fontSize="inherit" />}>
          <AlertTitle>Model size capacity (4-bit)</AlertTitle>
          <strong>{capacity.capability.vramOnly.maxParamsB}B</strong> fully on GPU
          ({capacity.capability.vramOnly.gb} GB VRAM) &nbsp;·&nbsp;
          <strong>{capacity.capability.vramPlusRam.maxParamsB}B</strong> with CPU offload
          ({capacity.capability.vramPlusRam.gb} GB VRAM+RAM)
          {capacity.nodeCount > 1 && (
            <> &nbsp;·&nbsp; <strong>{capacity.capability.clusterPlusRam.maxParamsB}B</strong> across{' '}
            {capacity.nodeCount} nodes</>
          )}
          <Typography variant="caption" display="block" sx={{ mt: 0.5 }}>
            Offloaded layers run on the CPU, so larger models load but generate more slowly.
          </Typography>
        </Alert>
      )}

      {/* ---- join a swarm ---- */}
      <Typography variant="h6" sx={{ mb: 1 }}>Join an organization's network</Typography>
      <Card variant="outlined" sx={{ mb: 3 }}>
        <CardContent>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
            Enter the code an organization admin gave you, plus the address of their machine.
            A member invitation joins immediately; a machine enrollment code waits for the
            admin to approve it. This machine stays part of the network on every launch once
            it has joined.
          </Typography>

          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} alignItems="flex-start">
            <TextField
              size="small"
              label="Coordinator address"
              placeholder="192.168.1.20:31330"
              value={joinAddress}
              onChange={(e) => setJoinAddress(e.target.value)}
              sx={{ minWidth: 240 }}
            />
            <TextField
              size="small"
              label="Code"
              placeholder="ABCD-EF12-3456"
              value={joinCode}
              onChange={(e) => setJoinCode(e.target.value.toUpperCase())}
              inputProps={{ style: { fontFamily: 'monospace', letterSpacing: 2 } }}
              sx={{ minWidth: 220 }}
            />
            <Button variant="contained" onClick={joinSwarm} disabled={joining || !joinCode.trim()}>
              {joining ? 'Joining…' : 'Join'}
            </Button>
          </Stack>

          {joinResult?.error && (
            <Alert severity="error" sx={{ mt: 2 }}>{joinResult.error}</Alert>
          )}
          {joinResult?.ok && (
            <Alert severity="success" sx={{ mt: 2 }}>
              <AlertTitle>
                {joinResult.autoApproved ? 'Joined and approved' : 'Joined — waiting for approval'}
              </AlertTitle>
              {joinResult.autoApproved
                ? 'This machine is part of the network now and will rejoin automatically whenever it is online.'
                : 'An organization admin needs to approve this machine before it holds any part of a model.'}
              <Typography variant="caption" display="block" sx={{ mt: 0.5 }}>
                Node {joinResult.nodeId} · reachable at {joinResult.dataAddress || 'no address detected'}
              </Typography>
            </Alert>
          )}
        </CardContent>
      </Card>

      {/* ---- devices ---- */}
      <Typography variant="h6" sx={{ mb: 1 }}>
        Approved devices{' '}
        <Chip size="small" label={`${connected.length} connected`} sx={{ ml: 1 }} />
      </Typography>

      <Grid container spacing={2} sx={{ mb: 3 }}>
        {loadingNodes && nodes.length === 0 && (
          <Grid item xs={12}>
            <Paper variant="outlined" sx={{ p: 4, textAlign: 'center' }}>
              <CircularProgress size={26} />
            </Paper>
          </Grid>
        )}

        {!loadingNodes && connected.length === 0 && (
          <Grid item xs={12}>
            <Paper variant="outlined" sx={{ p: 4, textAlign: 'center' }}>
              <ComputerIcon sx={{ fontSize: 42, color: 'text.disabled', mb: 1 }} />
              <Typography color="text.secondary">
                No approved devices are currently connected.
              </Typography>
              <Typography variant="caption" color="text.secondary">
                An organization admin approves devices before they can join the swarm.
              </Typography>
            </Paper>
          </Grid>
        )}

        {connected.map((node) => (
          <Grid item xs={12} sm={6} md={4} key={node.id}>
            <Card variant="outlined">
              <CardContent>
                <Stack direction="row" alignItems="center" spacing={1} sx={{ mb: 1 }}>
                  <MemoryIcon color="primary" fontSize="small" />
                  <Typography variant="subtitle2" noWrap>{node.hostname}</Typography>
                  {node.isSelf && <Chip size="small" label="this machine" />}
                  {node.backend === 'mlx' && <Chip size="small" variant="outlined" label="MLX" />}
                </Stack>
                <Typography variant="caption" color="text.secondary" display="block">
                  {node.gpuName} · {node.platform}
                </Typography>
                <Typography variant="caption" color="text.secondary" display="block">
                  {/* An Apple machine's figure is the share of its unified
                      memory macOS lets the GPU use, not a card's VRAM. */}
                  {node.backend === 'mlx' ? 'Unified memory' : 'VRAM'} {fmtGb(node.vramFree)} free
                  of {fmtGb(node.vramTotal)}
                </Typography>
                {!canHoldSpans(node) ? (
                  // Engine nodes are not short of anything: they serve whole
                  // models and are not meant to hold layers. Say what they do
                  // instead of warning about what they do not.
                  <Typography variant="caption" color="text.secondary" display="block">
                    Serves whole models — holds no layers.
                  </Typography>
                ) : !node.vramTotal && (
                  // A connected machine reporting no VRAM is not a cosmetic
                  // gap: placement gives layers by memory, so this node will
                  // never be given any. Say it on the card rather than leaving
                  // an empty VRAM line to be interpreted.
                  <Typography variant="caption" color="warning.main" display="block">
                    No GPU reported — this machine holds no layers.
                  </Typography>
                )}
                <LinearProgress
                  variant="determinate"
                  sx={{ mt: 1 }}
                  value={node.vramTotal ? ((node.vramTotal - node.vramFree) / node.vramTotal) * 100 : 0}
                />
                {/* Which layers this machine is holding, from the
                    coordinator rather than from the last load performed in
                    this browser session. That is the difference between an
                    admin seeing the shard layout whenever they look and only
                    seeing it in the minutes after pressing Load themselves. */}
                {node.spans?.length > 0 ? (
                  <Stack direction="row" spacing={0.5} sx={{ mt: 1 }} flexWrap="wrap" useFlexGap>
                    <Chip
                      size="small"
                      color="primary"
                      variant="outlined"
                      icon={<LayersIcon />}
                      label={`${node.layerCount || 0} layer${node.layerCount === 1 ? '' : 's'}`}
                    />
                    {node.spans.map((sp) => (
                      <Chip
                        key={`${sp.start}-${sp.end}`}
                        size="small"
                        variant="outlined"
                        label={`${sp.start}–${sp.end - 1}`}
                      />
                    ))}
                    {node.model && (
                      <Chip size="small" variant="outlined" label={node.model} />
                    )}
                  </Stack>
                ) : (
                  node.shards?.length > 0 && (
                    <Stack direction="row" spacing={0.5} sx={{ mt: 1 }} flexWrap="wrap" useFlexGap>
                      {node.shards.map((s) => (
                        <Chip key={s} size="small" variant="outlined" label={s} />
                      ))}
                    </Stack>
                  )
                )}
                {node.engineModels?.length > 0 && (
                  <Stack direction="row" spacing={0.5} sx={{ mt: 1 }} flexWrap="wrap" useFlexGap>
                    {node.engineModels.map((m) => (
                      <Tooltip
                        key={m.id}
                        title={`Served whole by ${node.hostname} (${m.source}). Ask for it as ${m.id}, or ${m.id}@${node.hostname} for this machine only.`}
                      >
                        <Chip size="small" color="secondary" variant="outlined" label={m.id} />
                      </Tooltip>
                    ))}
                  </Stack>
                )}
              </CardContent>
            </Card>
          </Grid>
        ))}
      </Grid>

      <Divider sx={{ my: 3 }} />

      {/* ---- load ---- */}
      <Typography variant="h6" sx={{ mb: 1 }}>Load a model</Typography>
      {!loadingModels && allModels.length === 0 && (
        <Alert severity="info" sx={{ mb: 2 }}>
          No downloaded models found. Only models already present on disk can be loaded —
          download one from the Hugging Face tab first.
        </Alert>
      )}
      <Paper variant="outlined" sx={{ p: 2, mb: 3 }}>
        <Grid container spacing={2} alignItems="center">
          <Grid item xs={12} md={4}>
            <FormControl fullWidth size="small" disabled={loadingModels || allModels.length === 0}>
              <InputLabel>Downloaded model</InputLabel>
              <Select
                value={modelId}
                label="Downloaded model"
                onChange={(e) => setModelId(e.target.value)}>
                {allModels.map((m) => (
                  <MenuItem key={m.id} value={m.id}>
                    {m.label}
                    {m.modality === 'vision' ? ' · vision' : ''}
                    {m.sizeBytes ? ` · ${(m.sizeBytes / 1024 ** 3).toFixed(1)} GB` : ''}
                  </MenuItem>
                ))}
              </Select>
            </FormControl>
          </Grid>

          <Grid item xs={12} md={4}>
            <ToggleButtonGroup
              exclusive fullWidth size="small"
              value={placement}
              onChange={(_e, v) => v && setPlacement(v)}
            >
              <ToggleButton value="single">
                <ComputerIcon fontSize="small" sx={{ mr: 1 }} /> This machine
              </ToggleButton>
              <ToggleButton value="distributed" disabled={connected.length < 2}>
                <HubIcon fontSize="small" sx={{ mr: 1 }} /> Across nodes
              </ToggleButton>
            </ToggleButtonGroup>
          </Grid>

          <Grid item xs={12} md={4}>
            <Stack direction="row" spacing={1}>
              {loadState.status === 'loaded' ? (
                <Button fullWidth variant="outlined" color="error" startIcon={<StopIcon />} onClick={unloadModel}>
                  Unload
                </Button>
              ) : (
                <Button
                  fullWidth variant="contained" startIcon={<PlayArrowIcon />}
                  onClick={loadModel}
                  disabled={loadState.status === 'loading'}
                >
                  {loadState.status === 'loading' ? 'Loading…' : 'Load model'}
                </Button>
              )}
            </Stack>
          </Grid>

          {/* ---- memory placement (VRAM + RAM) ---- */}
          <Grid item xs={12}>
            <Divider sx={{ mb: 2 }} />
            <Stack direction="row" alignItems="center" spacing={1} sx={{ mb: 1 }}>
              <StorageIcon fontSize="small" color="action" />
              <Typography variant="subtitle2">Memory placement</Typography>
            </Stack>

            <Grid container spacing={2} alignItems="center">
              <Grid item xs={12} md={5}>
                <ToggleButtonGroup
                  exclusive fullWidth size="small"
                  value={offloadMode}
                  onChange={(_e, v) => v && setOffloadMode(v)}
                >
                  <ToggleButton value="shared">Share VRAM + RAM</ToggleButton>
                  <ToggleButton value="gpu">GPU only</ToggleButton>
                </ToggleButtonGroup>
                <Typography variant="caption" color="text.secondary" display="block" sx={{ mt: 0.5 }}>
                  {offloadMode === 'shared'
                    ? 'Layers that do not fit on the card are held in system RAM and run on the CPU — larger models load, and generate more slowly.'
                    : 'Everything stays on the GPU. A model larger than VRAM will fail to load rather than slow down.'}
                </Typography>
              </Grid>

              <Grid item xs={12} md={4}>
                <Typography variant="caption" color="text.secondary">
                  VRAM share: {(gpuShare * 100).toFixed(0)}% ({vramShareGb.toFixed(1)} GB)
                </Typography>
                <Slider
                  size="small"
                  value={gpuShare}
                  min={0.1}
                  max={1}
                  step={0.05}
                  onChange={(_e, v) => setGpuShare(v)}
                  disabled={!capacity}
                  marks={[{ value: 0.5, label: '50%' }, { value: 1, label: 'max' }]}
                  aria-label="VRAM share"
                />
                <Typography variant="caption" color="text.secondary" display="block">
                  Lower this to leave VRAM for the desktop while a model is resident.
                </Typography>

                {offloadMode === 'shared' && (
                  <Box sx={{ mt: 1.5 }}>
                    <Typography variant="caption" color="text.secondary">
                      RAM share: {(ramShare * 100).toFixed(0)}% ({ramShareGb.toFixed(1)} GB)
                    </Typography>
                    <Slider
                      size="small"
                      value={ramShare}
                      min={0.1}
                      max={1}
                      step={0.05}
                      onChange={(_e, v) => setRamShare(v)}
                      disabled={!capacity}
                      marks={[{ value: 0.5, label: '50%' }, { value: 1, label: 'max' }]}
                      aria-label="RAM share"
                    />
                    <Typography variant="caption" color="text.secondary" display="block">
                      How much system RAM the offloaded layers may use. The OS keeps the rest.
                    </Typography>
                  </Box>
                )}
              </Grid>

              <Grid item xs={12} md={3}>
                {needGb == null ? (
                  <Typography variant="caption" color="text.secondary">
                    Size unknown until this model is loaded.
                  </Typography>
                ) : (
                  <>
                    <Typography variant="caption" color="text.secondary" display="block">
                      Estimated split for {selected?.label || 'this model'}
                    </Typography>
                    <Typography variant="body2">
                      <strong>{onGpuGb.toFixed(1)} GB</strong> on GPU
                      {offloadMode === 'shared' && (
                        <> · <strong>{inRamGb.toFixed(1)} GB</strong> in RAM</>
                      )}
                    </Typography>
                    <LinearProgress
                      variant="determinate"
                      sx={{ mt: 0.5 }}
                      value={needGb > 0 ? (onGpuGb / needGb) * 100 : 0}
                    />
                  </>
                )}
              </Grid>
            </Grid>
          </Grid>

          {selected && (
            <Grid item xs={12}>
              <Alert severity={willLoad ? 'success' : 'warning'} variant="outlined">
                {/* minVramGb is null for anything outside the catalogue, so the
                    sentence used to read "needs about  GB". */}
                {needGb == null
                  ? `${selected.label}: size not known ahead of the load.`
                  : `${selected.label} needs about ${needGb.toFixed(1)} GB for a 4-bit load.`}{' '}
                {connected.length === 0
                  ? 'No connected devices to measure against yet.'
                  : offloadMode === 'shared'
                    ? `${vramShareGb.toFixed(1)} GB of VRAM plus ${ramCeilingGb.toFixed(1)} GB of system RAM available on this machine.`
                    : `${budgetGb.toFixed(1)} GB free across ${connected.length} connected device${connected.length === 1 ? '' : 's'}.`}
                {!willLoad && offloadMode === 'gpu' &&
                  ' Switch to "Share VRAM + RAM" to load it with CPU offload.'}
                {!willLoad && offloadMode === 'shared' && connected.length > 1 &&
                  ' Consider distributing it across nodes.'}
                {selected.gated && ' This repo is gated — accept its licence on the Hub and set an HF token first.'}
              </Alert>
            </Grid>
          )}

          {loadInfo?.placementInfo?.split && (
            <Grid item xs={12}>
              <Alert severity="info" variant="outlined" icon={<StorageIcon fontSize="inherit" />}>
                <AlertTitle>Loaded placement</AlertTitle>
                {Object.entries(loadInfo.placementInfo.split)
                  .map(([device, count]) => {
                    const where =
                      device === 'cpu' ? 'CPU/RAM' : device === 'disk' ? 'disk (very slow)' : device.toUpperCase();
                    return `${count} module${count === 1 ? '' : 's'} on ${where}`;
                  })
                  .join(' · ')}
                {loadInfo.placementInfo.quantized && ' · 4-bit'}
              </Alert>
            </Grid>
          )}

          {/* Falls back to what the coordinator reports when this session did
              not do the loading. An admin opening the tab on a cluster that
              was loaded yesterday, or from another machine, still sees where
              the layers are. */}
          {!loadInfo?.byNode && nodes.some((n) => n.spans?.length > 0) && (
            <Grid item xs={12}>
              <Alert severity="info" variant="outlined" icon={<HubIcon fontSize="inherit" />}>
                <AlertTitle>
                  Layer assignment ·{' '}
                  {nodes.reduce((total, n) => total + (n.layerCount || 0), 0)} layers across{' '}
                  {nodes.filter((n) => n.spans?.length > 0).length} machine
                  {nodes.filter((n) => n.spans?.length > 0).length === 1 ? '' : 's'}
                </AlertTitle>
                <Stack spacing={0.5}>
                  {nodes
                    .filter((n) => n.spans?.length > 0)
                    .map((n) => (
                      <Typography variant="body2" key={n.id || n.hostname}>
                        <strong>{n.hostname || n.id}</strong>: {n.layerCount} layer
                        {n.layerCount === 1 ? '' : 's'} (
                        {n.spans.map((sp) => `${sp.start}–${sp.end - 1}`).join(', ')})
                        {n.model ? ` · ${n.model}` : ''}
                      </Typography>
                    ))}
                </Stack>
              </Alert>
            </Grid>
          )}

          {loadInfo?.byNode && (
            <Grid item xs={12}>
              <Alert severity="info" variant="outlined" icon={<HubIcon fontSize="inherit" />}>
                <AlertTitle>
                  Layer assignment · {loadInfo.totalLayers} layers across{' '}
                  {loadInfo.participants} machine{loadInfo.participants === 1 ? '' : 's'}
                </AlertTitle>
                <Stack spacing={0.5}>
                  {Object.entries(loadInfo.byNode).map(([nodeId, share]) => {
                    const node = nodes.find((n) => n.id === nodeId);
                    const ranges = share.spans
                      .map((s) => `${s.start}–${s.end - 1}`)
                      .join(', ');
                    // What that machine actually did with them. A span bigger
                    // than the card is filled onto the GPU and the rest runs
                    // from system RAM, which is the difference between "slow"
                    // and "would not have loaded at all".
                    const split = loadInfo.warm?.nodes?.find(
                      (n) => n.start === share.spans[0]?.start
                    )?.split;
                    const onGpu = split?.cuda || 0;
                    const inRam = split?.cpu || 0;
                    return (
                      <Typography variant="body2" key={nodeId}>
                        <strong>{node?.hostname || nodeId}</strong>: {share.layers} layer
                        {share.layers === 1 ? '' : 's'} ({ranges}) · {fmtGb(share.bytes)}
                        {split && (
                          <>
                            {' · '}
                            {onGpu} on GPU
                            {inRam > 0 && `, ${inRam} in RAM`}
                          </>
                        )}
                      </Typography>
                    );
                  })}
                </Stack>
                {loadInfo.modelShape && (
                  <Typography variant="caption" color="text.secondary" display="block" sx={{ mt: 1 }}>
                    Measured from the checkpoint: {fmtGb(loadInfo.modelShape.bytesPerLayer)} per
                    layer ({loadInfo.modelShape.source}).
                  </Typography>
                )}
                <Typography variant="caption" color="text.secondary" display="block" sx={{ mt: 1 }}>
                  Every token walks this chain in order, one network hop per machine. Applications
                  can use it directly at <code>http://127.0.0.1:1717/api/cudawebdc/v1</code>,
                  which speaks the OpenAI protocol and streams.
                </Typography>
              </Alert>
            </Grid>
          )}

          {loadState.status === 'loading' && (
            <Grid item xs={12}><LinearProgress /></Grid>
          )}
          {loadState.status === 'error' && (
            <Grid item xs={12}><Alert severity="error">{loadState.message}</Alert></Grid>
          )}
        </Grid>
      </Paper>

      {/* ---- chat ---- */}
      <Typography variant="h6" sx={{ mb: 1 }}>Chat</Typography>
      <Paper variant="outlined" sx={{ p: 2 }}>
        {loadState.status !== 'loaded' && (
          <Alert severity="info" sx={{ mb: 2 }}>
            Load a model to start chatting.
          </Alert>
        )}

        {documents.length > 0 && (
          <Stack direction="row" spacing={1} sx={{ mb: 2 }} flexWrap="wrap" useFlexGap>
            {documents.map((d) => (
              <Chip
                key={d.id}
                label={`${d.name}${d.chars ? ` · ${Math.round(d.chars / 1000)}k chars` : ''}`}
                onDelete={() => {
                  setDocuments((docs) => docs.filter((x) => x.id !== d.id));
                  // Drop the extracted text too, rather than leaving it in the
                  // store for the life of the session.
                  fetch(`/api/cudawebdc/documents?id=${encodeURIComponent(d.id)}`, {
                    method: 'DELETE'
                  }).catch(() => {});
                }}
              />
            ))}
          </Stack>
        )}

        <Box sx={{ minHeight: 220, maxHeight: 420, overflowY: 'auto', mb: 2 }}>
          {messages.length === 0 ? (
            <Typography variant="body2" color="text.secondary" sx={{ p: 2 }}>
              Ask a question, or attach a PDF or document for the model to read.
            </Typography>
          ) : (
            messages.map((m, i) => (
              <Box
                key={i}
                sx={{
                  mb: 1.5, p: 1.5, borderRadius: 1,
                  bgcolor: m.role === 'user' ? 'action.hover' : 'background.default',
                  border: '1px solid', borderColor: m.error ? 'error.main' : 'divider'
                }}
              >
                <Typography variant="caption" color="text.secondary">
                  {m.role === 'user' ? 'You' : modelId}
                </Typography>
                <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap' }}>{m.content}</Typography>
              </Box>
            ))
          )}
        </Box>

        <Stack direction="row" spacing={1}>
          <input
            ref={fileRef} type="file" hidden multiple
            accept=".pdf,.txt,.md,.docx,.csv,.json"
            onChange={onUpload}
          />
          <Tooltip title="Attach a PDF or document">
            <span>
              <Button
                variant="outlined"
                onClick={() => fileRef.current?.click()}
                disabled={loadState.status !== 'loaded'}
              >
                <UploadFileIcon />
              </Button>
            </span>
          </Tooltip>
          <TextField
            fullWidth size="small" multiline maxRows={4}
            placeholder="Message the model…"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                send();
              }
            }}
            disabled={loadState.status !== 'loaded' || sending}
          />
          <Button
            variant="contained" endIcon={<SendIcon />}
            onClick={send}
            disabled={loadState.status !== 'loaded' || sending || !input.trim()}
          >
            Send
          </Button>
        </Stack>

        {/* Reasoning is the single biggest thing between a question and an
            answer here, and it is not the network. Every thinking token is a
            full walk of the cluster, so a model that reasons for a thousand
            tokens before saying "Paris" takes ten minutes to say it. Off by
            default, and offered rather than imposed, because for a hard
            question the thinking is the point. */}
        <FormControlLabel
          sx={{ mt: 1 }}
          control={
            <Switch
              size="small"
              checked={thinking}
              onChange={(e) => setThinking(e.target.checked)}
              disabled={sending}
            />
          }
          label={
            <Typography variant="caption" color="text.secondary">
              Let the model think first — better on hard questions, and much slower across the
              cluster: every reasoning token is another round trip through every machine.
            </Typography>
          }
        />
      </Paper>

      {/* Placing layers by hand.
          The solver at /api/cudawebdc/load divides layers by memory and is the
          right default. This is for when it is not: a machine on a slow link,
          a card wanted for something else, a node kept clear on purpose. What
          cannot be overruled is coverage - a placement with a gap is not a
          smaller model, it is one that cannot produce a token, and the
          coordinator refuses it. */}
      <Dialog
        open={Boolean(shardPanel)}
        onClose={() => setShardPanel(null)}
        maxWidth="md"
        fullWidth
      >
        <DialogTitle>Shard distribution · {shardPanel?.model}</DialogTitle>
        <DialogContent dividers>
          {shardPanel?.shapeError && (
            <Alert severity="warning" sx={{ mb: 2 }}>{shardPanel.shapeError}</Alert>
          )}
          {shardPanel?.coordinatorError && (
            <Alert severity="warning" sx={{ mb: 2 }}>
              The coordinator did not answer ({shardPanel.coordinatorError}), so this is the
              machines it last knew about.
            </Alert>
          )}

          {/* Quantised weights cannot be read layer by layer - the scales
              belong to the quantiser - so every machine has to build the whole
              model to keep its share. On a big checkpoint that is the
              difference between a share that fits and one that cannot. Said
              here, before the placement, rather than as an out-of-memory
              failure on whichever machine got there first. */}
          {shardPanel?.modelShape?.quantization && (
            <Alert severity="warning" sx={{ mb: 2 }}>
              This checkpoint is {shardPanel.modelShape.quantization}-quantised. Each machine
              given layers has to load the entire model to keep its share, because the
              per-tensor scales cannot be applied one layer at a time - so every machine needs
              room for the whole {fmtGb(shardPanel.modelShape.totalBytes)}, not just its span.
              Sharding a quantised checkpoint cheaply is not implemented yet.
            </Alert>
          )}

          {shardPanel?.modelShape && (
            <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
              {shardPanel.modelShape.layers} layers, about{' '}
              {fmtGb(shardPanel.modelShape.bytesPerLayer)} each. Every layer must be given to
              exactly one machine, and each machine needs the checkpoint on its own disk before
              it can hold any.
            </Typography>
          )}

          <TableContainer component={Paper} variant="outlined" sx={{ mb: 2 }}>
            <Table size="small">
              <TableHead>
                <TableRow>
                  <TableCell>Machine</TableCell>
                  <TableCell>Has the model</TableCell>
                  <TableCell>Block server</TableCell>
                  <TableCell>VRAM</TableCell>
                  <TableCell>First layer</TableCell>
                  <TableCell>Last layer</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {(shardPanel?.nodes || []).map((node) => {
                  const row = shardPlan.find((r) => r.nodeId === node.id);
                  return (
                    <TableRow key={node.id}>
                      <TableCell>
                        {node.hostname}
                        {node.isSelf && (
                          <Chip size="small" label="this machine" sx={{ ml: 1 }} variant="outlined" />
                        )}
                        {!node.connected && (
                          <Chip size="small" color="warning" label="offline" sx={{ ml: 1 }} />
                        )}
                      </TableCell>
                      <TableCell>
                        {node.hasModel === true ? (
                          <Chip size="small" color="success" variant="outlined" label="yes" />
                        ) : node.hasModel === false ? (
                          <Chip size="small" color="error" variant="outlined" label="no" />
                        ) : (
                          <Tooltip title="That machine could not be asked - it may be offline">
                            <Chip size="small" variant="outlined" label="unknown" />
                          </Tooltip>
                        )}
                      </TableCell>
                      {/* Having the checkpoint is only half of being able to
                          hold layers; the other half is a worker that is up
                          and past its torch import. That was invisible here
                          until it failed in the middle of a placement. */}
                      <TableCell>
                        <Tooltip title={node.blockServer?.detail || ''}>
                          <Chip
                            size="small"
                            variant="outlined"
                            color={BLOCK_SERVER_COLOR[node.blockServer?.state] || 'default'}
                            label={BLOCK_SERVER_LABEL[node.blockServer?.state] || 'unknown'}
                          />
                        </Tooltip>
                      </TableCell>
                      <TableCell>{fmtGb(node.vramTotal)}</TableCell>
                      <TableCell>
                        <TextField
                          size="small"
                          type="number"
                          value={row ? row.start : ''}
                          disabled={!node.connected}
                          sx={{ width: 100 }}
                          onChange={(e) =>
                            setShardPlan((plan) =>
                              plan.map((r) =>
                                r.nodeId === node.id ? { ...r, start: e.target.value } : r
                              )
                            )
                          }
                        />
                      </TableCell>
                      <TableCell>
                        <TextField
                          size="small"
                          type="number"
                          // Held as the exclusive end the coordinator wants, but
                          // shown as the last layer, which is what a person
                          // reading "layers 0-19" means.
                          value={row ? Number(row.end) - 1 : ''}
                          disabled={!node.connected}
                          sx={{ width: 100 }}
                          onChange={(e) =>
                            setShardPlan((plan) =>
                              plan.map((r) =>
                                r.nodeId === node.id
                                  ? { ...r, end: Number(e.target.value) + 1 }
                                  : r
                              )
                            )
                          }
                        />
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </TableContainer>

          {shardNote && (
            <Alert severity={shardNote.ok ? 'success' : 'error'} onClose={() => setShardNote(null)}>
              {shardNote.text}
            </Alert>
          )}
        </DialogContent>
        <DialogActions>
          <Button
            startIcon={<CloudDownloadIcon />}
            onClick={sendModelToNodes}
            disabled={shardBusy || !(shardPanel?.nodes || []).some((n) => n.hasModel === false)}
          >
            Send model to machines missing it
          </Button>
          <Box sx={{ flexGrow: 1 }} />
          <Button onClick={() => setShardPanel(null)}>Close</Button>
          <Button
            variant="contained"
            onClick={applyShardPlan}
            disabled={shardBusy || shardPlan.length === 0 || !shardPanel?.modelShape}
          >
            {shardBusy ? 'Working…' : 'Apply placement'}
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
}
