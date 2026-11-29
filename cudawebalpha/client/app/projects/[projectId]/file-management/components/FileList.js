'use client';

import {
  Box,
  Checkbox,
  CircularProgress,
  IconButton,
  Paper,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Tooltip,
  Typography
} from '@mui/material';
import { formatFileSize, getFileIcon } from '../data/fileTypes';

import DeleteIcon from '@mui/icons-material/Delete';
import DownloadIcon from '@mui/icons-material/Download';
import { useState } from 'react';
import { useTheme } from '@mui/material/styles';
import { confirmAction } from '@/components/common/ConfirmDialogHost';
import { toast } from 'sonner';

export default function FileList({ files, selectedFiles, onFileSelect, onFileDownload, onFileDelete, loading }) {
  const theme = useTheme();
  const [deletingId, setDeletingId] = useState(null);
  const [downloadingId, setDownloadingId] = useState(null);

  const isSelected = fileId => selectedFiles.includes(fileId);

  const handleDownload = async (e, file) => {
    e.stopPropagation();
    if (onFileDownload) {
      try {
        setDownloadingId(file.id);
        await onFileDownload(file.file_id || file.id, file.name);
      } catch (error) {
        console.error('Download error:', error);
      } finally {
        setDownloadingId(null);
      }
    }
  };

  const handleDelete = async (e, file) => {
    e.stopPropagation();
    if (onFileDelete && (await confirmAction(`Are you sure you want to delete "${file.name}"?`, { title: 'Delete?', destructive: true }))) {
      try {
        setDeletingId(file.id);
        await onFileDelete(file.file_id || file.id);
      } catch (error) {
        console.error('Delete error:', error);
        toast.error(error.message || 'Failed to delete file');
      } finally {
        setDeletingId(null);
      }
    }
  };

  return (
    <TableContainer component={Paper} sx={{ flex: 1, overflow: 'auto' }}>
      <Table stickyHeader>
        <TableHead>
          <TableRow>
            <TableCell padding="checkbox" width={50}>
              <Checkbox
                indeterminate={selectedFiles.length > 0 && selectedFiles.length < files.length}
                checked={files.length > 0 && selectedFiles.length === files.length}
                onChange={e => {
                  files.forEach(file => {
                    onFileSelect(file.id, e.target.checked);
                  });
                }}
              />
            </TableCell>
            <TableCell>Name</TableCell>
            <TableCell>Type</TableCell>
            <TableCell align="right">Size</TableCell>
            <TableCell>Modified</TableCell>
            <TableCell align="center" width={80}>
              Actions
            </TableCell>
          </TableRow>
        </TableHead>
        <TableBody>
          {files.map(file => (
            <TableRow
              key={file.id}
              hover
              selected={isSelected(file.id)}
              onClick={() => onFileSelect(file.id, !isSelected(file.id))}
              sx={{ cursor: 'pointer' }}>
              <TableCell padding="checkbox">
                <Checkbox
                  checked={isSelected(file.id)}
                  onClick={e => {
                    e.stopPropagation();
                    onFileSelect(file.id, !isSelected(file.id));
                  }}
                />
              </TableCell>
              <TableCell>
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                  <Typography variant="body2">{getFileIcon(file.name)}</Typography>
                  <Typography variant="body2" fontWeight={500}>
                    {file.name}
                  </Typography>
                </Box>
              </TableCell>
              <TableCell>
                <Typography variant="body2" color="text.secondary">
                  {file.type}
                </Typography>
              </TableCell>
              <TableCell align="right">
                <Typography variant="body2">{formatFileSize(file.size)}</Typography>
              </TableCell>
              <TableCell>
                <Typography variant="body2" color="text.secondary">
                  {file.modifiedDate.toLocaleDateString()}
                </Typography>
              </TableCell>
              <TableCell align="center" onClick={e => e.stopPropagation()}>
                <Box sx={{ display: 'flex', gap: 0.5, justifyContent: 'center' }}>
                  <Tooltip title="Download" arrow>
                    <IconButton
                      size="small"
                      onClick={e => handleDownload(e, file)}
                      disabled={downloadingId === file.id || deletingId === file.id}
                      sx={{
                        color: 'text.secondary',
                        '&:hover': {
                          color: 'primary.main',
                          bgcolor: theme.palette.mode === 'dark' ? 'rgba(255, 255, 255, 0.08)' : 'rgba(0, 0, 0, 0.04)'
                        }
                      }}>
                      {downloadingId === file.id ? <CircularProgress size={16} /> : <DownloadIcon fontSize="small" />}
                    </IconButton>
                  </Tooltip>
                  {onFileDelete && (
                    <Tooltip title="Delete" arrow>
                      <IconButton
                        size="small"
                        onClick={e => handleDelete(e, file)}
                        disabled={downloadingId === file.id || deletingId === file.id}
                        sx={{
                          color: 'text.secondary',
                          '&:hover': {
                            color: 'error.main',
                            bgcolor: theme.palette.mode === 'dark' ? 'rgba(255, 255, 255, 0.08)' : 'rgba(0, 0, 0, 0.04)'
                          }
                        }}>
                        {deletingId === file.id ? <CircularProgress size={16} /> : <DeleteIcon fontSize="small" />}
                      </IconButton>
                    </Tooltip>
                  )}
                </Box>
              </TableCell>
            </TableRow>
          ))}
          {files.length === 0 && !loading && (
            <TableRow>
              <TableCell colSpan={6} align="center" sx={{ py: 8 }}>
                <Typography variant="h6" color="text.secondary">
                  No files found
                </Typography>
              </TableCell>
            </TableRow>
          )}
          {loading && files.length === 0 && (
            <TableRow>
              <TableCell colSpan={6} align="center" sx={{ py: 8 }}>
                <CircularProgress />
              </TableCell>
            </TableRow>
          )}
        </TableBody>
      </Table>
    </TableContainer>
  );
}
