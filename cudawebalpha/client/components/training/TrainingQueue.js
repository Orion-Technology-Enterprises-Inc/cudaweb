'use client';

import { useState, useEffect } from 'react';
import {
  Box,
  Paper,
  Typography,
  List,
  ListItem,
  ListItemText,
  Chip,
  IconButton,
  Tooltip,
  LinearProgress,
  Alert
} from '@mui/material';
import DeleteIcon from '@mui/icons-material/Delete';
import ArrowUpwardIcon from '@mui/icons-material/ArrowUpward';
import ArrowDownwardIcon from '@mui/icons-material/ArrowDownward';
import QueueIcon from '@mui/icons-material/Queue';
import { getTrainingQueue } from '@/lib/services/training/queue';

/**
 * Training Queue Component
 * Displays queued training jobs and allows management
 */
export default function TrainingQueue() {
  const [queueStatus, setQueueStatus] = useState(null);
  const [error, setError] = useState(null);

  const updateQueueStatus = () => {
    try {
      const queue = getTrainingQueue();
      setQueueStatus(queue.getQueueStatus());
      setError(null);
    } catch (err) {
      setError(err.message);
    }
  };

  useEffect(() => {
    updateQueueStatus();
    const interval = setInterval(updateQueueStatus, 2000); // Update every 2 seconds
    return () => clearInterval(interval);
  }, []);

  const handleRemove = (jobId) => {
    const queue = getTrainingQueue();
    queue.removeFromQueue(jobId);
    updateQueueStatus();
  };

  const handlePriorityChange = (jobId, newPriority) => {
    const queue = getTrainingQueue();
    queue.updatePriority(jobId, newPriority);
    updateQueueStatus();
  };

  const formatWaitTime = (seconds) => {
    if (seconds < 60) {
      return `${seconds}s`;
    }
    const minutes = Math.floor(seconds / 60);
    const remainingSeconds = seconds % 60;
    if (minutes < 60) {
      return `${minutes}m ${remainingSeconds}s`;
    }
    const hours = Math.floor(minutes / 60);
    const remainingMinutes = minutes % 60;
    return `${hours}h ${remainingMinutes}m`;
  };

  const getPriorityColor = (priority) => {
    switch (priority) {
      case 'high':
        return 'error';
      case 'normal':
        return 'primary';
      case 'low':
        return 'default';
      default:
        return 'default';
    }
  };

  if (error) {
    return (
      <Alert severity="error" sx={{ m: 2 }}>
        {error}
      </Alert>
    );
  }

  if (!queueStatus) {
    return (
      <Paper sx={{ p: 2 }}>
        <LinearProgress />
        <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
          Loading queue status...
        </Typography>
      </Paper>
    );
  }

  const { queueLength, activeTraining, queuedJobs } = queueStatus;

  return (
    <Paper sx={{ p: 2 }}>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 2 }}>
        <QueueIcon />
        <Typography variant="h6">Training Queue</Typography>
        <Chip label={queueLength} size="small" color="primary" />
      </Box>

      {activeTraining && (
        <Box sx={{ mb: 2, p: 2, bgcolor: 'action.selected', borderRadius: 1 }}>
          <Typography variant="subtitle2" gutterBottom>
            Currently Training
          </Typography>
          <Typography variant="body2" color="text.secondary">
            Job ID: {activeTraining.id}
          </Typography>
          <Chip 
            label={activeTraining.priority} 
            size="small" 
            color={getPriorityColor(activeTraining.priority)}
            sx={{ mt: 1 }}
          />
        </Box>
      )}

      {queuedJobs.length === 0 ? (
        <Typography variant="body2" color="text.secondary" sx={{ textAlign: 'center', py: 4 }}>
          No jobs in queue
        </Typography>
      ) : (
        <List>
          {queuedJobs.map((job, index) => {
            const waitTime = formatWaitTime(
              getTrainingQueue().estimateWaitTime(job.id)
            );

            return (
              <ListItem
                key={job.id}
                secondaryAction={
                  <Box sx={{ display: 'flex', gap: 1 }}>
                    <Tooltip title="Increase Priority">
                      <IconButton
                        edge="end"
                        size="small"
                        onClick={() => {
                          const priorities = ['low', 'normal', 'high'];
                          const currentIndex = priorities.indexOf(job.priority);
                          if (currentIndex < priorities.length - 1) {
                            handlePriorityChange(job.id, priorities[currentIndex + 1]);
                          }
                        }}
                        disabled={job.priority === 'high'}
                      >
                        <ArrowUpwardIcon fontSize="small" />
                      </IconButton>
                    </Tooltip>
                    <Tooltip title="Decrease Priority">
                      <IconButton
                        edge="end"
                        size="small"
                        onClick={() => {
                          const priorities = ['low', 'normal', 'high'];
                          const currentIndex = priorities.indexOf(job.priority);
                          if (currentIndex > 0) {
                            handlePriorityChange(job.id, priorities[currentIndex - 1]);
                          }
                        }}
                        disabled={job.priority === 'low'}
                      >
                        <ArrowDownwardIcon fontSize="small" />
                      </IconButton>
                    </Tooltip>
                    <Tooltip title="Remove from Queue">
                      <IconButton
                        edge="end"
                        size="small"
                        color="error"
                        onClick={() => handleRemove(job.id)}
                      >
                        <DeleteIcon fontSize="small" />
                      </IconButton>
                    </Tooltip>
                  </Box>
                }
              >
                <ListItemText
                  primary={
                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                      <Typography variant="body2">
                        #{index + 1} - {job.id}
                      </Typography>
                      <Chip
                        label={job.priority}
                        size="small"
                        color={getPriorityColor(job.priority)}
                      />
                    </Box>
                  }
                  secondary={
                    <Box>
                      <Typography variant="caption" color="text.secondary">
                        Queued: {new Date(job.queuedAt).toLocaleString()}
                      </Typography>
                      <Typography variant="caption" color="text.secondary" sx={{ ml: 2 }}>
                        Est. wait: {waitTime}
                      </Typography>
                    </Box>
                  }
                />
              </ListItem>
            );
          })}
        </List>
      )}
    </Paper>
  );
}








