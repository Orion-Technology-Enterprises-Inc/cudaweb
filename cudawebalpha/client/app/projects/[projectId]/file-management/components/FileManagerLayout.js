'use client';

import * as styles from '../styles/fileManagementStyles';

import { Box, useMediaQuery } from '@mui/material';

import FileActionsToolbar from './FileActionsToolbar';
import FileList from './FileList';
import FolderTree from './FolderTree';
import SearchFilterBar from './SearchFilterBar';
import { useState } from 'react';
import { useTheme } from '@mui/material/styles';

export default function FileManagerLayout({
  files,
  folders,
  selectedFolderId,
  onFolderSelect,
  selectedFiles,
  onFileSelect,
  searchTerm,
  onSearchChange,
  onFileUpload,
  onFileDownload,
  onFileDelete,
  loading
}) {
  const theme = useTheme();
  const isMobile = useMediaQuery(theme.breakpoints.down('md'));
  const [showSidebar, setShowSidebar] = useState(!isMobile);

  return (
    <Box sx={styles.getFileManagerLayoutStyles(theme)}>
      {(!isMobile || showSidebar) && (
        <FolderTree folders={folders} selectedFolderId={selectedFolderId} onFolderSelect={onFolderSelect} />
      )}
      <Box sx={styles.getFileListContainerStyles(theme)}>
        <FileActionsToolbar onUpload={onFileUpload} />
        <SearchFilterBar searchTerm={searchTerm} onSearchChange={onSearchChange} />
        <FileList
          files={files}
          selectedFiles={selectedFiles}
          onFileSelect={onFileSelect}
          onFileDownload={onFileDownload}
          onFileDelete={onFileDelete}
          loading={loading}
        />
      </Box>
    </Box>
  );
}

