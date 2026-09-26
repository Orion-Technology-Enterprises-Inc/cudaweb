'use client';

import {
  Box,
  TextField,
  IconButton
} from '@mui/material';
import { useTheme } from '@mui/material/styles';
import SearchIcon from '@mui/icons-material/Search';
import ClearIcon from '@mui/icons-material/Clear';
import * as styles from '../styles/fileManagementStyles';

export default function SearchFilterBar({
  searchTerm,
  onSearchChange
}) {
  const theme = useTheme();

  return (
    <Box sx={{ ...styles.getToolbarStyles(theme), borderTop: `1px solid ${theme.palette.divider}` }}>
      <TextField
        placeholder="Search files..."
        value={searchTerm}
        onChange={(e) => onSearchChange(e.target.value)}
        size="small"
        sx={{ flex: 1, maxWidth: 400 }}
        InputProps={{
          startAdornment: <SearchIcon sx={{ mr: 1, color: 'text.secondary' }} />,
          endAdornment: searchTerm && (
            <IconButton
              size="small"
              onClick={() => onSearchChange('')}
              sx={{ mr: -1 }}
            >
              <ClearIcon fontSize="small" />
            </IconButton>
          )
        }}
      />
    </Box>
  );
}

