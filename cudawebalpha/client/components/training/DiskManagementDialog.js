'use client';

import { useState, useEffect } from 'react';
import {
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  Button,
  Typography,
  Box,
  LinearProgress,
  Alert,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Paper,
  Chip,
  IconButton,
  Tooltip
} from '@mui/material';
import DeleteIcon from '@mui/icons-material/Delete';
import RefreshIcon from '@mui/icons-material/Refresh';
import StorageIcon from '@mui/icons-material/Storage';

/**
 * Disk Management Dialog Component
 * Shows disk usage and allows cleanup of old training artifacts
 */
export default function DiskManagementDialog({ open, onClose }) {
  const [diskUsage, setDiskUsage] = useState(null);
  const [loading, setLoading] = useState(false);
  const [cleaning, setCleaning] = useState(false);
  const [error, setError] = useState(null);
  const [success, setSuccess] = useState(null);

  const fetchDiskUsage = async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await fetch('/api/training/disk-usage');
      if (!response.ok) {
        throw new Error('Failed to fetch disk usage');
      }
      const data = await response.json();
      setDiskUsage(data);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (open) {
      fetchDiskUsage();
    }
  }, [open]);

  const handleCleanup = async (type) => {
    setCleaning(true);
    setError(null);
    setSuccess(null);
    
    try {
      const response = await fetch('/api/training/disk-cleanup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type })
      });
      
      if (!response.ok) {
        throw new Error('Cleanup failed');
      }
      
      const result = await response.json();
      setSuccess(`Cleanup complete: Freed ${result.freedSpaceGB?.toFixed(2) || 0} GB`);
      
      // Refresh disk usage
      await fetchDiskUsage();
    } catch (err) {
      setError(err.message);
    } finally {
      setCleaning(false);
    }
  };

  const formatBytes = (bytes) => {
    if (!bytes) return '0 B';
    const gb = bytes / (1024 ** 3);
    if (gb >= 1) {
      return `${gb.toFixed(2)} GB`;
    }
    const mb = bytes / (1024 ** 2);
    if (mb >= 1) {
      return `${mb.toFixed(2)} MB`;
    }
    return `${bytes} B`;
  };

  return (
    <Dialog open={open} onClose={onClose} maxWidth="md" fullWidth>
      <DialogTitle>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
          <StorageIcon />
          <Typography variant="h6">Disk Management</Typography>
        </Box>
      </DialogTitle>
      
      <DialogContent>
        {loading && (
          <Box sx={{ my: 2 }}>
            <LinearProgress />
            <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
              Loading disk usage...
            </Typography>
          </Box>
        )}

        {error && (
          <Alert severity="error" sx={{ mb: 2 }} onClose={() => setError(null)}>
            {error}
          </Alert>
        )}

        {success && (
          <Alert severity="success" sx={{ mb: 2 }} onClose={() => setSuccess(null)}>
            {success}
          </Alert>
        )}

        {diskUsage && !loading && (
          <Box>
            <Box sx={{ mb: 3 }}>
              <Typography variant="h6" gutterBottom>
                Disk Usage Summary
              </Typography>
              <TableContainer component={Paper} variant="outlined">
                <Table size="small">
                  <TableBody>
                    <TableRow>
                      <TableCell><strong>Total Size</strong></TableCell>
                      <TableCell align="right">
                        <Chip 
                          label={formatBytes(diskUsage.totalSizeGB * 1024 ** 3)} 
                          color="primary" 
                          size="small"
                        />
                      </TableCell>
                    </TableRow>
                    <TableRow>
                      <TableCell>Models Count</TableCell>
                      <TableCell align="right">{diskUsage.modelsCount || 0}</TableCell>
                    </TableRow>
                    <TableRow>
                      <TableCell>Checkpoints Count</TableCell>
                      <TableCell align="right">{diskUsage.checkpointsCount || 0}</TableCell>
                    </TableRow>
                    <TableRow>
                      <TableCell>Checkpoints Size</TableCell>
                      <TableCell align="right">
                        {formatBytes(diskUsage.checkpointsSizeGB * 1024 ** 3)}
                      </TableCell>
                    </TableRow>
                    <TableRow>
                      <TableCell>Failed Trainings</TableCell>
                      <TableCell align="right">
                        {formatBytes(diskUsage.failedTrainingsSizeGB * 1024 ** 3)}
                      </TableCell>
                    </TableRow>
                    <TableRow>
                      <TableCell>Completed Trainings</TableCell>
                      <TableCell align="right">
                        {formatBytes(diskUsage.completedTrainingsSizeGB * 1024 ** 3)}
                      </TableCell>
                    </TableRow>
                  </TableBody>
                </Table>
              </TableContainer>
            </Box>

            <Box sx={{ mb: 2 }}>
              <Typography variant="h6" gutterBottom>
                Cleanup Options
              </Typography>
              <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', p: 2, border: 1, borderColor: 'divider', borderRadius: 1 }}>
                  <Box>
                    <Typography variant="body1" fontWeight="medium">
                      Clean Failed Trainings
                    </Typography>
                    <Typography variant="body2" color="text.secondary">
                      Delete artifacts from failed trainings older than 7 days
                    </Typography>
                  </Box>
                  <Button
                    variant="outlined"
                    color="error"
                    startIcon={<DeleteIcon />}
                    onClick={() => handleCleanup('failed')}
                    disabled={cleaning}
                  >
                    Clean
                  </Button>
                </Box>

                <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', p: 2, border: 1, borderColor: 'divider', borderRadius: 1 }}>
                  <Box>
                    <Typography variant="body1" fontWeight="medium">
                      Clean Old Models
                    </Typography>
                    <Typography variant="body2" color="text.secondary">
                      Delete old completed models (keeps last 5, deletes older than 30 days)
                    </Typography>
                  </Box>
                  <Button
                    variant="outlined"
                    color="error"
                    startIcon={<DeleteIcon />}
                    onClick={() => handleCleanup('old')}
                    disabled={cleaning}
                  >
                    Clean
                  </Button>
                </Box>

                <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', p: 2, border: 1, borderColor: 'divider', borderRadius: 1 }}>
                  <Box>
                    <Typography variant="body1" fontWeight="medium">
                      Clean All
                    </Typography>
                    <Typography variant="body2" color="text.secondary">
                      Run all cleanup operations
                    </Typography>
                  </Box>
                  <Button
                    variant="contained"
                    color="error"
                    startIcon={<DeleteIcon />}
                    onClick={() => handleCleanup('all')}
                    disabled={cleaning}
                  >
                    Clean All
                  </Button>
                </Box>
              </Box>
            </Box>
          </Box>
        )}
      </DialogContent>

      <DialogActions>
        <Tooltip title="Refresh disk usage">
          <IconButton onClick={fetchDiskUsage} disabled={loading || cleaning}>
            <RefreshIcon />
          </IconButton>
        </Tooltip>
        <Button onClick={onClose}>Close</Button>
      </DialogActions>
    </Dialog>
  );
}








