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
import { toast } from 'sonner';

import { useAuth } from '@/hooks/useAuth';
import { isOrgAdmin, roleBlurb, roleColor, roleLabel } from '@/lib/auth/roles';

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

  useEffect(() => {
    refresh();
  }, [refresh]);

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
  // What this account IS, not which column it was read from: an owner is an
  // administrator even though the global role says "user". See lib/auth/roles.
  const account = shown;
  const standing = roleLabel(account);
  const administers = isOrgAdmin(account);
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
