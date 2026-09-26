'use client';

import { Box, Chip, Typography } from '@mui/material';
import { getStatusColor, getStatusLabel } from './trainingJobUtils';

/**
 * Header component for training job card
 * Displays task name and status chip
 */
const TrainingJobHeader = ({ taskName, status }) => {
  return (
    <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', mb: 1 }}>
      <Typography variant="subtitle1" fontWeight={600}>
        {taskName || 'Model Training'}
      </Typography>
      <Chip label={getStatusLabel(status)} size="small" color={getStatusColor(status)} />
    </Box>
  );
};

export default TrainingJobHeader;








