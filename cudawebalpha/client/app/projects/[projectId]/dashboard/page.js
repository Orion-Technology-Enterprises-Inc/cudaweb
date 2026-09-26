'use client';

/**
 * Organization dashboard.
 *
 * Every figure here is measured or fetched — see app/api/dashboard/route.js.
 * The previous version rendered ./data/mockData.js, which reported the same
 * "137 nodes connected, 1245 active users, 99% health" on every machine, plus a
 * synthetic log line every three seconds. Fabricated numbers on a dashboard are
 * worse than an empty one: they read as authoritative and cannot be told apart
 * from real data.
 *
 * Anything that cannot be determined renders as an em dash rather than zero, so
 * "not known" is never confused with "none".
 */

import { useCallback, useEffect, useState } from 'react';
import {
  Alert, Box, Button, Card, CardContent, CircularProgress, Container, Divider,
  Grid, Stack, Typography
} from '@mui/material';
import { useTheme } from '@mui/material/styles';
import { useTranslation } from 'react-i18next';
import RefreshIcon from '@mui/icons-material/Refresh';
import MemoryIcon from '@mui/icons-material/Memory';
import StorageIcon from '@mui/icons-material/Storage';
import HubIcon from '@mui/icons-material/Hub';
import BusinessIcon from '@mui/icons-material/Business';
import * as styles from './styles/dashboardStyles';

const GB = 1024 ** 3;

/** Render a value, or an em dash when it is genuinely unknown. */
function val(v, suffix = '') {
  if (v === null || v === undefined || v === '') return '—';
  return typeof v === 'number' ? `${v.toLocaleString()}${suffix}` : `${v}${suffix}`;
}

function StatCard({ icon: Icon, label, value, sub }) {
  return (
    <Card variant="outlined" sx={{ height: '100%' }}>
      <CardContent>
        <Stack direction="row" spacing={1} alignItems="center" sx={{ mb: 1 }}>
          {Icon && <Icon fontSize="small" color="action" />}
          <Typography variant="caption" color="text.secondary">
            {label}
          </Typography>
        </Stack>
        <Typography variant="h5" fontWeight={600} noWrap>
          {value}
        </Typography>
        {sub && (
          <Typography variant="caption" color="text.secondary">
            {sub}
          </Typography>
        )}
      </CardContent>
    </Card>
  );
}

export default function DashboardPage({ params }) {
  const { t } = useTranslation();
  const theme = useTheme();
  const { projectId } = params;

  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const headers = {};
      // Forward the session token so the control plane can identify the org.
      try {
        const token =
          localStorage.getItem('token') ||
          localStorage.getItem('accessToken') ||
          localStorage.getItem('access_token');
        if (token) headers.Authorization = `Bearer ${token}`;
      } catch (_) {
        /* no storage access - the org section simply stays unavailable */
      }

      const res = await fetch(
        `/api/dashboard${projectId ? `?projectId=${encodeURIComponent(projectId)}` : ''}`,
        { headers, cache: 'no-store' }
      );
      if (!res.ok) throw new Error(`dashboard returned ${res.status}`);
      setData(await res.json());
      setError(null);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    load();
    const timer = setInterval(load, 30000);
    return () => clearInterval(timer);
  }, [load]);

  const org = data?.org;
  const stats = data?.stats;
  const cluster = data?.cluster;
  const machine = data?.machine;

  return (
    <Container maxWidth={false} sx={styles.getDashboardContainerStyles(theme)}>
      <Stack direction="row" alignItems="flex-start" justifyContent="space-between" sx={{ mb: 4 }}>
        <Box>
          <Typography variant="h4" fontWeight={700} sx={{ mb: 1 }}>
            {org?.name || t('dashboard.title')}
          </Typography>
          <Typography variant="body2" color="text.secondary">
            {org?.name
              ? `Organization dashboard${org.role ? ` · ${org.role}` : ''}`
              : t('dashboard.subtitle')}
          </Typography>
        </Box>
        <Button startIcon={<RefreshIcon />} onClick={load} disabled={loading}>
          Refresh
        </Button>
      </Stack>

      {loading && !data && (
        <Box sx={{ display: 'flex', justifyContent: 'center', py: 8 }}>
          <CircularProgress />
        </Box>
      )}

      {error && (
        <Alert severity="error" sx={{ mb: 3 }}>
          Could not load dashboard data — {error}
        </Alert>
      )}

      {data && !data.orgAvailable && (
        <Alert severity="info" sx={{ mb: 3 }}>
          Not signed in to an organization, so organization-wide figures are unavailable.
          Everything below is measured on this machine.
        </Alert>
      )}

      {data && (
        <>
          {org && (
            <Box sx={{ mb: 4 }}>
              <Typography variant="overline" color="text.secondary">
                Organization
              </Typography>
              <Grid container spacing={2} sx={{ mt: 0 }}>
                <Grid item xs={12} sm={6} md={3}>
                  <StatCard
                    icon={BusinessIcon}
                    label="Organization"
                    value={val(org.name)}
                    sub={org.plan ? `Plan: ${org.plan}` : null}
                  />
                </Grid>
                <Grid item xs={12} sm={6} md={3}>
                  <StatCard
                    label="Members"
                    value={val(org.memberCount)}
                    sub={org.seats ? `${org.seats} seats` : null}
                  />
                </Grid>
                <Grid item xs={12} sm={6} md={3}>
                  <StatCard label="Your role" value={val(org.role)} />
                </Grid>
              </Grid>
            </Box>
          )}

          <Box sx={{ mb: 4 }}>
            <Typography variant="overline" color="text.secondary">
              cudawebDC cluster
            </Typography>
            <Grid container spacing={2} sx={{ mt: 0 }}>
              <Grid item xs={12} sm={6} md={3}>
                <StatCard
                  icon={HubIcon}
                  label="Nodes connected"
                  value={val(cluster?.nodesConnected)}
                  sub={
                    cluster
                      ? cluster.coordinatorReachable
                        ? 'coordinator online'
                        : 'no coordinator — single node'
                      : null
                  }
                />
              </Grid>
              <Grid item xs={12} sm={6} md={3}>
                <StatCard
                  icon={MemoryIcon}
                  label="Cluster VRAM"
                  value={cluster ? `${(cluster.vramTotal / GB).toFixed(1)} GB` : '—'}
                  sub={cluster ? `${(cluster.vramFree / GB).toFixed(1)} GB free` : null}
                />
              </Grid>
              <Grid item xs={12} sm={6} md={3}>
                <StatCard
                  label="GPU"
                  value={cluster?.gpuNames?.[0] || (cluster?.hasLocalGpu === false ? 'none' : '—')}
                  sub={cluster?.gpuNames?.length > 1 ? `+${cluster.gpuNames.length - 1} more` : null}
                />
              </Grid>
              <Grid item xs={12} sm={6} md={3}>
                <StatCard
                  label="This machine"
                  value={val(machine?.hostname)}
                  sub={
                    machine
                      ? `${machine.cpuCount} cores · ${(machine.ramTotal / GB).toFixed(0)} GB RAM`
                      : null
                  }
                />
              </Grid>
            </Grid>
          </Box>

          <Box sx={{ mb: 4 }}>
            <Typography variant="overline" color="text.secondary">
              Corpus {projectId ? '(this project)' : '(all projects)'}
            </Typography>
            {stats?.error ? (
              <Alert severity="warning" sx={{ mt: 1 }}>
                Could not read the local database — {stats.error}
              </Alert>
            ) : (
              <Grid container spacing={2} sx={{ mt: 0 }}>
                <Grid item xs={6} sm={4} md={2}>
                  <StatCard
                    icon={StorageIcon}
                    label="Files"
                    value={val(stats?.files)}
                    sub={stats?.filesToday != null ? `${stats.filesToday} today` : null}
                  />
                </Grid>
                <Grid item xs={6} sm={4} md={2}>
                  <StatCard label="Chunks" value={val(stats?.chunks)} />
                </Grid>
                <Grid item xs={6} sm={4} md={2}>
                  <StatCard label="Questions" value={val(stats?.questions)} />
                </Grid>
                <Grid item xs={6} sm={4} md={2}>
                  <StatCard
                    label="Datasets"
                    value={val(stats?.datasets)}
                    sub={stats?.datasetsToday != null ? `${stats.datasetsToday} today` : null}
                  />
                </Grid>
                <Grid item xs={6} sm={4} md={2}>
                  <StatCard label="Images" value={val(stats?.images)} />
                </Grid>
                <Grid item xs={6} sm={4} md={2}>
                  <StatCard label="Tasks" value={val(stats?.tasks)} />
                </Grid>
              </Grid>
            )}
          </Box>

          <Divider sx={{ my: 3 }} />
          <Typography variant="caption" color="text.secondary">
            Updated {data.generatedAt ? new Date(data.generatedAt).toLocaleTimeString() : '—'} ·
            refreshes every 30s · all figures measured, none simulated
          </Typography>
        </>
      )}
    </Container>
  );
}
