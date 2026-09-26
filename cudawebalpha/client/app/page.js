'use client';

import { Box, CircularProgress } from '@mui/material';

import { useAuth } from '@/hooks/useAuth';
import { useEffect } from 'react';
import { useRouter } from 'next/navigation';

export default function Home() {
  const router = useRouter();
  const { user, loading } = useAuth();

  useEffect(() => {
    if (loading) return;

    // Signed out has to go somewhere too.
    //
    // This used to redirect only when `user` was set, on the assumption in the
    // comment below it that auth data always existed - true of the old stub
    // that logged everyone in automatically, and false since useAuth started
    // authenticating for real. A fresh install has no saved token, so `user`
    // was null, no branch ran, and the page sat on its loading spinner
    // permanently. There is no address bar in the packaged app, so that is a
    // dead end with no way out.
    router.replace(user ? '/dashboard' : '/auth/login');
  }, [user, loading, router]);

  // Show loading state while checking authentication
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
