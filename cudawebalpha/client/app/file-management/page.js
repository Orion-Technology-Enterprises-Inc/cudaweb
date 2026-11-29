'use client';

import * as styles from '@/app/projects/[projectId]/file-management/styles/fileManagementStyles';

import { Alert, Container } from '@mui/material';
import { toast } from 'sonner';

import FileManagerLayout from '@/app/projects/[projectId]/file-management/components/FileManagerLayout';
import useFileManagement from '@/app/projects/[projectId]/file-management/hooks/useFileManagement';
import { useTheme } from '@mui/material/styles';
import PageHeader from '@/components/common/PageHeader';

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

  const handleUpload = async uploadedFiles => {
    try {
      await handleFileUpload(uploadedFiles);
      toast.success('Files uploaded');
    } catch (err) {
      toast.error(err.message || 'Failed to upload files');
    }
  };

  return (
    <Container maxWidth={false} sx={styles.getFileManagerContainerStyles(theme)}>
      <PageHeader description="Upload, download, and manage your files" sx={{ mb: 2 }} />

      {error && error !== 'Internal server error' && (
        <Alert severity="error" sx={{ mb: 2 }}>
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

    </Container>
  );
}




