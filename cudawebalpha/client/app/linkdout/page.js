'use client';

/**
 * LinkdOut - the servers you share compute with.
 *
 * A server is a cudawebDC swarm seen from the social side: someone hosts it,
 * people are invited into it, and the host says how much of their machine it
 * may use. The list shows only servers this account is approved and trusted to
 * be in - an untrusted membership shows as nothing at all, because the service
 * does not tell you that a private server exists.
 *
 * WHY EVERY SERVER CARRIES AN OVERLAY ADDRESS
 * -------------------------------------------
 * Two machines in different buildings have no way to find each other.
 * Tailscale gives each one a 100.x address that works from anywhere, so the
 * host publishes that and members point cudawebDC at it. Without one, a server
 * is a name in a list nobody can join - so the address appears wherever a
 * server does, and its absence is called out rather than left blank.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Alert,
  AlertTitle,
  Box,
  Button,
  Card,
  CardContent,
  Chip,
  CircularProgress,
  Divider,
  Grid,
  IconButton,
  Link,
  MenuItem,
  Paper,
  Slider,
  Stack,
  TextField,
  Tooltip,
  Typography
} from '@mui/material';
import AddIcon from '@mui/icons-material/Add';
import AttachFileIcon from '@mui/icons-material/AttachFile';
import AutoAwesomeIcon from '@mui/icons-material/AutoAwesome';
import CloseIcon from '@mui/icons-material/Close';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutline';
import DeleteSweepIcon from '@mui/icons-material/DeleteSweep';
import DownloadIcon from '@mui/icons-material/Download';
import MemoryIcon from '@mui/icons-material/Memory';
import SaveAltIcon from '@mui/icons-material/SaveAlt';
import InsertDriveFileIcon from '@mui/icons-material/InsertDriveFile';
import BusinessIcon from '@mui/icons-material/Business';
import ContentCopyIcon from '@mui/icons-material/ContentCopy';
import HubIcon from '@mui/icons-material/Hub';
import PersonIcon from '@mui/icons-material/Person';
import RefreshIcon from '@mui/icons-material/Refresh';
import SendIcon from '@mui/icons-material/Send';
import NextLink from 'next/link';
import { toast } from 'sonner';

import { saveTranscript } from '@/lib/chat/saveTranscript';

const LEVEL_LABEL = {
  org_admin: 'Organization admin',
  org_user: 'Organization member',
  personal_pro: 'Personal Pro',
  personal: 'Personal'
};

const LEVEL_BLURB = {
  org_admin:
    'You can create servers backed by your organization, invite people from outside it, and set how much of your machine each server may use.',
  org_user:
    'You can join servers you are invited to. Creating one needs an organization admin or a Personal Pro account.',
  personal_pro:
    'You can create independent servers — marked Not Corporate — and invite anyone on cudaweb, whatever kind of account they hold.',
  personal: 'You can join servers you are invited to. Personal Pro lets you create your own.'
};

const MB = 1024 * 1024;

function authToken() {
  if (typeof window === 'undefined') return '';
  return localStorage.getItem('auth_token') || localStorage.getItem('token') || '';
}

/**
 * Machines hosting servers this account has joined.
 *
 * Every machine runs its own LinkdOut over its own database, so a server
 * created on one machine only exists there. Redeeming its invite on a second
 * machine searched that machine's own empty table and answered "invalid code".
 * Remembering which host a server came from is what makes the second machine
 * able to ask the first.
 *
 * Only ever added by pasting an invite, never discovered - see the proxy.
 */
const HOSTS_KEY = 'linkdout_hosts';

function knownHosts() {
  if (typeof window === 'undefined') return [];
  try {
    const raw = JSON.parse(localStorage.getItem(HOSTS_KEY) || '[]');
    return Array.isArray(raw) ? raw.filter((h) => typeof h === 'string') : [];
  } catch (_) {
    return [];
  }
}

function rememberHost(host) {
  if (!host) return;
  const hosts = knownHosts();
  if (hosts.includes(host)) return;
  try {
    localStorage.setItem(HOSTS_KEY, JSON.stringify([...hosts, host]));
  } catch (_) {
    /* storage unavailable; this session still works */
  }
}

function forgetHost(host) {
  try {
    localStorage.setItem(HOSTS_KEY, JSON.stringify(knownHosts().filter((h) => h !== host)));
  } catch (_) {
    /* nothing to do */
  }
}

/** "CODE@host:port" - the form an invite takes once it has to cross machines. */
function splitInvite(text) {
  const raw = String(text || '').trim();
  const at = raw.lastIndexOf('@');
  if (at <= 0) return { code: raw, host: null };
  return { code: raw.slice(0, at).trim(), host: raw.slice(at + 1).trim() || null };
}

async function api(path, { method = 'GET', body, host = null } = {}) {
  const query = host ? `?host=${encodeURIComponent(host)}` : '';
  const res = await fetch(`/api/linkdout/${path}${query}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(authToken() ? { Authorization: `Bearer ${authToken()}` } : {})
    },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

const gb = (mb) => `${(Number(mb || 0) / 1024).toFixed(1)} GB`;

/**
 * When a post was written.
 *
 * The service stores seconds, the way every Unix timestamp is; Date wants
 * milliseconds. Handing it seconds put every post in January 1970, which is
 * the kind of wrong that is easy to read straight past.
 */
function postedAt(seconds) {
  const ms = Number(seconds || 0) * 1000;
  if (!Number.isFinite(ms) || ms <= 0) return '';
  return new Date(ms).toLocaleString();
}

/** A file size a person can read at a glance. */
function fileSize(bytes) {
  const n = Number(bytes || 0);
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

/**
 * How another machine reaches THIS app.
 *
 * The overlay or LAN address cudawebDC already publishes, on the app's own
 * port. Not loopback: an invite carrying 127.0.0.1 would send whoever redeemed
 * it to their own machine, which is precisely the confusion this is meant to
 * end.
 */
function inviteAddress(local) {
  const host = String(local?.dataAddress || '').split(':')[0];
  if (!host || /^(127\.|localhost|::1)/i.test(host)) return null;
  return `${host}:1717`;
}

/** The coordinator address members point cudawebDC at: this machine, port 31330. */
function localCoordinatorAddress(local) {
  if (!local?.dataAddress) return null;
  const host = String(local.dataAddress).split(':')[0];
  return host ? `${host}:31330` : null;
}

/** Tailscale hands out 100.64.0.0/10; anything else here is a local network. */
function overlayKind(local) {
  const host = String(local?.dataAddress || '').split(':')[0];
  if (!host) return null;
  const [a, b] = host.split('.').map(Number);
  return a === 100 && b >= 64 && b <= 127 ? 'tailscale' : 'lan';
}

export default function LinkdOutPage() {
  const [me, setMe] = useState(null);
  const [servers, setServers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  // This machine, as cudawebDC sees it. What makes a server joinable is this
  // machine's overlay address, so it is read from the same place the swarm
  // reads it rather than typed in by hand.
  const [local, setLocal] = useState(null);

  const [draft, setDraft] = useState({ name: '', description: '', model_id: '' });
  // Models on THIS machine. A server's model is chosen from what its host
  // actually has, because the host is the one that must be able to load it.
  const [localModels, setLocalModels] = useState([]);

  const [creating, setCreating] = useState(false);
  const [joinCode, setJoinCode] = useState('');
  // Every code each server this machine administers is currently accepting.
  // Keyed by server id. Loaded with the page, so a code is never lost to
  // navigating away - the failure this replaces.
  const [invitesByServer, setInvitesByServer] = useState({});

  // People this account shares a server with. Shown whether or not any server
  // is active, because who you are connected to is the thing that survives a
  // server being torn down and rebuilt.
  const [connections, setConnections] = useState({ connections: [], in_org: 0, outside_org: 0 });

  const [selected, setSelected] = useState(null);
  const [feed, setFeed] = useState([]);
  const [mayModerate, setMayModerate] = useState(false);
  const [post, setPost] = useState('');
  // Files uploaded against the selected server and not yet posted. They live
  // on the service, not in this page, so a reload does not strand them.
  const [staged, setStaged] = useState([]);
  const [uploading, setUploading] = useState(false);
  const [posting, setPosting] = useState(false);
  const [evaluating, setEvaluating] = useState(false);
  const fileRef = useRef(null);
  // Placing the server's model across its machines. Creating a server records
  // WHICH model it runs; this is what actually puts it anywhere.
  const [loadingModel, setLoadingModel] = useState(false);
  const [modelState, setModelState] = useState(null);
  const [allocation, setAllocation] = useState({ vram_limit_mb: 0, ram_limit_mb: 0 });

  const loadLocal = useCallback(async () => {
    try {
      const res = await fetch('/api/cudawebdc/nodes', { cache: 'no-store' });
      const data = await res.json();
      const self = (data.nodes || []).find((n) => n.isSelf) || null;
      const withAddress = (data.nodes || []).find((n) => n.dataAddress) || null;
      setLocal({
        hostname: self?.hostname || null,
        vramTotalMb: Math.round((self?.vramTotal || 0) / MB),
        ramTotalMb: Math.round((self?.ramTotal || 0) / MB),
        dataAddress: self?.dataAddress || withAddress?.dataAddress || null,
        coordinatorUrl: data.coordinatorUrl || null
      });
    } catch (_) {
      setLocal(null);
    }
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const info = await api('me');
      setMe(info);

      // This machine's own servers, plus those on every machine an invite has
      // brought us to. Each server remembers where it lives, because every
      // later call about it - feed, files, members, loading its model - has to
      // go back to the same machine.
      const mine = (await api('servers')).servers || [];
      const remote = [];
      for (const host of knownHosts()) {
        try {
          const theirs = (await api('servers', { host })).servers || [];
          remote.push(...theirs.map((server) => ({ ...server, host })));
        } catch (_) {
          // That machine is off, or off the network. Not a reason to fail the
          // page - the servers on this one are still usable.
        }
      }
      setServers([...mine, ...remote]);
      try {
        setConnections(await api('connections'));
      } catch (_) {
        // A connections list that fails is not a reason to blank the page.
        setConnections({ connections: [], in_org: 0, outside_org: 0 });
      }
      setError(null);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  const loadLocalModels = useCallback(async () => {
    try {
      const res = await fetch('/api/models/local-huggingface?trainableOnly=false');
      const data = await res.json();
      const list = Array.isArray(data) ? data : data.models || [];
      setLocalModels(
        list
          .filter((m) => m.isComplete !== false)
          .map((m) => m.modelName || m.modelId || m.path)
          .filter(Boolean)
      );
    } catch (_) {
      setLocalModels([]);
    }
  }, []);

  useEffect(() => {
    load();
    loadLocal();
    loadLocalModels();
  }, [load, loadLocal, loadLocalModels]);


  const loadFeed = useCallback(async (serverId, host = null) => {
    try {
      const data = await api(`servers/${serverId}/feed`, { host });
      setFeed(data.posts || []);
      // Whether the delete buttons appear is the service's answer, not this
      // page's guess - the same answer it will enforce when one is clicked.
      setMayModerate(Boolean(data.may_moderate));
    } catch (err) {
      toast.error(err.message);
      setFeed([]);
      setMayModerate(false);
    }
  }, []);

  const loadStaged = useCallback(async (serverId, host = null) => {
    try {
      const data = await api(`servers/${serverId}/files`, { host });
      setStaged(data.files || []);
    } catch (_) {
      // An upload nobody can list is not worth blanking the feed over.
      setStaged([]);
    }
  }, []);

  const openServer = useCallback(
    async (server) => {
      setSelected(server);
      setAllocation({
        vram_limit_mb: server.vram_limit_mb || 0,
        ram_limit_mb: server.ram_limit_mb || 0
      });
      setPost('');
      await Promise.all([loadFeed(server.id, server.host), loadStaged(server.id, server.host)]);
    },
    [loadFeed, loadStaged]
  );

  const createServer = async () => {
    if (!draft.name.trim()) return;
    setCreating(true);
    try {
      const created = await api('servers', {
        method: 'POST',
        body: {
          name: draft.name.trim(),
          description: draft.description.trim() || null,
          model_id: draft.model_id || null,
          // Published at creation, so an invited member has somewhere to point.
          overlay_address: localCoordinatorAddress(local),
          overlay_kind: overlayKind(local),
          // Offer the whole machine to begin with; the host lowers it below.
          vram_limit_mb: local?.vramTotalMb || 0,
          ram_limit_mb: local?.ramTotalMb || 0
        }
      });
      setServers((prev) => [created, ...prev]);
      setDraft({ name: '', description: '', model_id: '' });
      toast.success(`${created.name} created`);
    } catch (err) {
      toast.error(err.message);
    } finally {
      setCreating(false);
    }
  };

  /**
   * The codes a server is currently accepting.
   *
   * Read from the service rather than remembered from the moment of minting.
   * The code used to exist only in `invite` above, so leaving the tab lost it
   * for good while the server carried on accepting it - visible to nobody.
   */
  const loadInvites = useCallback(async (server) => {
    if (!server?.is_admin) return;
    try {
      const data = await api(`servers/${server.id}/invites`, { host: server.host });
      setInvitesByServer((prev) => ({ ...prev, [server.id]: data.invites || [] }));
    } catch (_) {
      // An older service on that machine has no such route. Nothing is broken;
      // there is simply nothing to list.
    }
  }, []);

  // MUST STAY BELOW loadInvites.
  //
  // A dependency array is evaluated during render, so naming a `const` that
  // is declared further down the component body reaches it in its temporal
  // dead zone: React throws
  //   ReferenceError: Cannot access 'loadInvites' before initialization
  // on the FIRST render, the whole tree unmounts, and the tab is a white
  // screen reading "Application error: a client-side exception has occurred".
  // Nothing about that message points here.
  //
  // Fetching them on every change of the server list is what makes the codes
  // survive leaving the tab: the page rebuilds them from the service instead
  // of relying on what happened to be in memory.
  useEffect(() => {
    for (const server of servers) {
      if (server.is_admin) loadInvites(server);
    }
  }, [servers, loadInvites]);

  const revokeInvite = async (server, inviteId) => {
    try {
      await api(`servers/${server.id}/invites/${inviteId}`, {
        host: server.host,
        method: 'DELETE'
      });
      toast.success('Invite turned off');
      loadInvites(server);
    } catch (err) {
      toast.error(err.message);
    }
  };

  const mintInvite = async (server) => {
    try {
      const result = await api(`servers/${server.id}/invites`, {
        host: server.host,
        method: 'POST',
        body: { max_uses: 999, expires_in_days: 14 }
      });
      // Nothing is stashed in component state any more. The code appears in
      // the server's Invite codes panel, which reads it back from the
      // service - one place to look, and one that survives leaving the tab.
      // Showing it here too was the same code twice on one screen.
      loadInvites(server);
      toast.success(`Invite created for ${server.name}`);
    } catch (err) {
      toast.error(err.message);
    }
  };

  const joinServer = async () => {
    if (!joinCode.trim()) return;
    const { code, host } = splitInvite(joinCode);
    if (!code) return;

    // Sending the sign-in token to another machine is a real disclosure, so it
    // is asked rather than assumed. The machine is one the person was given by
    // whoever invited them; it is never discovered.
    if (host) {
      const ok = window.confirm(
        `This invite is for a server hosted on ${host}.\n\n` +
          'Joining asks that machine to admit you, which means sending it your ' +
          'cudaweb sign-in so it can check who you are. Only continue if you ' +
          'trust whoever gave you this code.'
      );
      if (!ok) return;
    }

    try {
      const joined = await api('servers/join', { method: 'POST', body: { code }, host });
      if (host) rememberHost(host);
      toast.success(`Joined ${joined.name}`);
      setJoinCode('');
      ensureModel(joined);
      load();
    } catch (err) {
      // The commonest mistake by far, now that a code can be for another
      // machine: pasting only the half before the @.
      if (!host && /not valid/i.test(err.message)) {
        toast.error(
          `${err.message} If the server is on another machine, the invite ends in ` +
            '"@address" — paste the whole thing.'
        );
      } else {
        toast.error(err.message);
      }
    }
  };

  /**
   * Make sure this machine has the model a server runs.
   *
   * A member who joins a server holds part of its model, and the layers are
   * read from their own disk - the swarm does not stream weights between
   * machines. So joining without the checkpoint means being on the roster and
   * useless to it. The download is queued rather than awaited: it is gigabytes,
   * and the person who just joined should not be staring at a spinner.
   */
  const ensureModel = useCallback(
    async (server) => {
      const modelId = server?.model_id;
      if (!modelId) return;
      if (localModels.includes(modelId)) return;

      const downloader = typeof window !== 'undefined' && window.electron?.downloadManager;
      if (!downloader?.addDownload) {
        toast.info(`${server.name} runs ${modelId}. Download it on the Hugging Face tab to take part.`);
        return;
      }

      try {
        await downloader.addDownload(modelId, {});
        toast.success(`Downloading ${modelId} for ${server.name}`);
      } catch (err) {
        toast.error(`Could not start downloading ${modelId}: ${err.message}`);
      }
    },
    [localModels]
  );



  const saveAllocation = async () => {
    if (!selected) return;
    try {
      const updated = await api(`servers/${selected.id}/allocation`, {
        host: selected.host,
        method: 'PUT',
        body: {
          ...allocation,
          overlay_address: localCoordinatorAddress(local),
          overlay_kind: overlayKind(local)
        }
      });
      setServers((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
      setSelected(updated);
      toast.success('Allocation saved');
    } catch (err) {
      toast.error(err.message);
    }
  };

  /** Post what is written and whatever is staged, with an evaluation or not. */
  const submitPost = async (evaluation = null, model = null) => {
    if (!selected) return;
    const text = post.trim();
    if (!text && !staged.length && !evaluation) return;

    setPosting(true);
    try {
      const created = await api(`servers/${selected.id}/feed`, {
        host: selected.host,
        method: 'POST',
        body: {
          body: text,
          attachment_ids: staged.map((f) => f.id),
          evaluation,
          model
        }
      });
      setFeed((prev) => [created, ...prev]);
      setPost('');
      setStaged([]);
    } catch (err) {
      toast.error(err.message);
    } finally {
      setPosting(false);
    }
  };

  const onUpload = async (event) => {
    const files = Array.from(event.target.files || []);
    if (!files.length || !selected) return;
    setUploading(true);
    for (const file of files) {
      const form = new FormData();
      form.append('file', file);
      try {
        const res = await fetch(
          `/api/linkdout/files?serverId=${selected.id}${
            selected.host ? `&host=${encodeURIComponent(selected.host)}` : ''
          }`,
          {
            method: 'POST',
            headers: authToken() ? { Authorization: `Bearer ${authToken()}` } : {},
            body: form
          }
        );
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
        setStaged((prev) => [...prev, data]);
      } catch (err) {
        toast.error(`${file.name}: ${err.message}`);
      }
    }
    setUploading(false);
    if (fileRef.current) fileRef.current.value = '';
  };

  const discardStaged = async (file) => {
    if (!selected) return;
    try {
      const res = await fetch(
        `/api/linkdout/files?serverId=${selected.id}&id=${file.id}${
          selected.host ? `&host=${encodeURIComponent(selected.host)}` : ''
        }`,
        { method: 'DELETE', headers: authToken() ? { Authorization: `Bearer ${authToken()}` } : {} }
      );
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `HTTP ${res.status}`);
      setStaged((prev) => prev.filter((f) => f.id !== file.id));
    } catch (err) {
      toast.error(err.message);
    }
  };

  /**
   * Save a posted file.
   *
   * Fetched and handed to the browser as a blob rather than linked to
   * directly, because the request needs an Authorization header and a plain
   * link cannot carry one. Putting the token in the URL instead would write a
   * live credential into history, referrers and any log in the way.
   */
  const downloadAttachment = async (file) => {
    if (!selected) return;
    try {
      const res = await fetch(
        `/api/linkdout/files?serverId=${selected.id}&id=${file.id}${
          selected.host ? `&host=${encodeURIComponent(selected.host)}` : ''
        }`,
        { headers: authToken() ? { Authorization: `Bearer ${authToken()}` } : {} }
      );
      if (!res.ok) {
        throw new Error((await res.json().catch(() => ({}))).error || `HTTP ${res.status}`);
      }
      const blob = await res.blob();

      // Filed under File Management as well as handed to the browser: a file
      // shared in a feed is something people come back for, and the browser's
      // download folder is not somewhere this app can show them.
      const form = new FormData();
      form.append('source', 'linkdout');
      form.append('name', file.name || 'download');
      form.append('file', blob, file.name || 'download');
      fetch('/api/library', { method: 'POST', body: form }).catch(() => {
        /* the browser copy below is the one that matters */
      });

      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = file.name || 'download';
      link.click();
      URL.revokeObjectURL(url);
      toast.success(`${file.name} saved — also in File Management`);
    } catch (err) {
      toast.error(`Could not download ${file.name}: ${err.message}`);
    }
  };

  /**
   * Have the server's model read this, then share both.
   *
   * Shown before it is posted rather than after: a model's reading of somebody's
   * document going into a shared feed unseen is not something to do quietly.
   */
  const evaluateAndShare = async () => {
    if (!selected) return;
    if (!selected.model_id) {
      toast.error('This server has no model set, so there is nothing to evaluate with.');
      return;
    }
    const text = post.trim();
    if (!text && !staged.length) {
      toast.error('Write something or attach a file first');
      return;
    }

    setEvaluating(true);
    try {
      const res = await fetch('/api/linkdout/evaluate', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(authToken() ? { Authorization: `Bearer ${authToken()}` } : {})
        },
        body: JSON.stringify({
          serverId: selected.id,
          host: selected.host || null,
          model: selected.model_id,
          text,
          attachmentIds: staged.map((f) => f.id)
        })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      await submitPost(data.evaluation, data.model || selected.model_id);
      toast.success('Evaluated and shared');
    } catch (err) {
      toast.error(err.message);
    } finally {
      setEvaluating(false);
    }
  };

  /**
   * Put this server's model on its machines.
   *
   * The same placement cudawebDC does, pointed at this server's coordinator
   * instead of this machine's own - see app/api/linkdout/load. Until this has
   * run, the server has a model id and no layers anywhere, which is why asking
   * it to evaluate anything failed.
   */
  const loadServerModel = async () => {
    if (!selected) return;
    if (!selected.model_id) {
      toast.error('This server has no model set.');
      return;
    }
    setLoadingModel(true);
    setModelState(null);
    try {
      const res = await fetch('/api/linkdout/load', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(authToken() ? { Authorization: `Bearer ${authToken()}` } : {})
        },
        body: JSON.stringify({ serverId: selected.id, host: selected.host || null })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      setModelState({
        ok: true,
        text: `${selected.model_id} is loaded across ${Object.keys(data.byNode || {}).length || 1} machine(s).`
      });
      toast.success(`${selected.model_id} loaded`);
    } catch (err) {
      setModelState({ ok: false, text: err.message });
      toast.error(err.message);
    } finally {
      setLoadingModel(false);
    }
  };

  /** This feed as a text file - posts, evaluations and what was attached. */
  const saveFeed = () => {
    if (!selected || !feed.length) {
      toast.error('There is nothing in this feed yet');
      return;
    }
    // Oldest first when written down: the feed shows newest at the top, which
    // is right for reading it live and wrong for reading it afterwards.
    const ordered = [...feed].reverse();
    const { name } = saveTranscript({
      title: `LinkdOut feed - ${selected.name}`,
      subtitle: selected.model_id ? `Server model: ${selected.model_id}` : null,
      entries: ordered,
      format: (entry) => {
        const parts = [entry.body || ''];
        if (entry.attachments?.length) {
          parts.push(`Files: ${entry.attachments.map((a) => a.name).join(', ')}`);
        }
        if (entry.evaluation) {
          parts.push(`--- Evaluated by ${entry.model || 'the server model'} ---`);
          parts.push(entry.evaluation);
        }
        return {
          who: entry.author,
          at: entry.created_at,
          text: parts.filter(Boolean).join('\n\n')
        };
      }
    });
    toast.success(`Saved ${name}`);
  };

  /** Empty the whole feed. A different decision from removing one post. */
  const clearFeed = async () => {
    if (!selected) return;
    const count = feed.length;
    if (
      !window.confirm(
        `Delete this entire feed? ${count} post${count === 1 ? '' : 's'} and every file posted ` +
          'with them will be removed for everyone, permanently.'
      )
    ) {
      return;
    }
    try {
      const result = await api(`servers/${selected.id}/feed`, {
        method: 'DELETE',
        host: selected.host
      });
      setFeed([]);
      toast.success(
        `Feed cleared — ${result.posts_removed} post(s) and ${result.files_removed} file(s) removed`
      );
    } catch (err) {
      toast.error(err.message);
    }
  };

  /** Admins clear things out of the feed - the post, and its files with it. */
  const deletePost = async (entry) => {
    if (!selected) return;
    if (!window.confirm('Remove this from the feed? Any files posted with it are deleted too.')) {
      return;
    }
    try {
      await api(`servers/${selected.id}/feed/${entry.id}`, {
        method: 'DELETE',
        host: selected.host
      });
      setFeed((prev) => prev.filter((p) => p.id !== entry.id));
      toast.success('Removed from the feed');
    } catch (err) {
      toast.error(err.message);
    }
  };

  if (loading) {
    return (
      <Box sx={{ p: 6, textAlign: 'center' }}>
        <CircularProgress size={26} />
      </Box>
    );
  }

  return (
    <Box sx={{ p: 3, maxWidth: 1400, mx: 'auto' }}>
      <Stack direction="row" alignItems="center" justifyContent="space-between" sx={{ mb: 2 }}>
        <Box>
          <Typography variant="h4" fontWeight={600}>LinkdOut</Typography>
          <Typography variant="body2" color="text.secondary">
            The servers you share compute with.
          </Typography>
        </Box>
        <Button
          startIcon={<RefreshIcon />}
          onClick={() => {
            load();
            loadLocal();
          }}
        >
          Refresh
        </Button>
      </Stack>

      {error && (
        <Alert severity="error" sx={{ mb: 2 }}>
          <AlertTitle>LinkdOut is not answering</AlertTitle>
          {error}
        </Alert>
      )}

      {me && (
        <Alert
          severity="info"
          icon={
            me.level === 'org_admin' ? (
              <BusinessIcon fontSize="inherit" />
            ) : (
              <PersonIcon fontSize="inherit" />
            )
          }
          sx={{ mb: 2 }}
        >
          <AlertTitle>{LEVEL_LABEL[me.level] || me.level}</AlertTitle>
          {LEVEL_BLURB[me.level]}
        </Alert>
      )}

      {/* ---- this machine ---- */}
      <Paper variant="outlined" sx={{ p: 2, mb: 3 }}>
        <Stack direction="row" alignItems="center" spacing={1} sx={{ mb: 1 }}>
          <HubIcon fontSize="small" color="primary" />
          <Typography variant="subtitle1" fontWeight={600}>This machine</Typography>
        </Stack>
        {local?.dataAddress ? (
          <>
            <Typography variant="body2">
              <strong>{local.hostname}</strong> · {gb(local.vramTotalMb)} VRAM ·{' '}
              {gb(local.ramTotalMb)} RAM
            </Typography>
            <Typography variant="caption" color="text.secondary">
              Reachable at <code>{local.dataAddress}</code>
              {overlayKind(local) === 'tailscale'
                ? ' — a Tailscale address, so members reach it from any network.'
                : ' — a local network address, which only works for members on the same network. Install Tailscale on both machines to span sites.'}
            </Typography>
          </>
        ) : (
          <Typography variant="body2" color="text.secondary">
            cudawebDC has not published an address for this machine yet, so a server created here
            would have nowhere for members to connect. Open the cudawebDC tab first.
          </Typography>
        )}
      </Paper>

      {/* The profile itself lives on the Profile tab and is approved on the
          Organization tab. It used to be edited here as well, which meant the
          same record had three front doors - and the one on this page was the
          only one that could not show what an admin had already confirmed
          against what a person had just typed. */}
      <Alert severity="info" icon={<PersonIcon />} sx={{ mb: 3 }}>
        <AlertTitle>Your profile is on the Profile tab</AlertTitle>
        Your role, skills, education and work history are edited there and shown to the people
        you share servers with once an administrator confirms them.{' '}
        <Link component={NextLink} href="/profile">
          Open the Profile tab
        </Link>
        {me?.may_create_servers ? (
          <>
            {' '}Profiles waiting on you are approved on the{' '}
            <Link component={NextLink} href="/organization">
              Organization tab
            </Link>
            .
          </>
        ) : null}
      </Alert>

      <Grid container spacing={3}>
        {/* ---- servers ---- */}
        <Grid item xs={12} md={4}>
          <Typography variant="h6" sx={{ mb: 1 }}>
            Your servers {servers.length > 0 && `(${servers.length})`}
          </Typography>

          {servers.length === 0 && (
            <Alert severity="info" sx={{ mb: 2 }}>
              You are not in any servers yet. Redeem an invite below, or create one if your account
              allows it.
            </Alert>
          )}

          <Stack spacing={1.5} sx={{ mb: 3 }}>
            {servers.map((server) => (
              <Card
                key={server.id}
                variant="outlined"
                sx={{
                  cursor: 'pointer',
                  borderColor: selected?.id === server.id ? 'primary.main' : 'divider'
                }}
                onClick={() => openServer(server)}
              >
                <CardContent sx={{ pb: 1.5 }}>
                  <Stack direction="row" alignItems="center" spacing={1} sx={{ mb: 0.5 }}>
                    <Typography variant="subtitle1" fontWeight={600}>{server.name}</Typography>
                    <Chip
                      size="small"
                      label={server.kind === 'corporate' ? 'Corporate' : 'Not Corporate'}
                      color={server.kind === 'corporate' ? 'primary' : 'default'}
                      variant="outlined"
                    />
                    {server.is_admin && (
                      <Chip size="small" label="admin" color="success" variant="outlined" />
                    )}
                  </Stack>
                  {server.description && (
                    <Typography variant="body2" color="text.secondary">
                      {server.description}
                    </Typography>
                  )}
                  <Typography variant="caption" color="text.secondary" display="block" sx={{ mt: 0.5 }}>
                    {server.member_count} member{server.member_count === 1 ? '' : 's'}
                    {server.model_id ? ` · ${server.model_id}` : ' · no model set'}
                    {server.vram_limit_mb ? ` · ${gb(server.vram_limit_mb)} VRAM offered` : ''}
                  </Typography>
                  <Typography
                    variant="caption"
                    color={server.overlay_address ? 'text.secondary' : 'warning.main'}
                    display="block"
                  >
                    {server.overlay_address
                      ? `Connect cudawebDC to ${server.overlay_address}`
                      : 'No address published — members cannot reach this server yet'}
                  </Typography>
                  {server.is_admin && (
                    <Paper
                      variant="outlined"
                      sx={{ mt: 1.5, p: 1.5 }}
                      onClick={(e) => e.stopPropagation()}
                    >
                      {/* The codes this server accepts, in full and always on
                          screen. They used to be shown once and stored only as
                          a hash, so leaving the tab lost the only copy while
                          the server carried on accepting it. */}
                      <Stack
                        direction="row"
                        alignItems="center"
                        justifyContent="space-between"
                        sx={{ mb: 1 }}
                      >
                        <Typography variant="subtitle2">Invite codes</Typography>
                        <Button size="small" variant="outlined" onClick={() => mintInvite(server)}>
                          Create invite
                        </Button>
                      </Stack>

                      {(invitesByServer[server.id] || []).length === 0 && (
                        <Typography variant="caption" color="text.secondary">
                          No codes yet. Create one and send it to whoever should join.
                        </Typography>
                      )}

                      {(invitesByServer[server.id] || []).map((row) => {
                        const where = server.host || inviteAddress(local) || '';
                        const shareable = row.code
                          ? (where ? `${row.code}@${where}` : row.code)
                          : null;
                        const dead = row.expired || row.exhausted;
                        return (
                          <Box
                            key={row.id}
                            sx={{
                              mb: 1,
                              p: 1,
                              borderRadius: 1,
                              bgcolor: 'action.hover',
                              opacity: dead ? 0.6 : 1
                            }}
                          >
                            {shareable ? (
                              <Stack direction="row" alignItems="center" spacing={1}>
                                <Box
                                  component="code"
                                  sx={{
                                    flexGrow: 1,
                                    fontFamily: 'monospace',
                                    fontSize: '1rem',
                                    wordBreak: 'break-all',
                                    // Selected as one unit: the whole line is what
                                    // gets pasted, address included.
                                    userSelect: 'all'
                                  }}
                                >
                                  {shareable}
                                </Box>
                                <Tooltip title="Copy">
                                  <IconButton
                                    size="small"
                                    onClick={() => {
                                      navigator.clipboard.writeText(shareable);
                                      toast.success('Copied');
                                    }}
                                  >
                                    <ContentCopyIcon fontSize="inherit" />
                                  </IconButton>
                                </Tooltip>
                              </Stack>
                            ) : (
                              /* Only its hash was ever stored, so this one can
                                 never be displayed again. Saying so plainly, with
                                 what to do instead, beats a placeholder that reads
                                 like a loading state. */
                              <Typography variant="body2" color="warning.main">
                                This code cannot be shown - it was created before codes were kept,
                                and only its hash was stored. It still works for anyone who already
                                has it. Create a new invite to share one, then turn this off.
                              </Typography>
                            )}

                            <Stack direction="row" alignItems="center" spacing={1} sx={{ mt: 0.75 }}>
                              <Chip
                                size="small"
                                variant="outlined"
                                label={`${row.useCount}/${row.maxUses} used`}
                              />
                              {row.expired && (
                                <Chip size="small" color="warning" variant="outlined" label="expired" />
                              )}
                              {row.exhausted && !row.expired && (
                                <Chip size="small" color="warning" variant="outlined" label="used up" />
                              )}
                              <Box sx={{ flexGrow: 1 }} />
                              <Button
                                size="small"
                                color="warning"
                                onClick={() => revokeInvite(server, row.id)}
                              >
                                Turn off
                              </Button>
                            </Stack>
                          </Box>
                        );
                      })}

                      {!(server.host || inviteAddress(local)) ? (
                        <Typography variant="caption" color="warning.main" display="block">
                          This machine has not published a network address yet, so these codes can
                          only be redeemed here. Open the cudawebDC tab to publish one.
                        </Typography>
                      ) : (
                        <Typography variant="caption" color="text.secondary" display="block">
                          Send the whole line, address included - the part after the @ is the
                          machine hosting this server, which is where the code is redeemed.
                        </Typography>
                      )}
                    </Paper>
                  )}
                </CardContent>
              </Card>
            ))}
          </Stack>


          <Paper variant="outlined" sx={{ p: 2, mb: 2 }}>
            <Typography variant="subtitle2" sx={{ mb: 1 }}>Join with an invite</Typography>
            <Stack direction="row" spacing={1}>
              <TextField
                size="small"
                fullWidth
                placeholder="ABCD-EF12-3456"
                placeholder="CODE@address"
                value={joinCode}
                onChange={(e) => setJoinCode(e.target.value)}
              />
              <Button variant="contained" onClick={joinServer} disabled={!joinCode.trim()}>
                Join
              </Button>
            </Stack>
          </Paper>

          {me?.may_create_servers && (
            <Paper variant="outlined" sx={{ p: 2 }}>
              <Typography variant="subtitle2" sx={{ mb: 1 }}>Create a server</Typography>
              <Stack spacing={1.5}>
                <TextField
                  size="small"
                  label="Name"
                  value={draft.name}
                  onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))}
                />
                <TextField
                  size="small"
                  label="Description"
                  multiline
                  minRows={2}
                  value={draft.description}
                  onChange={(e) => setDraft((d) => ({ ...d, description: e.target.value }))}
                />
                <TextField
                  size="small"
                  select
                  label="Model"
                  value={draft.model_id}
                  onChange={(e) => setDraft((d) => ({ ...d, model_id: e.target.value }))}
                  helperText={
                    localModels.length
                      ? 'Members who join without this model download it automatically.'
                      : 'No models on this machine yet — download one on the Hugging Face tab.'
                  }
                >
                  <MenuItem value="">
                    <em>None for now</em>
                  </MenuItem>
                  {localModels.map((id) => (
                    <MenuItem key={id} value={id}>{id}</MenuItem>
                  ))}
                </TextField>
                <Button
                  variant="contained"
                  startIcon={<AddIcon />}
                  onClick={createServer}
                  disabled={creating || !draft.name.trim()}
                >
                  {creating ? 'Creating…' : 'Create'}
                </Button>
                <Typography variant="caption" color="text.secondary">
                  This machine hosts it, at {localCoordinatorAddress(local) || 'no address yet'}.
                </Typography>
              </Stack>
            </Paper>
          )}
        </Grid>

        {/* ---- the selected server ---- */}
        <Grid item xs={12} md={5}>
          {!selected ? (
            <Alert severity="info">
              Choose a server to see its feed and what it has been given.
            </Alert>
          ) : (
            <>
              <Typography variant="h6" sx={{ mb: 1 }}>{selected.name}</Typography>

              {selected.is_admin && (
                <Paper variant="outlined" sx={{ p: 2, mb: 2 }}>
                  <Typography variant="subtitle2" sx={{ mb: 0.5 }}>
                    What this machine gives {selected.name}
                  </Typography>
                  <Typography variant="caption" color="text.secondary" display="block" sx={{ mb: 2 }}>
                    An offer, not a reservation: cudawebDC places layers within it when a model is
                    loaded across the server, and the rest of the card stays yours.
                  </Typography>

                  <Typography variant="caption" color="text.secondary">
                    VRAM · {gb(allocation.vram_limit_mb)} of {gb(local?.vramTotalMb || 0)}
                  </Typography>
                  <Slider
                    size="small"
                    value={allocation.vram_limit_mb}
                    max={local?.vramTotalMb || 1}
                    step={256}
                    onChange={(_e, v) => setAllocation((a) => ({ ...a, vram_limit_mb: v }))}
                  />

                  <Typography variant="caption" color="text.secondary">
                    System RAM · {gb(allocation.ram_limit_mb)} of {gb(local?.ramTotalMb || 0)}
                  </Typography>
                  <Slider
                    size="small"
                    color="secondary"
                    value={allocation.ram_limit_mb}
                    max={local?.ramTotalMb || 1}
                    step={512}
                    onChange={(_e, v) => setAllocation((a) => ({ ...a, ram_limit_mb: v }))}
                  />

                  <Button variant="contained" size="small" sx={{ mt: 1 }} onClick={saveAllocation}>
                    Save allocation
                  </Button>
                </Paper>
              )}

              {/* The server's model, and whether it is anywhere yet. Recording a
                  model when the server is created does not place it; this is
                  what does, using cudawebDC's placement against this server's
                  own coordinator. */}
              <Paper variant="outlined" sx={{ p: 2, mb: 2 }}>
                <Stack direction="row" alignItems="center" spacing={1} sx={{ mb: 0.5 }}>
                  <MemoryIcon fontSize="small" color="primary" />
                  <Typography variant="subtitle2">Model</Typography>
                  {selected.model_id ? (
                    <Chip size="small" variant="outlined" label={selected.model_id} />
                  ) : (
                    <Chip size="small" variant="outlined" color="warning" label="none set" />
                  )}
                </Stack>

                {selected.model_id ? (
                  <>
                    <Typography variant="caption" color="text.secondary" display="block" sx={{ mb: 1.5 }}>
                      {selected.host
                        ? `This server is hosted on ${selected.host}. Its model is loaded from that machine, where the checkpoint is measured and its coordinator runs — an admin there presses this.`
                        : `Loading spreads ${selected.model_id} across the machines in this server and reads the weights onto their cards. Until it has run, the server knows which model it runs but no machine is holding any of it — which is why evaluating would fail.`}
                    </Typography>
                    <Button
                      size="small"
                      variant="contained"
                      startIcon={loadingModel ? <CircularProgress size={16} /> : <MemoryIcon />}
                      onClick={loadServerModel}
                      disabled={loadingModel || Boolean(selected.host)}
                    >
                      {loadingModel ? 'Loading across the server…' : 'Load model across this server'}
                    </Button>
                    {modelState && (
                      <Alert
                        severity={modelState.ok ? 'success' : 'error'}
                        sx={{ mt: 1.5 }}
                        onClose={() => setModelState(null)}
                      >
                        {modelState.text}
                      </Alert>
                    )}
                  </>
                ) : (
                  <Typography variant="caption" color="text.secondary">
                    No model is set for this server, so there is nothing to load and nothing to
                    evaluate with. Its admin chooses one when creating it.
                  </Typography>
                )}
              </Paper>

              <Paper variant="outlined" sx={{ p: 2 }}>
                <Stack direction="row" alignItems="center" spacing={1} sx={{ mb: 1 }}>
                  <Typography variant="subtitle2">Feed</Typography>
                  {mayModerate && (
                    <Chip size="small" variant="outlined" color="secondary" label="You moderate this feed" />
                  )}
                  <Box sx={{ flexGrow: 1 }} />
                  {feed.length > 0 && (
                    <Tooltip title="Save this feed as a text file">
                      <Button size="small" startIcon={<SaveAltIcon />} onClick={saveFeed}>
                        Save chat
                      </Button>
                    </Tooltip>
                  )}
                  {mayModerate && feed.length > 0 && (
                    <Tooltip title="Delete this entire feed, and every file posted to it">
                      <Button
                        size="small"
                        color="error"
                        startIcon={<DeleteSweepIcon />}
                        onClick={clearFeed}
                      >
                        Clear feed
                      </Button>
                    </Tooltip>
                  )}
                </Stack>

                <TextField
                  size="small"
                  fullWidth
                  multiline
                  maxRows={6}
                  placeholder={`Post to ${selected.name}…`}
                  value={post}
                  onChange={(e) => setPost(e.target.value)}
                />

                {/* Staged files: uploaded, not yet posted. They are held by the
                    service, so leaving the page does not lose them. */}
                {staged.length > 0 && (
                  <Stack direction="row" spacing={0.5} flexWrap="wrap" useFlexGap sx={{ mt: 1 }}>
                    {staged.map((file) => (
                      <Chip
                        key={file.id}
                        size="small"
                        icon={<InsertDriveFileIcon />}
                        label={`${file.name} · ${fileSize(file.size)}`}
                        onDelete={() => discardStaged(file)}
                        deleteIcon={<CloseIcon />}
                        variant="outlined"
                      />
                    ))}
                  </Stack>
                )}

                <input
                  type="file"
                  multiple
                  hidden
                  ref={fileRef}
                  onChange={onUpload}
                />

                <Stack direction="row" spacing={1} alignItems="center" sx={{ mt: 1.5, mb: 2 }}>
                  <Tooltip title="Attach files — any type">
                    <span>
                      <IconButton
                        size="small"
                        onClick={() => fileRef.current?.click()}
                        disabled={uploading}
                      >
                        {uploading ? <CircularProgress size={18} /> : <AttachFileIcon />}
                      </IconButton>
                    </span>
                  </Tooltip>

                  <Tooltip
                    title={
                      selected.host
                        ? `Evaluating runs on ${selected.host}, the machine hosting this server`
                        : selected.model_id
                          ? `Have ${selected.model_id} read this, then share both`
                          : 'This server has no model set, so there is nothing to evaluate with'
                    }
                  >
                    <span>
                      <Button
                        size="small"
                        variant="outlined"
                        startIcon={
                          evaluating ? <CircularProgress size={16} /> : <AutoAwesomeIcon />
                        }
                        onClick={evaluateAndShare}
                        disabled={
                          evaluating ||
                          posting ||
                          !selected.model_id ||
                          Boolean(selected.host) ||
                          (!post.trim() && staged.length === 0)
                        }
                      >
                        {evaluating ? 'Evaluating…' : 'Evaluate & share'}
                      </Button>
                    </span>
                  </Tooltip>

                  <Box sx={{ flexGrow: 1 }} />

                  <Button
                    variant="contained"
                    size="small"
                    endIcon={<SendIcon />}
                    onClick={() => submitPost()}
                    disabled={posting || evaluating || (!post.trim() && staged.length === 0)}
                  >
                    {posting ? 'Posting…' : 'Post'}
                  </Button>
                </Stack>

                <Divider sx={{ mb: 1.5 }} />

                {feed.length === 0 ? (
                  <Typography variant="body2" color="text.secondary">Nothing here yet.</Typography>
                ) : (
                  <Stack spacing={2}>
                    {feed.map((entry) => (
                      <Box key={entry.id}>
                        <Stack direction="row" alignItems="center" spacing={1}>
                          <Typography variant="caption" color="text.secondary" sx={{ flexGrow: 1 }}>
                            {entry.author} · {postedAt(entry.created_at)}
                          </Typography>
                          {entry.can_delete && (
                            <Tooltip title="Remove this, and any files posted with it">
                              <IconButton size="small" onClick={() => deletePost(entry)}>
                                <DeleteOutlineIcon fontSize="small" />
                              </IconButton>
                            </Tooltip>
                          )}
                        </Stack>

                        {entry.body && (
                          <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap' }}>
                            {entry.body}
                          </Typography>
                        )}

                        {entry.attachments?.length > 0 && (
                          <Stack direction="row" spacing={0.5} flexWrap="wrap" useFlexGap sx={{ mt: 0.75 }}>
                            {entry.attachments.map((file) => (
                              <Chip
                                key={file.id}
                                size="small"
                                variant="outlined"
                                icon={<InsertDriveFileIcon />}
                                deleteIcon={<DownloadIcon />}
                                onDelete={() => downloadAttachment(file)}
                                onClick={() => downloadAttachment(file)}
                                label={`${file.name} · ${fileSize(file.size)}`}
                              />
                            ))}
                          </Stack>
                        )}

                        {/* The model's reading, kept visibly apart from what the
                            person wrote. Attributing one to the other is the
                            thing this layout exists to prevent. */}
                        {entry.evaluation && (
                          <Paper
                            variant="outlined"
                            sx={{ mt: 1, p: 1.25, bgcolor: 'action.hover', borderStyle: 'dashed' }}
                          >
                            <Stack direction="row" alignItems="center" spacing={0.5} sx={{ mb: 0.5 }}>
                              <AutoAwesomeIcon fontSize="inherit" color="secondary" />
                              <Typography variant="caption" color="text.secondary">
                                Evaluated by {entry.model || 'this server\u2019s model'}
                              </Typography>
                            </Stack>
                            <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap' }}>
                              {entry.evaluation}
                            </Typography>
                          </Paper>
                        )}
                      </Box>
                    ))}
                  </Stack>
                )}
              </Paper>
            </>
          )}
        </Grid>
        {/* ---- approved connections ---- */}
        <Grid item xs={12} md={3}>
          <Typography variant="h6" sx={{ mb: 1 }}>
            Connections {connections.connections.length > 0 && `(${connections.connections.length})`}
          </Typography>

          <Paper variant="outlined" sx={{ p: 2 }}>
            {connections.connections.length === 0 ? (
              <Typography variant="body2" color="text.secondary">
                Nobody yet. People appear here once they accept an invite to one of your
                servers — from your organization or outside it.
              </Typography>
            ) : (
              <>
                <Stack direction="row" spacing={1} sx={{ mb: 1.5 }}>
                  <Chip size="small" label={`${connections.in_org} in your org`} color="primary" variant="outlined" />
                  <Chip size="small" label={`${connections.outside_org} outside`} variant="outlined" />
                </Stack>
                <Stack spacing={1.5}>
                  {connections.connections.map((person) => (
                    <Box key={person.user_id}>
                      <Stack direction="row" alignItems="center" spacing={0.75}>
                        <PersonIcon fontSize="inherit" color={person.same_org ? 'primary' : 'disabled'} />
                        <Typography variant="body2" fontWeight={600}>
                          {person.display_name || person.email || `user ${person.user_id}`}
                        </Typography>
                      </Stack>
                      <Typography variant="caption" color="text.secondary" display="block">
                        {person.same_org ? 'Your organization' : 'Outside your organization'}
                      </Typography>
                      <Typography variant="caption" color="text.secondary" display="block">
                        {person.servers.map((s) => s.name).join(', ')}
                      </Typography>
                      {(person.profile?.org_role || []).length > 0 && (
                        <Typography variant="caption" display="block">
                          {person.profile.org_role.join(' · ')}
                        </Typography>
                      )}
                      {(person.profile?.skills || []).length > 0 && (
                        <Stack direction="row" spacing={0.5} flexWrap="wrap" useFlexGap sx={{ mt: 0.5 }}>
                          {person.profile.skills.map((skill) => (
                            <Chip key={skill} size="small" variant="outlined" label={skill} />
                          ))}
                        </Stack>
                      )}
                      {person.profile_pending && (
                        <Typography variant="caption" color="warning.main" display="block">
                          {person.profile ? 'Changes awaiting confirmation' : 'Profile not confirmed yet'}
                        </Typography>
                      )}
                    </Box>
                  ))}
                </Stack>
              </>
            )}
          </Paper>
        </Grid>
      </Grid>
    </Box>
  );
}
