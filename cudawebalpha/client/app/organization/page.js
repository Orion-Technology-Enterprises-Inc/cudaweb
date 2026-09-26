'use client';

/**
 * Organization — org admin only.
 *
 * In cudawebDC the org admin's machine IS the parent node: it leads the
 * network, decides which child nodes join the swarm, and controls which model
 * shards run where. So this screen shows both halves of that responsibility —
 * the people in the organization, and the machines those people have enrolled.
 *
 * The sidebar hides this entry from members (requiresOrgAdmin), and the page
 * checks the role again on mount: a hidden link is a UI convenience, not
 * access control.
 */

import { useCallback, useEffect, useState } from 'react';
import {
  Alert, AlertTitle, Box, Button, Card, CardContent, Chip, CircularProgress,
  Container, Divider, IconButton, Stack, Table, TableBody, TableCell,
  TableContainer, TableHead, TableRow, TextField, Tooltip, Typography
} from '@mui/material';
import BlockIcon from '@mui/icons-material/Block';
import CheckCircleIcon from '@mui/icons-material/CheckCircle';
import ContentCopyIcon from '@mui/icons-material/ContentCopy';
import PersonAddIcon from '@mui/icons-material/PersonAdd';
import HubIcon from '@mui/icons-material/Hub';
import GroupsIcon from '@mui/icons-material/Groups';
import VpnKeyIcon from '@mui/icons-material/VpnKey';
import MemoryIcon from '@mui/icons-material/Memory';
import PersonRemoveIcon from '@mui/icons-material/PersonRemove';
import ShieldIcon from '@mui/icons-material/Shield';
import ShieldOutlinedIcon from '@mui/icons-material/ShieldOutlined';
import RefreshIcon from '@mui/icons-material/Refresh';
import StarIcon from '@mui/icons-material/Star';
import { toast } from 'sonner';

import { useAuth } from '@/hooks/useAuth';
import { PROFILE_FIELDS } from '@/lib/linkdout/profile';

const GB = 1024 ** 3;

function roleChip(role) {
  const r = String(role || '').toLowerCase();
  if (r === 'owner') return <Chip size="small" icon={<StarIcon />} label="owner" color="primary" />;
  if (r === 'admin') return <Chip size="small" label="admin" color="secondary" />;
  return <Chip size="small" label={r || 'member'} variant="outlined" />;
}

export default function OrganizationPage() {
  const { isOrgAdmin, orgRole, user, loading: authLoading } = useAuth();

  const [data, setData] = useState(null);
  const [admins, setAdmins] = useState(null);
  // Profiles members have written about themselves and nobody has vouched for.
  // Kept here as well as in LinkdOut because this is where an admin already
  // comes to act on their organization's people.
  const [pendingProfiles, setPendingProfiles] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const authHeader = () => {
    try {
      const token = localStorage.getItem('auth_token') || localStorage.getItem('token');
      return token ? { Authorization: `Bearer ${token}` } : {};
    } catch (_) {
      return {};
    }
  };

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/organization', { headers: authHeader(), cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setData(await res.json());
      setError(null);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  /**
   * Who administers cudaweb for this organization.
   *
   * Held by cudaweb itself, not by the control plane. Being a cudaweb
   * administrator decides what someone may do IN the app - approve nodes,
   * confirm profiles, create LinkdOut servers, moderate a feed. It is not an
   * organization role, and granting it does not change seats, billing, or who
   * belongs to the organization.
   */
  const loadAdmins = useCallback(async () => {
    try {
      const res = await fetch('/api/linkdout/org/admins', {
        headers: authHeader(),
        cache: 'no-store'
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setAdmins(await res.json());
    } catch (err) {
      // LinkdOut is a separate service and may not be up. The rest of this
      // page is still worth showing.
      setAdmins({ admins: [], may_grant: false, unavailable: err.message });
    }
  }, []);

  const loadPendingProfiles = useCallback(async () => {
    try {
      const res = await fetch('/api/linkdout/profiles/pending', {
        headers: authHeader(),
        cache: 'no-store'
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      setPendingProfiles(data.profiles || []);
    } catch (_) {
      // LinkdOut may not be up; the rest of this page still works.
      setPendingProfiles([]);
    }
  }, []);

  const approveProfile = async (entry) => {
    const label = entry.display_name || entry.email || `user ${entry.user_id}`;
    try {
      const res = await fetch(`/api/linkdout/profiles/${entry.user_id}/approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeader() },
        body: JSON.stringify({})
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      setPendingProfiles((prev) => prev.filter((p) => p.user_id !== entry.user_id));
      toast.success(`${label}'s profile confirmed`);
    } catch (err) {
      toast.error(`Could not confirm ${label}: ${err.message}`);
    }
  };

  useEffect(() => {
    load();
    loadAdmins();
    loadPendingProfiles();
    const t = setInterval(load, 30000);
    return () => clearInterval(t);
  }, [load, loadAdmins, loadPendingProfiles]);

  // Every hook this component uses lives above the early returns below.
  // React requires the same hooks in the same order on each render, and
  // administrator access can now arrive after mount - so a render that
  // returned early must not be followed by one that calls more hooks.
  const [mintedCode, setMintedCode] = useState(null);
  const [codeNote, setCodeNote] = useState('');
  const [minting, setMinting] = useState(false);
  const [actingOn, setActingOn] = useState(null);
  const [memberCode, setMemberCode] = useState(null);
  const [memberNote, setMemberNote] = useState('');
  const [mintingMember, setMintingMember] = useState(false);
  const [coordinator, setCoordinator] = useState(null);

  const nodes = data?.cluster?.nodes || [];
  const connected = nodes.filter((n) => n.connected);
  const pending = nodes.filter((n) => n.state === 'pending');

  /**
   * Mint a single-use enrollment code.
   *
   * Shown in clear exactly once - the coordinator stores only its hash, so a
   * code that is lost cannot be recovered, only reissued. This is also the
   * mechanism for trusting a machine from a DIFFERENT organization: the code
   * says nothing about who owns the machine, and the approval step below is
   * what actually grants it a place in the swarm.
   */
  // Two codes, deliberately distinct. A member invitation is for a person you
  // are onboarding into the organization: it joins their machine to the node
  // network straight away, because inviting them WAS the trust decision. The
  // machine enrollment code below is for adding hardware - possibly someone
  // else's - and still requires approval.
  // Publish this machine's coordinator address and read back what members
  // will discover. Runs on mount so the address shown is the live one rather
  // than something typed in once and left to drift.
  useEffect(() => {
    // The hook itself is unconditional - it has to be - but publishing this
    // machine's address is an administrator's action, so the WORK is gated
    // rather than the hook. Somebody who cannot see this page should not
    // announce a coordinator by having opened it.
    if (!isOrgAdmin) return;
    const token = localStorage.getItem('auth_token') || localStorage.getItem('token') || '';
    if (!token) return;
    fetch('/api/cudawebdc/discover', { method: 'POST', headers: { Authorization: `Bearer ${token}` } })
      .then(r => r.json())
      .then(d => setCoordinator(d))
      .catch(() => setCoordinator(null));
  }, [isOrgAdmin]);

  const removeMember = async (member) => {
    const label = member.email || member.username || member.user_id;
    if (!window.confirm(`Remove ${label} from this organization?`)) return;
    try {
      const res = await fetch(
        `/api/organization?userId=${encodeURIComponent(member.user_id ?? member.id)}`,
        { method: 'DELETE', headers: authHeader() }
      );
      if (!res.ok) throw new Error((await res.json())?.error || `HTTP ${res.status}`);
      toast.success(`${label} removed`);
      load();
    } catch (err) {
      toast.error(`Could not remove ${label}: ${err.message}`);
    }
  };

  const setCudawebAdmin = async (member, grant) => {
    const label = member.username || member.email || member.id;
    const question = grant
      ? `Make ${label} a cudaweb administrator? They will be able to approve nodes, confirm profiles, and create LinkdOut servers. This does not change seats or billing.`
      : `Remove ${label}'s cudaweb administrator access?`;
    if (!window.confirm(question)) return;

    const id = member.user_id ?? member.id;
    try {
      const res = await fetch(`/api/linkdout/org/admins/${encodeURIComponent(id)}`, {
        method: grant ? 'POST' : 'DELETE',
        headers: { 'Content-Type': 'application/json', ...authHeader() },
        ...(grant
          ? { body: JSON.stringify({ email: member.email, display_name: member.username }) }
          : {})
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      toast.success(
        grant ? `${label} is now a cudaweb administrator` : `${label} is no longer an administrator`
      );
      loadAdmins();
    } catch (err) {
      toast.error(`Could not change ${label}: ${err.message}`);
    }
  };

  if (authLoading) {
    return (
      <Box sx={{ display: 'flex', justifyContent: 'center', py: 10 }}>
        <CircularProgress />
      </Box>
    );
  }

  // Re-check server-side of the UI: hiding the sidebar entry is convenience,
  // not authorisation.
  if (!isOrgAdmin) {
    return (
      <Container maxWidth="md" sx={{ py: 6 }}>
        <Alert severity="warning">
          <AlertTitle>cudaweb administrators only</AlertTitle>
          Your role in this organization is <strong>{orgRole || 'member'}</strong>, and nobody has
          granted you cudaweb administrator access. Node approval and shard assignment are handled
          by an administrator — any of them can grant it to you from this tab.
        </Alert>
      </Container>
    );
  }

  const org = data?.org;
  const members = data?.members || [];
  const grantedAdmins = new Set((admins?.admins || []).map((a) => a.user_id));
  const adminsReady = Boolean(admins) && !admins.unavailable;
  const canGrant = Boolean(admins?.may_grant);

  const mintMemberCode = async () => {
    setMintingMember(true);
    try {
      const res = await fetch('/api/cudawebdc/enroll', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ note: memberNote, ttlSeconds: 86400, kind: 'member' })
      });
      const payload = await res.json();
      if (!res.ok) throw new Error(payload.error || `HTTP ${res.status}`);
      setMemberCode(payload);
      setMemberNote('');
      toast.success('Member invitation created');
    } catch (err) {
      toast.error(err.message);
    } finally {
      setMintingMember(false);
    }
  };

  const mintCode = async () => {
    setMinting(true);
    try {
      const res = await fetch('/api/cudawebdc/enroll', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ note: codeNote, ttlSeconds: 900 })
      });
      const payload = await res.json();
      if (!res.ok) throw new Error(payload.error || `HTTP ${res.status}`);
      setMintedCode(payload);
      setCodeNote('');
      toast.success('Enrollment code created');
    } catch (err) {
      toast.error(err.message);
    } finally {
      setMinting(false);
    }
  };

  const nodeAction = async (nodeId, action) => {
    setActingOn(nodeId);
    try {
      const res = await fetch(`/api/cudawebdc/nodes/${encodeURIComponent(nodeId)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action })
      });
      const payload = await res.json();
      if (!res.ok) throw new Error(payload.error || `HTTP ${res.status}`);
      toast.success(`Node ${action}d`);
      load();
    } catch (err) {
      toast.error(err.message);
    } finally {
      setActingOn(null);
    }
  };

  return (
    <Container maxWidth={false} sx={{ p: 3 }}>
      <Stack direction="row" alignItems="flex-start" justifyContent="space-between" sx={{ mb: 3 }}>
        <Box>
          <Typography variant="h4" fontWeight={700}>
            {org?.name || 'Organization'}
          </Typography>
          <Typography variant="body2" color="text.secondary">
            This machine is the parent node — it leads the cudawebDC network for this organization.
          </Typography>
        </Box>
        <Button startIcon={<RefreshIcon />} onClick={load} disabled={loading}>
          Refresh
        </Button>
      </Stack>

      {error && (
        <Alert severity="error" sx={{ mb: 2 }}>
          Could not load organization data — {error}
        </Alert>
      )}
      {data?.orgError && (
        <Alert severity="warning" sx={{ mb: 2 }}>
          Control plane unavailable — {data.orgError}. Node information below is still live.
        </Alert>
      )}

      {/* --- swarm --- */}
      <Typography variant="overline" color="text.secondary">
        Nodes in this organization
      </Typography>
      <Stack direction="row" spacing={2} sx={{ mt: 1, mb: 3 }} flexWrap="wrap" useFlexGap>
        <Card variant="outlined" sx={{ minWidth: 190 }}>
          <CardContent>
            <Stack direction="row" spacing={1} alignItems="center" sx={{ mb: 1 }}>
              <HubIcon fontSize="small" color="action" />
              <Typography variant="caption" color="text.secondary">Connected nodes</Typography>
            </Stack>
            <Typography variant="h5" fontWeight={600}>{connected.length}</Typography>
          </CardContent>
        </Card>
        <Card variant="outlined" sx={{ minWidth: 190 }}>
          <CardContent>
            <Stack direction="row" spacing={1} alignItems="center" sx={{ mb: 1 }}>
              <MemoryIcon fontSize="small" color="action" />
              <Typography variant="caption" color="text.secondary">Swarm VRAM</Typography>
            </Stack>
            <Typography variant="h5" fontWeight={600}>
              {(connected.reduce((a, n) => a + (n.vramTotal || 0), 0) / GB).toFixed(1)} GB
            </Typography>
          </CardContent>
        </Card>
      </Stack>

      {/* --- coordinator address --- */}
      <Card variant="outlined" sx={{ mb: 3 }}>
        <CardContent>
          <Stack direction="row" spacing={1} alignItems="center" sx={{ mb: 1 }}>
            <HubIcon fontSize="small" color="action" />
            <Typography variant="subtitle1" fontWeight={600}>This organization's coordinator</Typography>
          </Stack>

          {coordinator?.address ? (
            <>
              <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
                Machines joining by hand need this address. Members who are signed in find it
                automatically and do not need to be given anything.
              </Typography>
              <Stack direction="row" spacing={1} alignItems="center">
                <Typography
                  variant="h6"
                  fontFamily="monospace"
                  sx={{ px: 1.5, py: 0.75, bgcolor: 'action.hover', borderRadius: 1 }}
                >
                  {coordinator.address}
                </Typography>
                <Tooltip title="Copy address">
                  <IconButton
                    size="small"
                    onClick={() => {
                      navigator.clipboard?.writeText(coordinator.address);
                      toast.success('Address copied');
                    }}
                  >
                    <ContentCopyIcon fontSize="small" />
                  </IconButton>
                </Tooltip>
              </Stack>
              {coordinator.joinCode && (
                <Typography variant="caption" color="text.secondary" display="block" sx={{ mt: 1 }}>
                  Signed-in members join automatically.
                </Typography>
              )}

              {/*
                The single most useful thing this page can say. A private LAN
                address is not merely firewalled from another network, it is
                unroutable from one - so a member elsewhere gets a connection
                error that reads as a firewall problem and cannot be fixed by
                opening ports. Saying so here prevents that hunt.
              */}
              {coordinator.reachableBeyondLan === false && (
                <Alert severity="warning" sx={{ mt: 2 }}>
                  <AlertTitle>Reachable on this network only</AlertTitle>
                  {coordinator.advice ||
                    'This machine has only a local network address. Members on a different ' +
                      'internet connection cannot reach it.'}
                </Alert>
              )}
              {coordinator.reachableBeyondLan === true && (
                <Typography variant="caption" color="success.main" display="block" sx={{ mt: 1 }}>
                  On an overlay network — members can join from any internet connection.
                </Typography>
              )}
            </>
          ) : (
            <Typography variant="body2" color="text.secondary">
              {coordinator?.error ||
                coordinator?.message ||
                'Open cudawebDC on this machine to start the coordinator and publish its address.'}
            </Typography>
          )}
        </CardContent>
      </Card>

      {/* --- invite a member --- */}
      <Card variant="outlined" sx={{ mb: 3 }}>
        <CardContent>
          <Stack direction="row" spacing={1} alignItems="center" sx={{ mb: 1 }}>
            <PersonAddIcon fontSize="small" color="action" />
            <Typography variant="subtitle1" fontWeight={600}>Invite an organization member</Typography>
          </Stack>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
            For onboarding someone into your organization. Their machine joins the node
            network immediately — no approval step, because inviting them is the decision.
            They enter this code under cudawebDC on their own machine. Use the machine
            enrollment code below instead when you are adding hardware you want to vet first.
          </Typography>

          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} alignItems="flex-start">
            <TextField
              size="small"
              label="Who is this for (optional)"
              placeholder="e.g. Priya, new engineer"
              value={memberNote}
              onChange={(e) => setMemberNote(e.target.value)}
              sx={{ minWidth: 260 }}
            />
            <Button variant="contained" onClick={mintMemberCode} disabled={mintingMember}>
              {mintingMember ? 'Creating…' : 'Create member invitation'}
            </Button>
          </Stack>

          {memberCode && (
            <Alert
              severity="success"
              sx={{ mt: 2 }}
              action={
                <Tooltip title="Copy">
                  <IconButton
                    size="small"
                    onClick={() => {
                      navigator.clipboard?.writeText(memberCode.code);
                      toast.success('Copied');
                    }}
                  >
                    <ContentCopyIcon fontSize="small" />
                  </IconButton>
                </Tooltip>
              }
            >
              <AlertTitle>Member invitation — shown once</AlertTitle>
              <Typography variant="h6" fontFamily="monospace" letterSpacing={2}>
                {memberCode.code}
              </Typography>
              <Typography variant="caption" color="text.secondary">
                Single use, valid for 24 hours. Their machine joins approved and stays on the
                network whenever it is online. Stored only as a hash, so it cannot be shown again.
              </Typography>
            </Alert>
          )}
        </CardContent>
      </Card>

      {/* --- trusted machines --- */}
      <Card variant="outlined" sx={{ mb: 3 }}>
        <CardContent>
          <Stack direction="row" spacing={1} alignItems="center" sx={{ mb: 1 }}>
            <VpnKeyIcon fontSize="small" color="action" />
            <Typography variant="subtitle1" fontWeight={600}>Add a trusted machine</Typography>
          </Stack>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
            Give this code to the machine you want in the swarm. It works for a machine in
            this organization or in another cudaweb organization — the code grants nothing on
            its own, and you approve the machine below before it holds any part of a model.
          </Typography>

          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} alignItems="flex-start">
            <TextField
              size="small"
              label="Label (optional)"
              placeholder="e.g. Dana's workstation"
              value={codeNote}
              onChange={(e) => setCodeNote(e.target.value)}
              sx={{ minWidth: 260 }}
            />
            <Button variant="contained" onClick={mintCode} disabled={minting}>
              {minting ? 'Creating…' : 'Create enrollment code'}
            </Button>
          </Stack>

          {mintedCode && (
            <Alert
              severity="success"
              sx={{ mt: 2 }}
              action={
                <Tooltip title="Copy">
                  <IconButton
                    size="small"
                    onClick={() => {
                      navigator.clipboard?.writeText(mintedCode.code);
                      toast.success('Copied');
                    }}
                  >
                    <ContentCopyIcon fontSize="small" />
                  </IconButton>
                </Tooltip>
              }
            >
              <AlertTitle>Single-use code — shown once</AlertTitle>
              <Typography variant="h6" fontFamily="monospace" letterSpacing={2}>
                {mintedCode.code}
              </Typography>
              <Typography variant="caption" color="text.secondary">
                Expires in {Math.round((mintedCode.expires_in_s || 900) / 60)} minutes.
                It is stored only as a hash, so it cannot be shown again — create another if lost.
              </Typography>
            </Alert>
          )}

          {pending.length > 0 && (
            <Alert severity="info" sx={{ mt: 2 }}>
              {pending.length} machine{pending.length === 1 ? '' : 's'} waiting for approval below.
            </Alert>
          )}
        </CardContent>
      </Card>

      <TableContainer component={Card} variant="outlined" sx={{ mb: 4 }}>
        <Table size="small">
          <TableHead>
            <TableRow>
              <TableCell>Machine</TableCell>
              <TableCell>Role</TableCell>
              <TableCell>Status</TableCell>
              <TableCell>GPU</TableCell>
              <TableCell>VRAM</TableCell>
              <TableCell>Shards held</TableCell>
              <TableCell align="right">Actions</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {nodes.length === 0 && (
              <TableRow>
                <TableCell colSpan={7} align="center" sx={{ py: 4 }}>
                  <Typography variant="body2" color="text.secondary">
                    No nodes connected. Child machines appear here once they enroll and you
                    approve them.
                  </Typography>
                </TableCell>
              </TableRow>
            )}
            {nodes.map((n) => (
              <TableRow key={n.id} hover>
                <TableCell>
                  {n.hostname}
                  {n.isSelf && <Chip size="small" label="this machine" sx={{ ml: 1 }} />}
                </TableCell>
                <TableCell>
                  <Chip
                    size="small"
                    label={n.isSelf ? 'parent' : n.role || 'child'}
                    color={n.isSelf ? 'primary' : 'default'}
                    variant={n.isSelf ? 'filled' : 'outlined'}
                  />
                </TableCell>
                <TableCell>
                  <Chip
                    size="small"
                    label={n.state || (n.connected ? 'online' : 'offline')}
                    color={
                      n.state === 'pending'
                        ? 'warning'
                        : n.state === 'revoked'
                          ? 'error'
                          : n.connected
                            ? 'success'
                            : 'default'
                    }
                    variant={n.connected || n.state === 'pending' ? 'filled' : 'outlined'}
                  />
                </TableCell>
                <TableCell>{n.gpuName || '—'}</TableCell>
                <TableCell>
                  {n.vramTotal ? `${(n.vramTotal / GB).toFixed(1)} GB` : '—'}
                </TableCell>
                <TableCell>
                  {n.shards?.length ? n.shards.join(', ') : <em>none</em>}
                </TableCell>
                <TableCell align="right">
                  {/* The parent is this machine; approving or revoking itself
                      is meaningless, so it gets no controls. */}
                  {!n.isSelf && (
                    <Stack direction="row" spacing={0.5} justifyContent="flex-end">
                      {n.state === 'pending' && (
                        <Button
                          size="small"
                          variant="contained"
                          startIcon={<CheckCircleIcon />}
                          disabled={actingOn === n.id}
                          onClick={() => nodeAction(n.id, 'approve')}
                        >
                          Approve
                        </Button>
                      )}
                      {n.state !== 'pending' && n.state !== 'revoked' && (
                        <Tooltip title="Revoke this machine's access">
                          <span>
                            <IconButton
                              size="small"
                              color="error"
                              disabled={actingOn === n.id}
                              onClick={() => nodeAction(n.id, 'revoke')}
                            >
                              <BlockIcon fontSize="small" />
                            </IconButton>
                          </span>
                        </Tooltip>
                      )}
                      {n.state === 'revoked' && (
                        <Button
                          size="small"
                          variant="outlined"
                          disabled={actingOn === n.id}
                          onClick={() => nodeAction(n.id, 'approve')}
                        >
                          Restore
                        </Button>
                      )}
                    </Stack>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableContainer>

      <Divider sx={{ mb: 3 }} />

      {/* --- LinkdOut profiles waiting on this admin ---
          What somebody wrote about themselves is not shown to anyone else
          until an admin has vouched for it, and this is where that decision
          gets made: the whole entry is on screen, so confirming is a judgement
          about content rather than a name and a button. */}
      {pendingProfiles.length > 0 && (
        <>
          <Typography variant="overline" color="text.secondary">
            Profiles awaiting your approval ({pendingProfiles.length})
          </Typography>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
            These people have described themselves in LinkdOut. Until you confirm an entry, nobody
            else sees it and it does not appear on their Profile tab.
          </Typography>
          <Stack spacing={1.5} sx={{ mb: 3 }}>
            {pendingProfiles.map((entry) => (
              <Card variant="outlined" key={entry.user_id} sx={{ p: 2 }}>
                <Stack direction="row" alignItems="center" spacing={1} sx={{ mb: 1 }}>
                  <Typography variant="subtitle2">
                    {entry.display_name || entry.email || `user ${entry.user_id}`}
                  </Typography>
                  {entry.email && entry.display_name && (
                    <Typography variant="caption" color="text.secondary">
                      {entry.email}
                    </Typography>
                  )}
                  <Chip
                    size="small"
                    variant="outlined"
                    color={entry.is_update ? 'warning' : 'default'}
                    label={entry.is_update ? 'Updated' : 'New'}
                  />
                  <Box sx={{ flexGrow: 1 }} />
                  <Button
                    size="small"
                    variant="contained"
                    startIcon={<CheckCircleIcon />}
                    onClick={() => approveProfile(entry)}
                  >
                    Approve
                  </Button>
                </Stack>

                {PROFILE_FIELDS.filter(
                  ({ key }) =>
                    (entry[key] || []).length > 0 || (entry.confirmed?.[key] || []).length > 0
                ).map(({ key, label }) => {
                  const proposed = entry[key] || [];
                  const was = entry.confirmed?.[key] || [];
                  const changed =
                    was.length !== proposed.length || was.some((v, i) => v !== proposed[i]);
                  return (
                    <Box key={key} sx={{ mb: 0.75 }}>
                      <Stack direction="row" spacing={0.5} flexWrap="wrap" useFlexGap alignItems="center">
                        <Typography variant="caption" color="text.secondary" sx={{ minWidth: 140 }}>
                          {label}
                        </Typography>
                        {proposed.length > 0 ? (
                          proposed.map((value) => (
                            <Chip
                              key={value}
                              size="small"
                              variant="outlined"
                              color={changed ? 'primary' : 'default'}
                              label={value}
                            />
                          ))
                        ) : (
                          <Typography variant="caption" color="text.secondary">
                            (cleared)
                          </Typography>
                        )}
                      </Stack>
                      {changed && was.length > 0 && (
                        <Typography
                          variant="caption"
                          color="text.secondary"
                          display="block"
                          sx={{ pl: '140px' }}
                        >
                          was: {was.join(', ')}
                        </Typography>
                      )}
                    </Box>
                  );
                })}
              </Card>
            ))}
          </Stack>
        </>
      )}

      {/* --- members --- */}
      <Typography variant="overline" color="text.secondary">
        Members {org?.seats ? `(${members.length} of ${org.seats} seats)` : ''}
      </Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
        <strong>Organization</strong> is membership — seats and billing, set where the
        organization is managed. <strong>cudaweb</strong> is what someone may do in this app:
        approve nodes, confirm profiles, create LinkdOut servers, and moderate their feeds.
        Granting it here changes nothing about seats or billing.
      </Typography>
      {admins?.unavailable && (
        <Alert severity="info" sx={{ mb: 1 }}>
          cudaweb administrators could not be read ({admins.unavailable}). The LinkdOut service
          keeps them, and it starts with the app.
        </Alert>
      )}
      {data?.membersError ? (
        <Alert severity="warning" sx={{ mt: 1 }}>
          Could not load members — {data.membersError}
        </Alert>
      ) : (
        <TableContainer component={Card} variant="outlined" sx={{ mt: 1 }}>
          <Table size="small">
            <TableHead>
              <TableRow>
                <TableCell>Member</TableCell>
                <TableCell>Email</TableCell>
                <TableCell>Organization</TableCell>
                <TableCell>cudaweb</TableCell>
                <TableCell align="right">Actions</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {loading && members.length === 0 && (
                <TableRow>
                  <TableCell colSpan={5} align="center" sx={{ py: 4 }}>
                    <CircularProgress size={24} />
                  </TableCell>
                </TableRow>
              )}
              {!loading && members.length === 0 && (
                <TableRow>
                  <TableCell colSpan={5} align="center" sx={{ py: 4 }}>
                    <Typography variant="body2" color="text.secondary">
                      No members returned by the control plane.
                    </Typography>
                  </TableCell>
                </TableRow>
              )}
              {members.map((m) => {
                const id = m.user_id ?? m.id;
                const orgRoleOf = String(m.role || '').toLowerCase();
                const rowIsOwner = orgRoleOf === 'owner';
                const isSelf = id === user?.id;
                const active = m.is_active !== 0 && m.is_active !== false;

                // Granted here, in cudaweb. Separate from the organization
                // role beside it: the owner and any control-plane admin
                // already administer cudaweb without a grant, and a grant
                // never changes what the organization says about anybody.
                const granted = grantedAdmins.has(id);
                const inherits = rowIsOwner || orgRoleOf === 'admin';
                const administers = granted || inherits;

                const blocked = !adminsReady
                  ? 'cudaweb administrators are not loaded'
                  : !canGrant
                    ? 'Only a cudaweb administrator can change this'
                    : isSelf
                      ? 'You cannot change your own access'
                      : inherits && !granted
                        ? 'This account administers cudaweb through its organization role, which is not changed here'
                        : !granted && !active
                          ? 'This account is not active yet'
                          : null;

                return (
                  <TableRow key={id} hover>
                    <TableCell>{m.username || m.name || '—'}</TableCell>
                    <TableCell>{m.email || '—'}</TableCell>
                    <TableCell>{roleChip(m.role)}</TableCell>
                    <TableCell>
                      {administers ? (
                        <Chip
                          size="small"
                          icon={<ShieldIcon />}
                          color="secondary"
                          variant={granted ? 'filled' : 'outlined'}
                          label={granted ? 'admin' : 'admin (by org role)'}
                        />
                      ) : (
                        <Chip size="small" variant="outlined" label="standard" />
                      )}
                    </TableCell>
                    <TableCell align="right">
                      <Tooltip
                        title={
                          blocked ||
                          (granted
                            ? 'Remove cudaweb administrator access'
                            : 'Make a cudaweb administrator')
                        }
                      >
                        <span>
                          <IconButton
                            size="small"
                            disabled={Boolean(blocked)}
                            onClick={() => setCudawebAdmin(m, !granted)}
                          >
                            {granted ? (
                              <ShieldIcon fontSize="small" color="secondary" />
                            ) : (
                              <ShieldOutlinedIcon fontSize="small" />
                            )}
                          </IconButton>
                        </span>
                      </Tooltip>
                      {/* The backend refuses to remove an owner; disable rather
                          than let the click fail. */}
                      <Tooltip title={rowIsOwner ? 'The owner cannot be removed' : 'Remove member'}>
                        <span>
                          <IconButton
                            size="small"
                            disabled={rowIsOwner}
                            onClick={() => removeMember(m)}>
                            <PersonRemoveIcon fontSize="small" />
                          </IconButton>
                        </span>
                      </Tooltip>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </TableContainer>
      )}
    </Container>
  );
}
