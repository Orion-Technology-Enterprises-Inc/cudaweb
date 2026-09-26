'use client';

import * as styles from '../styles/fileManagementStyles';

import { Box, Typography } from '@mui/material';

import FolderIcon from '@mui/icons-material/Folder';
import { useTheme } from '@mui/material/styles';

export default function FolderTree({
  folders,
  selectedFolderId,
  onFolderSelect
}) {
  const theme = useTheme();

  return (
    <Box sx={styles.getFolderTreeStyles(theme)}>
      <Typography variant="h6" fontWeight={600} sx={{ mb: 2 }}>
        Shared Folders
      </Typography>
      <Box
        sx={styles.getFolderItemStyles(theme, selectedFolderId === null)}
        onClick={() => onFolderSelect(null)}
      >
        <FolderIcon fontSize="small" sx={{ mr: 1 }} />
        <Typography variant="body2" sx={{ flex: 1 }}>
          All Files
        </Typography>
      </Box>
      {folders.map(folder => (
        <Box
          key={folder.id}
          sx={styles.getFolderItemStyles(theme, selectedFolderId === folder.id)}
          onClick={() => onFolderSelect(folder.id)}
        >
          <FolderIcon fontSize="small" sx={{ mr: 1 }} />
          <Typography variant="body2" sx={{ flex: 1 }}>
            {folder.name}
          </Typography>
          <Typography variant="caption" color="text.secondary">
            ({folder.fileCount})
          </Typography>
        </Box>
      ))}
    </Box>
  );
}

