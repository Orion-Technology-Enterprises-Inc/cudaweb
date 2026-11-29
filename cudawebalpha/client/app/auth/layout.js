'use client';

import { Box, Typography } from '@mui/material';
import { alpha } from '@mui/material/styles';

export default function AuthLayout({ children }) {
  return (
    <Box
      sx={{
        minHeight: '100vh',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 4,
        px: 2,
        py: 6,
        bgcolor: 'background.default',
        position: 'relative',
        overflow: 'hidden'
      }}>
      {/* Background wash in the active palette, not fixed colors. */}
      <Box
        aria-hidden
        sx={{
          position: 'absolute',
          inset: 0,
          pointerEvents: 'none',
          backgroundImage: theme =>
            `radial-gradient(circle at 20% 40%, ${alpha(theme.palette.primary.main, 0.08)} 0%, transparent 50%),` +
            `radial-gradient(circle at 80% 85%, ${alpha(theme.palette.secondary.main, 0.06)} 0%, transparent 50%)`
        }}
      />

      <Box sx={{ position: 'relative', textAlign: 'center' }}>
        <Typography
          component="div"
          sx={{ fontSize: '1.75rem', fontWeight: 800, letterSpacing: '-0.02em', color: 'text.primary', lineHeight: 1 }}>
          cuda
          <Box component="span" sx={{ color: 'primary.main' }}>
            web
          </Box>
        </Typography>
        <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
          Distributed CUDA inference and fine-tuning
        </Typography>
      </Box>

      <Box sx={{ position: 'relative', width: '100%', display: 'flex', justifyContent: 'center' }}>{children}</Box>
    </Box>
  );
}
