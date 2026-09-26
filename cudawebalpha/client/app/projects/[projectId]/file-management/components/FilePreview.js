'use client';

import {
  Box,
  Button,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  Typography,
  alpha
} from '@mui/material';
import { formatFileSize, getFileColor, getFileIcon } from '../data/fileTypes';

import CloseIcon from '@mui/icons-material/Close';
import DeleteIcon from '@mui/icons-material/Delete';
import { useTheme } from '@mui/material/styles';

export default function FilePreview({ open, file, onClose, onDelete }) {
  const theme = useTheme();

  if (!file) return null;

  const renderPreview = () => {
    if (file.type === 'image' && file.thumbnail) {
      return (
        <Box sx={{ textAlign: 'center', p: 2 }}>
          <img
            src={file.thumbnail}
            alt={file.name}
            style={{
              maxWidth: '100%',
              maxHeight: '400px',
              borderRadius: 8
            }}
          />
        </Box>
      );
    }

    if (file.type === 'text' || file.type === 'markdown' || file.type === 'json') {
      return (
        <Box
          sx={{
            p: 2,
            bgcolor: theme.palette.mode === 'dark' ? '#1e1e1e' : '#f5f5f5',
            borderRadius: 1,
            fontFamily: '"JetBrains Mono", monospace',
            fontSize: '0.875rem',
            maxHeight: 400,
            overflow: 'auto'
          }}
        >
          <Typography variant="body2" component="pre" sx={{ whiteSpace: 'pre-wrap', m: 0 }}>
            {file.description || 'File preview not available'}
          </Typography>
        </Box>
      );
    }

    return (
      <Box sx={{ textAlign: 'center', p: 4 }}>
        <Typography variant="h2" sx={{ mb: 2 }}>
          {getFileIcon(file.name)}
        </Typography>
        <Typography variant="body1" color="text.secondary">
          Preview not available for this file type
        </Typography>
      </Box>
    );
  };

  return (
    <Dialog open={open} onClose={onClose} maxWidth="md" fullWidth>
      <DialogTitle>
        <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
            <Typography variant="h6">{file.name}</Typography>
            <Chip
              label={file.type}
              size="small"
              sx={{
                bgcolor: alpha(getFileColor(file.name), 0.2),
                color: getFileColor(file.name)
              }}
            />
          </Box>
          <IconButton onClick={onClose} size="small">
            <CloseIcon />
          </IconButton>
        </Box>
      </DialogTitle>
      <DialogContent>
        {renderPreview()}
        <Box sx={{ mt: 3, pt: 2, borderTop: `1px solid ${theme.palette.divider}` }}>
          <Typography variant="subtitle2" gutterBottom>
            File Information
          </Typography>
          <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
            <Box sx={{ display: 'flex', justifyContent: 'space-between' }}>
              <Typography variant="body2" color="text.secondary">Size:</Typography>
              <Typography variant="body2">{formatFileSize(file.size)}</Typography>
            </Box>
            <Box sx={{ display: 'flex', justifyContent: 'space-between' }}>
              <Typography variant="body2" color="text.secondary">Created:</Typography>
              <Typography variant="body2">
                {file.createdDate.toLocaleDateString()}
              </Typography>
            </Box>
            <Box sx={{ display: 'flex', justifyContent: 'space-between' }}>
              <Typography variant="body2" color="text.secondary">Modified:</Typography>
              <Typography variant="body2">
                {file.modifiedDate.toLocaleDateString()}
              </Typography>
            </Box>
            <Box sx={{ display: 'flex', justifyContent: 'space-between' }}>
              <Typography variant="body2" color="text.secondary">Location:</Typography>
              <Typography variant="body2">{file.folderPath || '/'}</Typography>
            </Box>
          </Box>
        </Box>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Close</Button>
        <Button
          startIcon={<DeleteIcon />}
          onClick={() => {
            onDelete(file.id);
            onClose();
          }}
          variant="outlined"
          color="error"
        >
          Delete
        </Button>
      </DialogActions>
    </Dialog>
  );
}

