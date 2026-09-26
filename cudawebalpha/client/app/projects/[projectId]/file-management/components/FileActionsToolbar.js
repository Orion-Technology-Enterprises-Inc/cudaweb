'use client';

import {
  Box,
  Typography,
  Button,
  IconButton,
  Tooltip
} from '@mui/material';
import UploadIcon from '@mui/icons-material/Upload';
import { useTheme } from '@mui/material/styles';
import * as styles from '../styles/fileManagementStyles';
import { useRef } from 'react';

export default function FileActionsToolbar({ onUpload }) {
  const theme = useTheme();
  const fileInputRef = useRef(null);

  const handleUploadClick = () => {
    fileInputRef.current?.click();
  };

  const handleFileChange = (e) => {
    const files = Array.from(e.target.files || []);
    if (files.length > 0 && onUpload) {
      onUpload(files);
    }
    // Reset input so same file can be selected again
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  return (
    <Box sx={styles.getToolbarStyles(theme)}>
      <Typography variant="body2" color="text.secondary" sx={{ flex: 1 }}>
        Files shared by organization admin
      </Typography>
      <Tooltip title="Upload files" arrow>
        <Button
          variant="contained"
          color="primary"
          startIcon={<UploadIcon />}
          onClick={handleUploadClick}
          size="small"
          sx={{
            textTransform: 'none',
            fontWeight: 500
          }}
        >
          Upload
        </Button>
      </Tooltip>
      <input
        ref={fileInputRef}
        type="file"
        multiple
        style={{ display: 'none' }}
        onChange={handleFileChange}
      />
    </Box>
  );
}
