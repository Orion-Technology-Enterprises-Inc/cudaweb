'use client';

import { useState } from 'react';
import { Box, IconButton, Dialog, DialogTitle, DialogContent, DialogContentText, DialogActions, Button } from '@mui/material';

import DeleteIcon from '@mui/icons-material/Delete';
import StopIcon from '@mui/icons-material/Stop';
import VisibilityIcon from '@mui/icons-material/Visibility';
import RefreshIcon from '@mui/icons-material/Refresh';
import ContentCopyIcon from '@mui/icons-material/ContentCopy';
import DescriptionIcon from '@mui/icons-material/Description';

/**
 * Action buttons component for training job card
 * Handles cancel, delete, retry, duplicate, view details, and view logs actions
 */
const TrainingActionButtons = ({ job, onCancel, onDelete, onViewDetails, onRetry, onDuplicate, onViewLogs }) => {
  const [showCancelDialog, setShowCancelDialog] = useState(false);
  const [showDeleteDialog, setShowDeleteDialog] = useState(false);

  const handleCancelClick = () => {
    setShowCancelDialog(true);
  };

  const handleCancelConfirm = () => {
    setShowCancelDialog(false);
    if (onCancel) {
      onCancel(job.id);
    }
  };

  const handleDeleteClick = () => {
    setShowDeleteDialog(true);
  };

  const handleDeleteConfirm = () => {
    setShowDeleteDialog(false);
    if (onDelete) {
      onDelete(job.id);
    }
  };

  return (
    <>
      <Box sx={{ display: 'flex', gap: 1, mt: 2, flexWrap: 'wrap' }}>
        {job.status === 0 && (
          <IconButton size="small" color="error" onClick={handleCancelClick} title="Cancel training">
            <StopIcon fontSize="small" />
          </IconButton>
        )}
        {job.status === 2 && onRetry && (
          <IconButton
            size="small"
            color="primary"
            onClick={() => onRetry(job.id)}
            title="Retry training with same configuration">
            <RefreshIcon fontSize="small" />
          </IconButton>
        )}
        {(job.status === 1 || job.status === 2) && onDuplicate && (
          <IconButton
            size="small"
            color="primary"
            onClick={() => onDuplicate(job.id)}
            title="Duplicate training configuration">
            <ContentCopyIcon fontSize="small" />
          </IconButton>
        )}
        {(job.status === 1 || job.status === 2 || job.status === 3 || job.status === 4) && onDelete && (
          <IconButton
            size="small"
            color="error"
            onClick={handleDeleteClick}
            title="Delete training job and model files">
            <DeleteIcon fontSize="small" />
          </IconButton>
        )}
        {onViewLogs && (
          <IconButton
            size="small"
            onClick={() => onViewLogs(job)}
            title="View training logs">
            <DescriptionIcon fontSize="small" />
          </IconButton>
        )}
        <IconButton size="small" title="View details" onClick={() => onViewDetails(job)}>
          <VisibilityIcon fontSize="small" />
        </IconButton>
      </Box>

      {/* Cancel Confirmation Dialog */}
      <Dialog
        open={showCancelDialog}
        onClose={() => setShowCancelDialog(false)}
        aria-labelledby="cancel-dialog-title"
        aria-describedby="cancel-dialog-description"
      >
        <DialogTitle id="cancel-dialog-title">
          Cancel Training?
        </DialogTitle>
        <DialogContent>
          <DialogContentText id="cancel-dialog-description">
            Are you sure you want to cancel this training job? All progress will be lost and this action cannot be undone.
          </DialogContentText>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setShowCancelDialog(false)} color="primary">
            Keep Training
          </Button>
          <Button onClick={handleCancelConfirm} color="error" variant="contained" autoFocus>
            Cancel Training
          </Button>
        </DialogActions>
      </Dialog>

      {/* Delete Confirmation Dialog */}
      <Dialog
        open={showDeleteDialog}
        onClose={() => setShowDeleteDialog(false)}
        aria-labelledby="delete-dialog-title"
        aria-describedby="delete-dialog-description"
      >
        <DialogTitle id="delete-dialog-title">
          Delete Training Job?
        </DialogTitle>
        <DialogContent>
          <DialogContentText id="delete-dialog-description">
            Are you sure you want to delete this training job? This will permanently delete:
            <br />• The training job record from the database
            <br />• All trained model files from disk
            <br />• All training artifacts (logs, metrics, checkpoints)
            <br />
            <br />This action cannot be undone.
          </DialogContentText>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setShowDeleteDialog(false)} color="primary">
            Cancel
          </Button>
          <Button onClick={handleDeleteConfirm} color="error" variant="contained" autoFocus>
            Delete
          </Button>
        </DialogActions>
      </Dialog>
    </>
  );
};

export default TrainingActionButtons;

