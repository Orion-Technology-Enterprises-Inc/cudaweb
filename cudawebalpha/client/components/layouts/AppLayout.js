'use client';

import { Box, CircularProgress, Skeleton } from '@mui/material';
import { useEffect, useState, Suspense } from 'react';
import dynamic from 'next/dynamic';

import { useAuth } from '@/hooks/useAuth';
import { useRouter } from 'next/navigation';

// Dynamically import heavy components with code splitting
const Sidebar = dynamic(() => import('@/components/Sidebar/index'), {
  loading: () => <Box sx={{ width: 64, height: '100vh' }} />,
  ssr: false
});

const Navbar = dynamic(() => import('@/components/Navbar/index'), {
  loading: () => <Skeleton variant="rectangular" height={64} />,
  ssr: false
});

const SIDEBAR_STORAGE_KEY = 'sidebar-expanded';

/**
 * Common layout component for pages with sidebar
 * @param {Object} props
 * @param {React.ReactNode} props.children - Page content
 * @param {string|null} props.currentProject - Current project ID (null for non-project pages)
 * @param {boolean} props.requireAuth - Whether authentication is required (default: true)
 * @param {boolean} props.showNavbar - Whether to show Navbar (default: true)
 * @param {Array} props.projects - Projects array for Navbar (default: [])
 * @param {number} props.sidebarWidthExpanded - Expanded sidebar width (default: 240)
 */
export default function AppLayout({
  children,
  currentProject = null,
  requireAuth = true,
  showNavbar = true,
  projects = [],
  sidebarWidthExpanded = 240
}) {
  const { user, loading } = useAuth();
  const router = useRouter();
  const [sidebarExpanded, setSidebarExpanded] = useState(true);

  // Redirect to login if authentication is required
  useEffect(() => {
    if (requireAuth && !loading && !user) {
      router.push('/auth/login');
    }
  }, [user, loading, router, requireAuth]);

  // Find and join the organization's node network.
  //
  // Runs once per session, before the heartbeat below. On the admin's machine
  // it publishes the coordinator address so members can find it; on a member's
  // machine it discovers that address and enrolls with the published join
  // code. Being a member of the organization is the entitlement - nobody
  // should have to copy a code by hand to appear on a network they already
  // belong to.
  useEffect(() => {
    let cancelled = false;
    // In an NVIDIA PAIR cluster the slow cadence is a minute, not five, so a
    // machine PAIR adds joins cudaweb's network within about a minute.
    let pairActive = false;

    const discover = async () => {
      const token =
        localStorage.getItem('auth_token') || localStorage.getItem('token') || '';
      if (!token) return false;

      try {
        let joinedTo = null;
        try {
          joinedTo = JSON.parse(localStorage.getItem('cudaweb_node_credentials') || 'null')?.coordinatorUrl || null;
        } catch {
          joinedTo = null;
        }
        const res = await fetch('/api/cudawebdc/discover', {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ joinedTo })
        });
        const data = await res.json().catch(() => ({}));
        if (cancelled || !res.ok) return false;
        pairActive = Boolean(data.pair);

        // NVIDIA PAIR decided: this machine joins the cudaweb machine PAIR's
        // cluster elected, by PAIR identity, with no code to type. The route
        // did the join; keep what it was issued so the heartbeat below starts.
        if (data.via === 'pair' && data.role === 'member') {
          if (data.alreadyJoined) return true;
          if (data.credentials?.nodeToken) {
            localStorage.setItem('cudaweb_node_credentials', JSON.stringify(data.credentials));
            return true;
          }
          return false;
        }

        // Nothing this loop does can help: the control plane has no
        // coordinator directory to publish into or read from. Retrying every
        // fifteen seconds for the life of the session would be pure noise, so
        // settle to the slow cadence and let machines be added with a code.
        if (data.remedy === 'enroll-by-code') return true;

        // The admin's machine: publishing is the whole job, and it only counts
        // as settled once the address actually went out.
        if (data.role === 'host') return Boolean(data.published);

        // A member with nowhere to go yet - the admin's coordinator is still
        // starting. Keep the fast cadence.
        if (!data.address) return false;

        // Already enrolled: pointed at the right coordinator, nothing further.
        const stored = localStorage.getItem('cudaweb_node_credentials');
        if (stored) return true;
        if (!data.canAutoJoin) return false;

        const joined = await fetch('/api/cudawebdc/join', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          // Every published endpoint, best first. The join route walks them,
          // so a member on another network reaches an overlay address even
          // though the LAN one is unroutable from where they are.
          body: JSON.stringify({
            coordinatorUrl: data.address,
            addresses: data.addresses,
            code: data.joinCode
          })
        });
        const result = await joined.json().catch(() => ({}));
        if (!cancelled && joined.ok && result.nodeToken) {
          localStorage.setItem(
            'cudaweb_node_credentials',
            JSON.stringify({
              coordinatorUrl: result.coordinatorUrl,
              nodeId: result.nodeId,
              nodeToken: result.nodeToken,
              dataAddress: result.dataAddress
            })
          );
          return true;
        }
        return false;
      } catch {
        // The admin's machine being off is ordinary, not an error worth
        // interrupting anyone over.
        return false;
      }
    };

    // Keep trying rather than asking once.
    //
    // The coordinator starts asynchronously and only after the Python runtime
    // is ready, which on a fresh install is minutes away - it can report
    // "python runtime not ready yet" and come up much later. A single attempt
    // at mount therefore usually runs BEFORE the coordinator answers, and the
    // admin's machine would fall through to the member branch and never
    // publish its address, leaving every member unable to find the network.
    //
    // After it succeeds this keeps ticking slowly, because the published
    // address is a LAN IP and DHCP can move it. A stale address is the same
    // failure as no address, and it fixes itself within one slow tick.
    let settled = false;
    let timer = null;

    const tick = async () => {
      if (cancelled) return;
      const ok = await discover();
      if (cancelled) return;
      if (ok && !settled) settled = true;
      timer = setTimeout(tick, settled ? (pairActive ? 60000 : 300000) : 15000);
    };

    tick();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [user]);

  // Stay on the organization's node network for as long as the app is open.
  //
  // This lives in the layout rather than on the cudawebDC page on purpose: a
  // machine should be part of the swarm because it is running, not because
  // someone happens to be looking at that tab. A node that stops beating decays
  // to SUSPECT and then DOWN, so without this a member would drop off the
  // network whenever they navigated elsewhere.
  //
  // Machines that never joined have no stored credentials and this does
  // nothing at all - no request, no error.
  useEffect(() => {
    let cancelled = false;
    let timer = null;

    // The coordinator's own beat interval. It advertises the real one on every
    // reply (nextBeatS), so this is only what gets used before the first
    // successful beat.
    const DEFAULT_BEAT_MS = 5000;
    // Nothing to send yet. Still ticking, because credentials appear DURING a
    // session - see below.
    const IDLE_BEAT_MS = 10000;
    let beatMs = DEFAULT_BEAT_MS;

    // Read on every beat rather than once at mount.
    //
    // This is what kept breaking the link. The join happens in the effect
    // above, seconds to minutes after this one runs, so reading localStorage
    // once at mount found nothing and returned early - and the machine then
    // never beat for the rest of the session. It enrolled, appeared ONLINE,
    // and was swept to SUSPECT and then DOWN within half a minute, which is
    // exactly "it connected and then dropped straight off". Re-reading costs a
    // localStorage hit every few seconds and means a machine that joins at any
    // point starts beating within one interval.
    const credentials = () => {
      try {
        return JSON.parse(localStorage.getItem('cudaweb_node_credentials') || 'null');
      } catch {
        return null;
      }
    };

    // Only the most recently started beat may schedule the next one. Coming
    // back to a hidden window starts one immediately while an earlier beat may
    // still be waiting on the network, and without this both would go on to
    // set a timer - leaving two chains beating in parallel, then four.
    let generation = 0;

    const beat = async () => {
      if (cancelled) return;
      const mine = ++generation;

      const stored = credentials();
      if (!stored?.nodeToken || !stored?.coordinatorUrl) {
        // Never joined, or just revoked. The timer stays alive so joining
        // later in this session starts the beat without a restart.
        if (mine === generation) timer = setTimeout(beat, IDLE_BEAT_MS);
        return;
      }

      try {
        const res = await fetch('/api/cudawebdc/heartbeat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(stored)
        });
        const data = await res.json().catch(() => ({}));
        // Revoked is terminal: the admin removed this machine, so drop the
        // dead credentials rather than beating against a 401 forever.
        if (data.revoked) {
          localStorage.removeItem('cudaweb_node_credentials');
        } else if (Number(data.nextBeatS) > 0) {
          // Beat at the cadence the coordinator asks for rather than a
          // constant chosen here. The two had drifted apart - this beat every
          // 15s while the coordinator called a node SUSPECT after 15s and DOWN
          // after 30 - so a healthy machine sat permanently one beat away from
          // being declared dead, and any hiccup finished the job.
          beatMs = Math.min(30000, Math.max(3000, Number(data.nextBeatS) * 1000));
        }
      } catch {
        // The admin's machine being off is the ordinary case, not an error.
      }

      if (!cancelled && mine === generation) timer = setTimeout(beat, beatMs);
    };

    // A hidden or minimized window has its timers throttled by Chromium, so
    // beats can arrive minutes apart however short the interval is. The window
    // is told not to throttle (electron/modules/window-manager.js) and this
    // catches the rest: returning to the app beats immediately instead of
    // waiting out a timer that was frozen while it was away.
    const onVisible = () => {
      if (document.visibilityState === 'visible' && !cancelled) {
        clearTimeout(timer);
        beat();
      }
    };
    document.addEventListener('visibilitychange', onVisible);

    beat();
    return () => {
      cancelled = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);

  // Handle sidebar state
  useEffect(() => {
    const savedState = localStorage.getItem(SIDEBAR_STORAGE_KEY);
    if (savedState !== null) {
      setSidebarExpanded(savedState === 'true');
    }

    const handleStorageChange = e => {
      if (e.key === SIDEBAR_STORAGE_KEY) {
        setSidebarExpanded(e.newValue === 'true');
      }
    };

    window.addEventListener('storage', handleStorageChange);

    const handleSidebarToggle = () => {
      const savedState = localStorage.getItem(SIDEBAR_STORAGE_KEY);
      if (savedState !== null) {
        setSidebarExpanded(savedState === 'true');
      }
    };

    window.addEventListener('sidebar-toggle', handleSidebarToggle);

    return () => {
      window.removeEventListener('storage', handleStorageChange);
      window.removeEventListener('sidebar-toggle', handleSidebarToggle);
    };
  }, []);

  // Show loading state while checking authentication
  if (requireAuth && loading) {
    return (
      <Box
        sx={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          minHeight: '100vh'
        }}>
        <CircularProgress />
      </Box>
    );
  }

  // Don't render if authentication is required but user is not authenticated
  if (requireAuth && !user) {
    return null;
  }

  const sidebarWidth = sidebarExpanded ? sidebarWidthExpanded : 64;

  return (
    <Box
      sx={{
        display: 'flex',
        minHeight: '100vh',
        height: '100vh',
        maxHeight: '100vh',
        width: '100%',
        overflow: 'hidden'
      }}>
      {/* flexShrink:0 so the main pane can never collapse the menu. */}
      <Box sx={{ flexShrink: 0, display: 'flex' }}>
        <Suspense fallback={<Box sx={{ width: 64, height: '100vh' }} />}>
          <Sidebar currentProject={currentProject} />
        </Suspense>
      </Box>
      <Box
        component="main"
        sx={{
          flexGrow: 1,
          display: 'flex',
          flexDirection: 'column',
          minWidth: 0,
          width: { xs: '100%', lg: `calc(100% - ${sidebarWidth}px)` },
          transition: theme =>
            theme.transitions.create(['width'], {
              easing: theme.transitions.easing.easeInOut,
              duration: theme.transitions.duration.standard
            }),
          ml: { xs: 0, lg: 0 },
          overflow: 'hidden'
        }}>
        {showNavbar && (
          <Suspense fallback={<Skeleton variant="rectangular" height={64} />}>
            <Navbar projects={projects} currentProject={currentProject} />
          </Suspense>
        )}
        <Box
          sx={{
            flex: 1,
            minHeight: 0,
            display: 'flex',
            flexDirection: 'column',
            overflow: 'hidden',
            width: '100%'
          }}>
          <Box sx={{ flex: 1, overflow: 'auto', width: '100%' }}>{children}</Box>
        </Box>
      </Box>
    </Box>
  );
}








