'use client';

import React, { useState } from 'react';
import { Typography, Tooltip } from '@mui/material';
import { format, formatDistanceToNow } from 'date-fns';

/**
 * MessageTimestamp component
 * Displays relative time (e.g., "2 minutes ago") with absolute time on hover
 */
export default function MessageTimestamp({ timestamp }) {
  const [showAbsolute, setShowAbsolute] = useState(false);

  if (!timestamp) return null;

  const date = new Date(timestamp);
  const relativeTime = formatDistanceToNow(date, { addSuffix: true });
  const absoluteTime = format(date, 'PPpp'); // e.g., "Apr 29, 2021 at 10:30 AM"

  return (
    <Tooltip title={absoluteTime} arrow placement="top">
      <Typography
        variant="caption"
        sx={{
          color: 'text.secondary',
          fontSize: '0.75rem',
          opacity: 0.6,
          userSelect: 'none',
          cursor: 'default',
          fontWeight: 400
        }}
        onMouseEnter={() => setShowAbsolute(true)}
        onMouseLeave={() => setShowAbsolute(false)}
      >
        {relativeTime}
      </Typography>
    </Tooltip>
  );
}

