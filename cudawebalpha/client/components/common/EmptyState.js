'use client';

import { Box, Typography } from '@mui/material';
import { alpha } from '@mui/material/styles';
import InboxOutlinedIcon from '@mui/icons-material/InboxOutlined';

/**
 * "Nothing here yet" block used by every list and table in the app, so an
 * empty page explains itself (and where to start) instead of showing a bare
 * header row. Pass `compact` inside table cells.
 */
export default function EmptyState({ icon: Icon = InboxOutlinedIcon, title, description, action, compact = false, sx }) {
  return (
    <Box
      sx={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        textAlign: 'center',
        gap: 1,
        py: compact ? 5 : 8,
        px: 2,
        ...sx
      }}>
      <Box
        sx={{
          width: compact ? 48 : 64,
          height: compact ? 48 : 64,
          borderRadius: '50%',
          display: 'grid',
          placeItems: 'center',
          mb: 1,
          color: 'primary.main',
          bgcolor: theme => alpha(theme.palette.primary.main, 0.1)
        }}>
        <Icon sx={{ fontSize: compact ? 26 : 34 }} />
      </Box>
      {title && (
        <Typography variant={compact ? 'subtitle1' : 'h6'} sx={{ fontWeight: 600 }}>
          {title}
        </Typography>
      )}
      {description && (
        <Typography variant="body2" color="text.secondary" sx={{ maxWidth: 440 }}>
          {description}
        </Typography>
      )}
      {action && <Box sx={{ mt: 1.5 }}>{action}</Box>}
    </Box>
  );
}
