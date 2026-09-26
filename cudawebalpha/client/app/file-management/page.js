'use client';

import * as styles from '@/app/projects/[projectId]/file-management/styles/fileManagementStyles';

import { Alert, Box, Container, Snackbar, Typography } from '@mui/material';

import FileManagerLayout from '@/app/projects/[projectId]/file-management/components/FileManagerLayout';
import useFileManagement from '@/app/projects/[projectId]/file-management/hooks/useFileManagement';
import { useState } from 'react';
import { useTheme } from '@mui/material/styles';

export default function FileManagementPage() {
  const theme = useTheme();
  const {
    files,
    folders,
    selectedFolderId,
    setSelectedFolderId,
    selectedFiles,
    setSelectedFiles,
    searchTerm,
    setSearchTerm,
    handleFileUpload,
    handleFileDelete,
    handleFileDownload,
    loading,
    error
  } = useFileManagement();

  const [snackbar, setSnackbar] = useState({ open: false, message: '', severity: 'success' });

  const handleUpload = async uploadedFiles => {
    try {
      await handleFileUpload(uploadedFiles);
      setSnackbar({ open: true, message: 'Files uploaded successfully', severity: 'success' });
    } catch (err) {
      setSnackbar({ open: true, message: err.message || 'Failed to upload files', severity: 'error' });
    }
  };

  return (
    <Container maxWidth={false} sx={styles.getFileManagerContainerStyles(theme)}>
      <Box sx={{ mb: 2 }}>
        <Typography variant="h4" fontWeight={700} sx={{ mb: 1 }}>
          File Management
        </Typography>
        <Typography variant="body2" color="text.secondary">
          Upload, download, and manage your files
        </Typography>
      </Box>

      {error && error !== 'Internal server error' && (
        <Alert severity="error" sx={{ mb: 2 }} onClose={() => {}}>
          {error}
        </Alert>
      )}

      <FileManagerLayout
        files={files}
        folders={folders}
        selectedFolderId={selectedFolderId}
        onFolderSelect={setSelectedFolderId}
        selectedFiles={selectedFiles}
        onFileSelect={(fileId, isSelected) => {
          if (isSelected) {
            setSelectedFiles([...selectedFiles, fileId]);
          } else {
            setSelectedFiles(selectedFiles.filter(id => id !== fileId));
          }
        }}
        searchTerm={searchTerm}
        onSearchChange={setSearchTerm}
        onFileUpload={handleUpload}
        onFileDownload={handleFileDownload}
        onFileDelete={handleFileDelete}
        loading={loading}
      />

      <Snackbar
        open={snackbar.open}
        autoHideDuration={6000}
        onClose={() => setSnackbar({ ...snackbar, open: false })}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}>
        <Alert
          onClose={() => setSnackbar({ ...snackbar, open: false })}
          severity={snackbar.severity}
          sx={{ width: '100%' }}>
          {snackbar.message}
        </Alert>
      </Snackbar>
    </Container>
  );
}




