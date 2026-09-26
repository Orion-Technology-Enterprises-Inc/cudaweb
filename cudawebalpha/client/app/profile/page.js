'use client';

/**
 * Profile — the signed-in user's own account.
 *
 * Available to every account, not just admins. Shows who you are signed in as
 * and lets you change the two things the control plane allows: your display
 * name and your password.
 *
 * Email is displayed but not editable. There is no endpoint to change it, and
 * an input that always fails on save is worse than a plain statement of the
 * fact.
 *
 * It also carries the professional profile — role, skills, education, work
 * history — which is the same record LinkdOut collects, not a copy of it. That
 * is deliberate: LinkdOut is where somebody first writes it down, because that
 * is where it means something, but this is where a person looks for their own
 * details afterwards, so once an admin confirms it, it shows here. Editing it
 * here goes back through the same confirmation, since a description nobody has
 * vouched for is exactly what the approval step exists to keep off other
 * people's screens.
 */

import { useCallback, useEffect, useState } from 'react';
import {
  Alert, Box, Button, Chip, CircularProgress, Divider, Grid, IconButton,
  InputAdornment, Paper, Stack, TextField, Typography
} from '@mui/material';
import PersonIcon from '@mui/icons-material/Person';
import BadgeIcon from '@mui/icons-material/Badge';
import LockIcon from '@mui/icons-material/Lock';
import SaveIcon from '@mui/icons-material/Save';
import VisibilityIcon from '@mui/icons-material/Visibility';
import VisibilityOffIcon from '@mui/icons-material/VisibilityOff';
import ShieldIcon from '@mui/icons-material/Shield';
import WorkIcon from '@mui/icons-material/Work';
import { toast } from 'sonner';

import { useAuth } from '@/hooks/useAuth';
import { isCudawebAdmin, roleBlurb, roleColor, roleLabel } from '@/lib/auth/roles';
import {
  ENTRY_GUIDANCE,
  PROFILE_FIELDS,
  confirmedEntries,
  entriesToText,
  fetchProfile,
  hasAnyEntries,
  saveProfile as putLinkdoutProfile,
  splitEntries
} from '@/lib/linkdout/profile';

/** The renderer holds the token; every proxy call forwards it. */
function authHeaders() {
  let token = '';
  try {
    token = localStorage.getItem('auth_token') || '';
  } catch (_) {
    token = '';
  }
  return token ? { Authorization: `Bearer ${token}` } : {};
}

export default function ProfilePage() {
  const { user, logout } = useAuth();

  const [profile, setProfile] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);

  const [name, setName] = useState('');
  const [savingName, setSavingName] = useState(false);

  // The professional profile, held as the line somebody types. A comma in it
  // separates entries, exactly as it does on the LinkdOut tab - same record,
  // same rule, one implementation in lib/linkdout/profile.
  const [work, setWork] = useState(null);
  const [workMeta, setWorkMeta] = useState(null);
  const [savingWork, setSavingWork] = useState(false);
  const [workUnavailable, setWorkUnavailable] = useState(null);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPasswords, setShowPasswords] = useState(false);
  const [savingPassword, setSavingPassword] = useState(false);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/profile', { headers: authHeaders(), cache: 'no-store' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      setProfile(data);
      setName(data.username || data.name || '');
      setLoadError(null);
    } catch (err) {
      setLoadError(err.message);
      // Fall back to what the session already knows, so the page still tells
      // the user who they are signed in as when the control plane is down.
      setProfile((p) => p || null);
    } finally {
      setLoading(false);
    }
  }, []);

  const refreshWork = useCallback(async () => {
    try {
      const mine = await fetchProfile();
      setWork(entriesToText(mine));
      setWorkMeta({
        approved: mine.approved,
        self_approves: mine.self_approves,
        pending_changes: mine.pending_changes,
        confirmed: confirmedEntries(mine)
      });
      setWorkUnavailable(null);
    } catch (err) {
      // LinkdOut is a separate service and may simply not be running. That is
      // not a reason for this page to look broken - it is a reason to say so
      // and leave the account details alone.
      setWorkUnavailable(err.message);
    }
  }, []);

  useEffect(() => {
    refresh();
    refreshWork();
  }, [refresh, refreshWork]);

  const saveWork = async () => {
    setSavingWork(true);
    try {
      const saved = await putLinkdoutProfile(work);
      setWork(entriesToText(saved));
      setWorkMeta({
        approved: saved.approved,
        self_approves: saved.self_approves,
        pending_changes: saved.pending_changes,
        confirmed: confirmedEntries(saved)
      });
      toast.success(
        saved.approved
          ? 'Profile updated'
          : 'Saved — an admin has to confirm the change before it takes effect'
      );
    } catch (err) {
      toast.error(`Could not save: ${err.message}`);
    } finally {
      setSavingWork(false);
    }
  };

  const saveName = async () => {
    const trimmed = name.trim();
    if (!trimmed) return;
    setSavingName(true);
    try {
      const res = await fetch('/api/profile', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({ name: trimmed })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      toast.success('Name updated');
      refresh();
    } catch (err) {
      toast.error(`Could not update name: ${err.message}`);
    } finally {
      setSavingName(false);
    }
  };

  const savePassword = async () => {
    if (newPassword !== confirmPassword) {
      toast.error('The new passwords do not match');
      return;
    }
    if (newPassword.length < 8) {
      toast.error('Use at least 8 characters');
      return;
    }
    setSavingPassword(true);
    try {
      const res = await fetch('/api/profile/password', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({ currentPassword, newPassword })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      toast.success('Password changed');
    } catch (err) {
      toast.error(`Could not change password: ${err.message}`);
    } finally {
      setSavingPassword(false);
    }
  };

  const shown = profile || user || {};
  const email = shown.email || '—';
  const orgRole = shown.org_role || shown.orgRole || '';
  const orgId = shown.org_id ?? shown.orgId ?? null;
  // What this account IS, not which column it was read from. An organization's
  // owner is an administrator, and showing them the global "user" field - which
  // is "user" for almost everybody - told them the opposite. See lib/auth/roles.
  // LinkdOut derives administrator standing per request, and it is the only
  // thing that knows about a grant made in the Organization tab - the control
  // plane, which /api/profile reads, has no such concept. self_approves IS
  // that answer: an account whose own profile edits need nobody's confirmation
  // is one cudaweb treats as an administrator.
  const account = { ...shown, cudaweb_admin: workMeta?.self_approves === true };
  const standing = roleLabel(account);
  const administers = isCudawebAdmin(account);
  const nameChanged = name.trim() && name.trim() !== (profile?.username || profile?.name || '');

  return (
    <Box sx={{ p: 3, maxWidth: 900, mx: 'auto' }}>
      <Typography variant="h4" fontWeight={600}>Profile</Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 3 }}>
        Your account details and sign-in credentials.
      </Typography>

      {loadError && (
        <Alert severity="warning" sx={{ mb: 2 }}>
          Could not reach the control plane: {loadError}. Showing what this session knows.
        </Alert>
      )}

      {loading && !profile ? (
        <Box sx={{ display: 'flex', justifyContent: 'center', p: 6 }}>
          <CircularProgress />
        </Box>
      ) : (
        <>
          {/* ---- identity ---- */}
          <Paper variant="outlined" sx={{ p: 2.5, mb: 3 }}>
            <Stack direction="row" alignItems="center" spacing={1} sx={{ mb: 2 }}>
              <BadgeIcon fontSize="small" color="action" />
              <Typography variant="h6">Account</Typography>
            </Stack>

            <Grid container spacing={2}>
              <Grid item xs={12} md={6}>
                <TextField
                  fullWidth size="small" label="Email" value={email}
                  InputProps={{ readOnly: true }}
                  helperText="Email cannot be changed here — ask an administrator."
                />
              </Grid>
              <Grid item xs={12} md={6}>
                <Stack direction="row" spacing={1} alignItems="flex-start">
                  <TextField
                    fullWidth size="small" label="Display name" value={name}
                    onChange={(e) => setName(e.target.value)}
                    InputProps={{
                      startAdornment: (
                        <InputAdornment position="start">
                          <PersonIcon fontSize="small" />
                        </InputAdornment>
                      )
                    }}
                  />
                  <Button
                    variant="contained" startIcon={<SaveIcon />}
                    onClick={saveName}
                    disabled={!nameChanged || savingName}
                    sx={{ mt: 0.25, flexShrink: 0 }}
                  >
                    Save
                  </Button>
                </Stack>
              </Grid>
            </Grid>

            <Stack direction="row" spacing={1} sx={{ mt: 2 }} flexWrap="wrap" useFlexGap>
              <Chip
                size="small"
                color={roleColor(account)}
                variant={administers ? 'filled' : 'outlined'}
                icon={administers ? <ShieldIcon /> : undefined}
                label={standing}
              />
              {orgId != null && <Chip size="small" variant="outlined" label={`Org #${orgId}`} />}
              {shown.is_active === false && <Chip size="small" color="error" label="inactive" />}
            </Stack>
            <Typography variant="caption" color="text.secondary" display="block" sx={{ mt: 1 }}>
              {roleBlurb(account)}
            </Typography>
          </Paper>

          {/* ---- professional profile ----
              The same record LinkdOut collects. Shown here once confirmed,
              editable here afterwards, and an edit goes back for confirmation
              rather than taking effect on its own. */}
          <Paper variant="outlined" sx={{ p: 2.5, mb: 3 }}>
            <Stack direction="row" alignItems="center" spacing={1} sx={{ mb: 0.5 }}>
              <WorkIcon fontSize="small" color="action" />
              <Typography variant="h6">Professional profile</Typography>
              {workMeta?.approved && (
                <Chip size="small" color="success" variant="outlined" label="Confirmed" />
              )}
              {workMeta?.pending_changes && (
                <Chip size="small" color="warning" variant="outlined" label="Awaiting confirmation" />
              )}
            </Stack>

            {workUnavailable ? (
              <Typography variant="body2" color="text.secondary">
                Your role, skills, education and work history live with LinkdOut, which is not
                reachable right now ({workUnavailable}). Open the LinkdOut tab to start it.
              </Typography>
            ) : !work ? (
              <Box sx={{ display: 'flex', p: 2 }}>
                <CircularProgress size={20} />
              </Box>
            ) : (
              <>
                <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
                  {workMeta?.self_approves
                    ? 'You administer, so changes you make here take effect as you save them. '
                    : 'Changes are confirmed by an admin of a server you are in before they take effect. '}
                  {ENTRY_GUIDANCE}
                </Typography>

                {/* What is established: the version an admin vouched for, and
                    the reason this section is on this tab at all. */}
                {hasAnyEntries(workMeta?.confirmed) && (
                  <Box sx={{ mb: 2.5 }}>
                    {PROFILE_FIELDS.filter(({ key }) => workMeta.confirmed[key].length > 0).map(
                      ({ key, label }) => (
                        <Stack
                          key={key}
                          direction="row"
                          spacing={0.5}
                          flexWrap="wrap"
                          useFlexGap
                          alignItems="center"
                          sx={{ mb: 0.75 }}
                        >
                          <Typography variant="caption" color="text.secondary" sx={{ minWidth: 140 }}>
                            {label}
                          </Typography>
                          {workMeta.confirmed[key].map((entry) => (
                            <Chip key={entry} size="small" color="success" variant="outlined" label={entry} />
                          ))}
                        </Stack>
                      )
                    )}
                    {workMeta.pending_changes && (
                      <Typography variant="caption" color="warning.main" display="block" sx={{ mt: 1 }}>
                        You have changes below waiting on an admin. Until they are confirmed, the
                        entries above are what everyone sees.
                      </Typography>
                    )}
                  </Box>
                )}

                <Divider sx={{ mb: 2 }} />

                <Grid container spacing={2}>
                  {PROFILE_FIELDS.map(({ key, label, rows, hint }) => {
                    const entries = splitEntries(work[key]);
                    return (
                      <Grid item xs={12} md={6} key={key}>
                        <TextField
                          fullWidth
                          size="small"
                          label={label}
                          placeholder={hint}
                          multiline={rows > 1}
                          minRows={rows > 1 ? rows : undefined}
                          value={work[key]}
                          onChange={(e) => setWork((w) => ({ ...w, [key]: e.target.value }))}
                        />
                        {entries.length > 0 && (
                          <Stack direction="row" spacing={0.5} flexWrap="wrap" useFlexGap sx={{ mt: 0.75 }}>
                            {entries.map((entry) => (
                              <Chip key={entry} size="small" variant="outlined" label={entry} />
                            ))}
                          </Stack>
                        )}
                      </Grid>
                    );
                  })}
                </Grid>

                <Button
                  variant="contained"
                  startIcon={<SaveIcon />}
                  onClick={saveWork}
                  disabled={savingWork}
                  sx={{ mt: 2 }}
                >
                  {savingWork ? 'Saving…' : 'Save profile'}
                </Button>
              </>
            )}
          </Paper>

          {/* ---- password ---- */}
          <Paper variant="outlined" sx={{ p: 2.5 }}>
            <Stack direction="row" alignItems="center" spacing={1} sx={{ mb: 2 }}>
              <LockIcon fontSize="small" color="action" />
              <Typography variant="h6">Password</Typography>
            </Stack>

            <Grid container spacing={2}>
              <Grid item xs={12} md={4}>
                <TextField
                  fullWidth size="small" label="Current password"
                  type={showPasswords ? 'text' : 'password'}
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  autoComplete="current-password"
                  InputProps={{
                    endAdornment: (
                      <InputAdornment position="end">
                        <IconButton
                          size="small"
                          onClick={() => setShowPasswords((s) => !s)}
                          aria-label={showPasswords ? 'Hide passwords' : 'Show passwords'}
                        >
                          {showPasswords ? <VisibilityOffIcon fontSize="small" /> : <VisibilityIcon fontSize="small" />}
                        </IconButton>
                      </InputAdornment>
                    )
                  }}
                />
              </Grid>
              <Grid item xs={12} md={4}>
                <TextField
                  fullWidth size="small" label="New password"
                  type={showPasswords ? 'text' : 'password'}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  autoComplete="new-password"
                  helperText="At least 8 characters"
                />
              </Grid>
              <Grid item xs={12} md={4}>
                <TextField
                  fullWidth size="small" label="Confirm new password"
                  type={showPasswords ? 'text' : 'password'}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  autoComplete="new-password"
                  error={Boolean(confirmPassword) && confirmPassword !== newPassword}
                  helperText={
                    confirmPassword && confirmPassword !== newPassword ? 'Does not match' : ' '
                  }
                />
              </Grid>
            </Grid>

            <Stack direction="row" spacing={1} sx={{ mt: 1 }}>
              <Button
                variant="contained"
                onClick={savePassword}
                disabled={
                  savingPassword || !currentPassword || !newPassword || !confirmPassword
                }
              >
                {savingPassword ? 'Changing…' : 'Change password'}
              </Button>
            </Stack>
          </Paper>

          <Divider sx={{ my: 3 }} />

          <Button color="error" variant="outlined" onClick={logout}>
            Sign out
          </Button>
        </>
      )}
    </Box>
  );
}
