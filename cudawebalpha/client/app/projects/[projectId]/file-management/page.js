'use client';

import { useState } from 'react';
import { Container } from '@mui/material';
import { useTheme } from '@mui/material/styles';
import FileManagerLayout from './components/FileManagerLayout';
import useFileManagement from './hooks/useFileManagement';
import * as styles from './styles/fileManagementStyles';
import PageHeader from '@/components/common/PageHeader';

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
      <PageHeader description="Files shared by admin to the organization" sx={{ mb: 2 }} />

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

