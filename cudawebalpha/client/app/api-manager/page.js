'use client';

/**
 * API Manager — replaces the old "Agents" placeholder.
 *
 * Manages OpenAI-compatible endpoints. Each entry is a named provider with its
 * own API key, base URL, port and model list, so a user can point at several
 * backends at once: a local Ollama on 11434, a cudawebDC gateway on 31331, and
 * a hosted vendor, each with different keys.
 *
 * Entries land in the same LlmProviders/ModelConfig tables the rest of the app
 * reads, so anything saved here shows up wherever a model is selectable.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert, Box, Button, Chip, Dialog, DialogActions, DialogContent, DialogTitle,
  Divider, FormControlLabel, Grid, IconButton, InputAdornment, Link, MenuItem,
  Paper, Stack, Switch, Table, TableBody, TableCell, TableContainer, TableHead,
  TableRow, TextField, Tooltip, Typography, CircularProgress
} from '@mui/material';
import AddIcon from '@mui/icons-material/Add';
import DeleteIcon from '@mui/icons-material/Delete';
import EditIcon from '@mui/icons-material/Edit';
import RefreshIcon from '@mui/icons-material/Refresh';
import VisibilityIcon from '@mui/icons-material/Visibility';
import VisibilityOffIcon from '@mui/icons-material/VisibilityOff';
import CheckCircleIcon from '@mui/icons-material/CheckCircle';
import ErrorOutlineIcon from '@mui/icons-material/ErrorOutline';
import ContentCopyIcon from '@mui/icons-material/ContentCopy';
import KeyIcon from '@mui/icons-material/Key';
import { toast } from 'sonner';

import PairPanel from '@/components/pair/PairPanel';
import PageHeader from '@/components/common/PageHeader';
import { confirmAction } from '@/components/common/ConfirmDialogHost';

/**
 * The one endpoint this app serves.
 *
 * There used to be a list of seven vendors here - OpenAI, OpenRouter, vLLM and
 * so on - offered whether or not anything was listening on them. A dropdown of
 * mostly-dead endpoints is not a feature: every entry created from it showed
 * up disconnected, and the table filled with things that could never answer.
 *
 * A new connection now defaults to the model cudawebDC has loaded, which is
 * the endpoint that is actually running. Host, port and path stay editable, so
 * pointing at anything else is still one field away.
 */
const PRESETS = [
  // Served by this app, not the 31331 gateway: single-machine models live in
  // the worker this process already owns, and the gateway that will front
  // sharded multi-node placements is not implemented yet. Same OpenAI protocol
  // either way, so the entry does not change when it lands.
  {
    id: 'cudawebdc',
    name: 'cudawebDC (loaded model)',
    host: 'http://127.0.0.1',
    port: 1717,
    path: '/api/cudawebdc/v1'
  },
  // NVIDIA PAIR's OpenAI-compatible router on this machine. Loopback only by
  // PAIR's design; it carries the request to a paired PC or DGX Spark.
  { id: 'pair', name: 'NVIDIA PAIR (router)', host: 'http://127.0.0.1', port: 1234, path: '/v1' },
  // PAIR machines on other networks (e.g. Tailscale), through the PAIR relay.
  {
    id: 'pair-relay',
    name: 'NVIDIA PAIR (other networks)',
    host: 'http://127.0.0.1',
    port: 1717,
    path: '/api/pair-relay/local/v1'
  },
  { id: 'custom', name: 'Custom (OpenAI-compatible)', host: 'http://127.0.0.1', port: 8000, path: '/v1' }
];

/**
 * A fresh OpenAI-compatible key.
 *
 * Clients send an Authorization header whether or not the endpoint checks it,
 * and several refuse to start without a key at all, so a new connection comes
 * with one already filled in. The "sk-" shape is what those clients expect.
 */
function generateApiKey() {
  const bytes =
    typeof crypto !== 'undefined' && crypto.getRandomValues
      ? Array.from(crypto.getRandomValues(new Uint8Array(24)))
      : Array.from({ length: 24 }, () => Math.floor(Math.random() * 256));
  return `sk-cudaweb-${bytes.map((b) => b.toString(16).padStart(2, '0')).join('')}`;
}

const BLANK = {
  id: null,
  name: '',
  preset: 'cudawebdc',
  host: 'http://127.0.0.1',
  port: 1717,
  basePath: '/api/cudawebdc/v1',
  apiKey: '',
  models: '',
  enabled: true,
  // Off means the endpoint takes no key. Local endpoints on loopback often do
  // not want one, so removing it is a switch rather than clearing a field that
  // the next open would refill.
  useApiKey: true
};

/** Compose the base URL the client will actually call. */
function composeBaseUrl({ host, port, basePath }) {
  const trimmedHost = String(host || '').replace(/\/+$/, '');
  const p = String(basePath || '').replace(/^\/?/, '/').replace(/\/+$/, '');
  if (!trimmedHost) return '';
  // Skip the port when it is the protocol default — https://api.openai.com:443
  // is valid but some gateways reject the explicit form.
  let isDefault = false;
  try {
    const u = new URL(trimmedHost);
    isDefault =
      (u.protocol === 'https:' && Number(port) === 443) ||
      (u.protocol === 'http:' && Number(port) === 80);
  } catch (_) {
    isDefault = false;
  }
  const hasPortAlready = /:\d+$/.test(trimmedHost);
  const portPart = isDefault || hasPortAlready || !port ? '' : `:${port}`;
  return `${trimmedHost}${portPart}${p}/`;
}

export default function ApiManagerPage() {
  const [entries, setEntries] = useState([]);
  const [loading, setLoading] = useState(true);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [draft, setDraft] = useState(BLANK);
  const [showKey, setShowKey] = useState(false);
  const [testing, setTesting] = useState(null);
  const [testResults, setTestResults] = useState({});
  // The two values another tool needs, in one place. See the dialog below.
  const [connectionFor, setConnectionFor] = useState(null);
  const [showConnectionKey, setShowConnectionKey] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/llm/providers');
      const data = await res.json();
      const list = Array.isArray(data) ? data : data?.providers || [];
      // Provider rows store their URL as `apiUrl`; this page works in terms of
      // `endpoint`. Without this the Base URL column was blank and every probe
      // and Test call went out with no URL, so every endpoint showed as down.
      setEntries(list.map((entry) => ({ ...entry, endpoint: entry.endpoint || entry.apiUrl || '' })));
    } catch (err) {
      toast.error(`Could not load endpoints: ${err.message}`);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  // Probe every enabled endpoint once the list arrives.
  //
  // The models column previously rendered whatever was typed into the entry,
  // which is a wish-list, not a fact - it would happily show "llama3.3:70b" for
  // a server that was switched off. Probing on load means the table only ever
  // shows models that a live endpoint just told us it has.
  useEffect(() => {
    if (!entries.length) return;
    let cancelled = false;

    (async () => {
      for (const entry of entries) {
        if (entry.enabled === false) continue;
        try {
          const res = await fetch('/api/llm/providers/test', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ endpoint: entry.endpoint, apiKey: entry.apiKey })
          });
          const data = await res.json();
          if (cancelled) return;
          setTestResults((r) => ({
            ...r,
            [entry.id]: {
              ok: res.ok && data.ok !== false,
              message: data.message || data.error,
              models: data.models || []
            }
          }));
        } catch (err) {
          if (cancelled) return;
          setTestResults((r) => ({
            ...r,
            [entry.id]: { ok: false, message: err.message, models: [] }
          }));
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [entries]);

  const baseUrlPreview = useMemo(() => composeBaseUrl(draft), [draft]);

  /**
   * Copy, with a fallback for when the clipboard API is unavailable.
   *
   * The point of this whole dialog is pasting into another program, so a copy
   * button that silently does nothing would defeat it.
   */
  const copy = async (value, what) => {
    try {
      await navigator.clipboard.writeText(value);
      toast.success(`${what} copied`);
    } catch (_) {
      const field = document.createElement('textarea');
      field.value = value;
      field.style.position = 'fixed';
      field.style.opacity = '0';
      document.body.appendChild(field);
      field.select();
      try {
        document.execCommand('copy');
        toast.success(`${what} copied`);
      } catch (err) {
        toast.error(`Could not copy: ${err.message}`);
      } finally {
        field.remove();
      }
    }
  };

  const openNew = () => {
    // The key exists before the dialog opens, so the common case is "accept
    // what is offered" rather than "go and invent one".
    setDraft({ ...BLANK, apiKey: generateApiKey(), useApiKey: true });
    setShowKey(false);
    setDialogOpen(true);
  };

  const openEdit = (entry) => {
    setDraft({
      id: entry.id,
      name: entry.name || entry.providerName || '',
      preset: entry.preset || 'custom',
      host: entry.host || entry.endpoint || 'http://127.0.0.1',
      port: entry.port ?? 8000,
      basePath: entry.basePath || '/v1',
      apiKey: entry.apiKey || '',
      useApiKey: Boolean(entry.apiKey),
      models: Array.isArray(entry.models) ? entry.models.join(', ') : entry.models || '',
      enabled: entry.enabled !== false
    });
    setShowKey(false);
    setDialogOpen(true);
  };

  const applyPreset = (presetId) => {
    const preset = PRESETS.find((p) => p.id === presetId) || PRESETS[0];
    setDraft((d) => ({
      ...d,
      preset: presetId,
      host: preset.host,
      port: preset.port,
      basePath: preset.path,
      name: d.name || preset.name
    }));
  };

  const save = async () => {
    if (!draft.name.trim()) return toast.error('Give the endpoint a name');
    if (!baseUrlPreview) return toast.error('Host is required');

    const payload = {
      id: draft.id,
      name: draft.name.trim(),
      preset: draft.preset,
      host: draft.host.trim(),
      port: Number(draft.port) || null,
      basePath: draft.basePath,
      endpoint: baseUrlPreview,
      apiKey: draft.useApiKey ? draft.apiKey : '',
      models: draft.models.split(',').map((m) => m.trim()).filter(Boolean),
      enabled: draft.enabled
    };

    try {
      const res = await fetch('/api/llm/providers', {
        method: draft.id ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      if (!res.ok) throw new Error(await res.text());
      toast.success(draft.id ? 'Endpoint updated' : 'Endpoint added');
      setDialogOpen(false);
      load();
    } catch (err) {
      toast.error(`Save failed: ${err.message}`);
    }
  };

  const remove = async (entry) => {
    if (!(await confirmAction(`Delete "${entry.name || entry.providerName}"?`, { title: 'Delete?', destructive: true }))) return;
    try {
      const res = await fetch(`/api/llm/providers?id=${encodeURIComponent(entry.id)}`, {
        method: 'DELETE'
      });
      if (!res.ok) throw new Error(await res.text());
      toast.success('Endpoint deleted');
      load();
    } catch (err) {
      toast.error(`Delete failed: ${err.message}`);
    }
  };

  /** Hit /models on the endpoint — the cheapest proof that key + URL work. */
  const testConnection = async (entry) => {
    setTesting(entry.id);
    try {
      const res = await fetch('/api/llm/providers/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ endpoint: entry.endpoint, apiKey: entry.apiKey })
      });
      const data = await res.json();
      setTestResults((r) => ({
        ...r,
        [entry.id]: { ok: res.ok && data.ok !== false, message: data.message || data.error, models: data.models }
      }));
      if (res.ok && data.ok !== false) {
        toast.success(`${entry.name}: reachable${data.models?.length ? ` (${data.models.length} models)` : ''}`);
      } else {
        toast.error(`${entry.name}: ${data.message || data.error || 'unreachable'}`);
      }
    } catch (err) {
      setTestResults((r) => ({ ...r, [entry.id]: { ok: false, message: err.message } }));
      toast.error(`${entry.name}: ${err.message}`);
    } finally {
      setTesting(null);
    }
  };

  return (
    <Box sx={{ p: 3, maxWidth: 1400, mx: 'auto' }}>
      <PageHeader
        description="OpenAI-compatible endpoints. Each entry carries its own key, base URL and port. The models column shows only what each endpoint reports right now - offline servers show no models."
        actions={
          <>
            <Button variant="outlined" startIcon={<RefreshIcon />} onClick={load} disabled={loading}>
              Refresh
            </Button>
            <Button variant="contained" startIcon={<AddIcon />} onClick={openNew}>
              Add endpoint
            </Button>
          </>
        }
      />

      <Alert severity="info" sx={{ my: 2 }}>
        Keys are stored in the local database on this machine and are never sent anywhere except
        the endpoint you configure.
      </Alert>

      <PairPanel />

      <Paper variant="outlined">
        <TableContainer>
          <Table size="small">
            <TableHead>
              <TableRow>
                <TableCell>Name</TableCell>
                <TableCell>Base URL</TableCell>
                <TableCell>Live models</TableCell>
                <TableCell>Key</TableCell>
                <TableCell>Status</TableCell>
                <TableCell align="right">Actions</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {loading && (
                <TableRow>
                  <TableCell colSpan={6} align="center" sx={{ py: 5 }}>
                    <CircularProgress size={28} />
                  </TableCell>
                </TableRow>
              )}

              {!loading && entries.length === 0 && (
                <TableRow>
                  <TableCell colSpan={6} align="center" sx={{ py: 6 }}>
                    <Typography color="text.secondary" gutterBottom>
                      No endpoints configured yet.
                    </Typography>
                    <Button variant="outlined" startIcon={<AddIcon />} onClick={openNew}>
                      Add your first endpoint
                    </Button>
                  </TableCell>
                </TableRow>
              )}

              {!loading &&
                entries.map((entry) => {
                  const result = testResults[entry.id];
                  return (
                    <TableRow key={entry.id} hover>
                      <TableCell>
                        <Typography variant="body2" fontWeight={500}>
                          {entry.name || entry.providerName}
                        </Typography>
                        {entry.enabled === false && (
                          <Chip size="small" label="disabled" sx={{ mt: 0.5 }} />
                        )}
                      </TableCell>
                      <TableCell>
                        {/* The WHOLE URL, port included. It used to be split
                            across two columns, which meant the thing another
                            program actually wants had to be reassembled by
                            hand from two cells and a guess about the path. */}
                        <Typography variant="caption" sx={{ fontFamily: 'monospace' }}>
                          {entry.endpoint}
                        </Typography>
                      </TableCell>
                      <TableCell>
                        {/* Live models only - what the endpoint reports right
                            now, never the configured wish-list. */}
                        {result === undefined ? (
                          <Stack direction="row" spacing={1} alignItems="center">
                            <CircularProgress size={12} />
                            <Typography variant="caption" color="text.secondary">
                              checking…
                            </Typography>
                          </Stack>
                        ) : !result.ok ? (
                          <Typography variant="caption" color="text.disabled">
                            offline
                          </Typography>
                        ) : (result.models || []).length === 0 ? (
                          <Typography variant="caption" color="text.secondary">
                            reachable, no models loaded
                          </Typography>
                        ) : (
                          <Stack direction="row" spacing={0.5} flexWrap="wrap" useFlexGap>
                            {result.models.slice(0, 3).map((m) => (
                              <Chip key={m} size="small" label={m} variant="outlined" color="success" />
                            ))}
                            {result.models.length > 3 && (
                              <Tooltip title={result.models.join(', ')}>
                                <Chip size="small" label={`+${result.models.length - 3}`} />
                              </Tooltip>
                            )}
                          </Stack>
                        )}
                      </TableCell>
                      <TableCell>
                        <Chip
                          size="small"
                          label={entry.apiKey ? 'set' : 'none'}
                          color={entry.apiKey ? 'success' : 'default'}
                          variant="outlined"
                        />
                      </TableCell>
                      <TableCell>
                        {testing === entry.id ? (
                          <CircularProgress size={16} />
                        ) : result ? (
                          <Tooltip title={result.message || ''}>
                            {result.ok ? (
                              <CheckCircleIcon color="success" fontSize="small" />
                            ) : (
                              <ErrorOutlineIcon color="error" fontSize="small" />
                            )}
                          </Tooltip>
                        ) : (
                          <Typography variant="caption" color="text.secondary">
                            untested
                          </Typography>
                        )}
                      </TableCell>
                      <TableCell align="right">
                        <Tooltip title="Base URL and API key, ready to paste">
                          <IconButton
                            size="small"
                            onClick={() => {
                              setConnectionFor(entry);
                              setShowConnectionKey(false);
                            }}
                          >
                            <KeyIcon fontSize="small" />
                          </IconButton>
                        </Tooltip>
                        <Button size="small" onClick={() => testConnection(entry)} disabled={testing === entry.id}>
                          Test
                        </Button>
                        <IconButton size="small" onClick={() => openEdit(entry)}>
                          <EditIcon fontSize="small" />
                        </IconButton>
                        <IconButton size="small" onClick={() => remove(entry)}>
                          <DeleteIcon fontSize="small" />
                        </IconButton>
                      </TableCell>
                    </TableRow>
                  );
                })}
            </TableBody>
          </Table>
        </TableContainer>
      </Paper>

      {/* Connection details.
          Everything another program needs to talk to this endpoint, in the
          form it needs it: one complete base URL with the port already in it,
          and the key in full. It was previously spread across a Base URL
          column, a separate Port column and a chip that only said whether a
          key existed - so pasting into an OpenAI-compatible client meant
          rebuilding the URL by hand and going to the edit dialog for the key. */}
      <Dialog
        open={Boolean(connectionFor)}
        onClose={() => setConnectionFor(null)}
        maxWidth="sm"
        fullWidth
      >
        <DialogTitle>{connectionFor?.name || 'Connection details'}</DialogTitle>
        <DialogContent dividers>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
            Paste these straight into any OpenAI-compatible client — Hermes, Openclaw, or
            anything else that asks for a base URL and an API key.
          </Typography>

          <TextField
            fullWidth
            size="small"
            label="Base URL"
            value={connectionFor?.endpoint || ''}
            InputProps={{
              readOnly: true,
              sx: { fontFamily: 'monospace' },
              endAdornment: (
                <InputAdornment position="end">
                  <Tooltip title="Copy base URL">
                    <IconButton
                      size="small"
                      onClick={() => copy(connectionFor?.endpoint || '', 'Base URL')}
                    >
                      <ContentCopyIcon fontSize="small" />
                    </IconButton>
                  </Tooltip>
                </InputAdornment>
              )
            }}
            helperText="Complete, including the port and the /v1 path."
            sx={{ mb: 2 }}
          />

          <TextField
            fullWidth
            size="small"
            label="API key"
            type={showConnectionKey ? 'text' : 'password'}
            value={connectionFor?.apiKey || ''}
            InputProps={{
              readOnly: true,
              sx: { fontFamily: 'monospace' },
              endAdornment: (
                <InputAdornment position="end">
                  <Tooltip title={showConnectionKey ? 'Hide' : 'Show'}>
                    <IconButton size="small" onClick={() => setShowConnectionKey((v) => !v)}>
                      {showConnectionKey ? (
                        <VisibilityOffIcon fontSize="small" />
                      ) : (
                        <VisibilityIcon fontSize="small" />
                      )}
                    </IconButton>
                  </Tooltip>
                  <Tooltip title="Copy API key">
                    <span>
                      <IconButton
                        size="small"
                        disabled={!connectionFor?.apiKey}
                        onClick={() => copy(connectionFor?.apiKey || '', 'API key')}
                      >
                        <ContentCopyIcon fontSize="small" />
                      </IconButton>
                    </span>
                  </Tooltip>
                </InputAdornment>
              )
            }}
            helperText={
              connectionFor?.apiKey
                ? 'Sent as the Authorization bearer token.'
                : 'This endpoint takes no key — leave the field blank in the other program.'
            }
          />

          {/* Local endpoints answer on loopback, which is only this machine.
              Saying so here saves the other program being pointed somewhere
              it cannot reach from another device. */}
          {/127\.0\.0\.1|localhost/.test(connectionFor?.endpoint || '') && (
            <Alert severity="info" sx={{ mt: 2 }}>
              This address is loopback, so it only works from a program running on this
              machine. From another device, use this machine&apos;s network address instead.
            </Alert>
          )}
        </DialogContent>
        <DialogActions>
          <Button
            onClick={() =>
              copy(
                `Base URL: ${connectionFor?.endpoint || ''}\nAPI key: ${connectionFor?.apiKey || '(none)'}`,
                'Both values'
              )
            }
          >
            Copy both
          </Button>
          <Button variant="contained" onClick={() => setConnectionFor(null)}>
            Close
          </Button>
        </DialogActions>
      </Dialog>

      <Dialog open={dialogOpen} onClose={() => setDialogOpen(false)} maxWidth="sm" fullWidth>
        <DialogTitle>{draft.id ? 'Edit endpoint' : 'Add endpoint'}</DialogTitle>
        <DialogContent dividers>
          <Grid container spacing={2} sx={{ mt: 0 }}>
            <Grid item xs={12}>
              <TextField
                select fullWidth size="small" label="Preset"
                value={draft.preset}
                onChange={(e) => applyPreset(e.target.value)}
                helperText="Fills host, port and path. Everything stays editable."
              >
                {PRESETS.map((p) => (
                  <MenuItem key={p.id} value={p.id}>{p.name}</MenuItem>
                ))}
              </TextField>
            </Grid>

            <Grid item xs={12}>
              <TextField
                fullWidth size="small" label="Name" required
                value={draft.name}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                placeholder="e.g. Local Ollama, Cluster gateway"
              />
            </Grid>

            <Grid item xs={8}>
              <TextField
                fullWidth size="small" label="Host" required
                value={draft.host}
                onChange={(e) => setDraft({ ...draft, host: e.target.value })}
                placeholder="http://127.0.0.1"
              />
            </Grid>
            <Grid item xs={4}>
              <TextField
                fullWidth size="small" label="Port" type="number"
                value={draft.port}
                onChange={(e) => setDraft({ ...draft, port: e.target.value })}
              />
            </Grid>

            <Grid item xs={12}>
              <TextField
                fullWidth size="small" label="Base path"
                value={draft.basePath}
                onChange={(e) => setDraft({ ...draft, basePath: e.target.value })}
                helperText={baseUrlPreview ? `Requests go to ${baseUrlPreview}chat/completions` : ' '}
              />
            </Grid>

            <Grid item xs={12}>
              <FormControlLabel
                control={
                  <Switch
                    checked={draft.useApiKey}
                    onChange={(e) => {
                      const on = e.target.checked;
                      // Turning it back on mints a fresh key rather than
                      // restoring the old one - a key that was switched off is
                      // one the user decided not to use.
                      setDraft((d) => ({
                        ...d,
                        useApiKey: on,
                        apiKey: on ? d.apiKey || generateApiKey() : ''
                      }));
                    }}
                  />
                }
                label="Use an API key"
              />
              <Typography variant="caption" color="text.secondary" display="block">
                {draft.useApiKey
                  ? 'Generated for you. Clients send it as a Bearer token.'
                  : 'No key is sent. Fine for a loopback endpoint that does not check one.'}
              </Typography>
            </Grid>

            {draft.useApiKey && (
              <Grid item xs={12}>
                <TextField
                  fullWidth size="small" label="API key"
                  type={showKey ? 'text' : 'password'}
                  value={draft.apiKey}
                  onChange={(e) => setDraft({ ...draft, apiKey: e.target.value })}
                  helperText="Editable — replace it with a key issued elsewhere if you have one."
                  InputProps={{
                    endAdornment: (
                      <InputAdornment position="end">
                        <Tooltip title="Generate a new key">
                          <IconButton
                            size="small"
                            onClick={() => setDraft((d) => ({ ...d, apiKey: generateApiKey() }))}
                            edge="end"
                          >
                            <RefreshIcon fontSize="small" />
                          </IconButton>
                        </Tooltip>
                        <IconButton size="small" onClick={() => setShowKey((v) => !v)} edge="end">
                          {showKey ? <VisibilityOffIcon fontSize="small" /> : <VisibilityIcon fontSize="small" />}
                        </IconButton>
                      </InputAdornment>
                    )
                  }}
                />
              </Grid>
            )}

            <Grid item xs={12}>
              <TextField
                fullWidth size="small" label="Models" multiline minRows={2}
                value={draft.models}
                onChange={(e) => setDraft({ ...draft, models: e.target.value })}
                placeholder="qwen3:8b, llama3.3:70b"
                helperText="Comma separated. Leave blank to pull the list from the endpoint on first use."
              />
            </Grid>

            <Grid item xs={12}>
              <FormControlLabel
                control={
                  <Switch
                    checked={draft.enabled}
                    onChange={(e) => setDraft({ ...draft, enabled: e.target.checked })}
                  />
                }
                label="Enabled"
              />
            </Grid>
          </Grid>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setDialogOpen(false)}>Cancel</Button>
          <Button variant="contained" onClick={save}>Save</Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
}
