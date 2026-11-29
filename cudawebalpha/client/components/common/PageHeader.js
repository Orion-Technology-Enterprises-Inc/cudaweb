'use client';

import { Box, Typography } from '@mui/material';

/**
 * The line under the top bar on every top-level page: what the page is for,
 * and the page's own actions (refresh, create, ...).
 *
 * The page title itself is NOT rendered here - the top bar already shows it
 * (lib/page-meta.js), and a second copy in the page was the duplication this
 * replaced. Pass `title` only for pages the top bar cannot name.
 */
export default function PageHeader({ title, description, actions, sx }) {
  if (!title && !description && !actions) return null;

  return (
    <Box
      sx={{
        display: 'flex',
        alignItems: { xs: 'flex-start', md: 'center' },
        justifyContent: 'space-between',
        flexDirection: { xs: 'column', md: 'row' },
        gap: 2,
        mb: 3,
        ...sx
      }}>
      <Box sx={{ minWidth: 0, maxWidth: 820 }}>
        {title && (
          <Typography variant="h5" component="h2" sx={{ fontWeight: 700, mb: description ? 0.5 : 0 }}>
            {title}
          </Typography>
        )}
        {description && (
          <Typography variant="body2" color="text.secondary" component="div">
            {description}
          </Typography>
        )}
      </Box>
      {actions && (
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap', flexShrink: 0 }}>{actions}</Box>
      )}
    </Box>
  );
}

/** Standard page body: one padding and max width for every top-level page. */
export function PageBody({ children, maxWidth = 1440, sx }) {
  return <Box sx={{ px: { xs: 2, md: 3 }, py: 3, maxWidth, mx: 'auto', width: '100%', ...sx }}>{children}</Box>;
}
