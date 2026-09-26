'use client';

import { useState } from 'react';
import { Container, Box, Typography } from '@mui/material';
import { useTheme } from '@mui/material/styles';
import FileManagerLayout from './components/FileManagerLayout';
import useFileManagement from './hooks/useFileManagement';
import * as styles from './styles/fileManagementStyles';

export default function FileManagementPage({ params }) {
  const theme = useTheme();
  const { projectId } = params;
  const {
    files,
    folders,
    selectedFolderId,
    setSelectedFolderId,
    selectedFiles,
    setSelectedFiles,
    searchTerm,
    setSearchTerm,
    handleFileUpload
  } = useFileManagement();




  return (
    <Container maxWidth={false} sx={styles.getFileManagerContainerStyles(theme)}>
      <Box sx={{ mb: 2 }}>
        <Typography variant="h4" fontWeight={700} sx={{ mb: 1 }}>
          Shared Files
        </Typography>
        <Typography variant="body2" color="text.secondary">
          Files shared by admin to the organization
        </Typography>
      </Box>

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
        onFileUpload={handleFileUpload}
      />
    </Container>
  );
}

