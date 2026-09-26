/**
 * File Management styles
 */

import { alpha } from '@mui/material/styles';

export const getFileManagerContainerStyles = (theme) => ({
  py: 3,
  px: { xs: 2, sm: 3, md: 4 },
  maxWidth: '100%',
  height: 'calc(100vh - 64px)',
  display: 'flex',
  flexDirection: 'column'
});

export const getFileManagerLayoutStyles = (theme) => ({
  display: 'flex',
  flex: 1,
  gap: 2,
  overflow: 'hidden',
  mt: 2
});

export const getFolderTreeStyles = (theme) => ({
  width: { xs: '100%', md: 280 },
  minWidth: 280,
  bgcolor: theme.palette.mode === 'dark'
    ? alpha(theme.palette.background.paper, 0.5)
    : alpha(theme.palette.background.paper, 0.8),
  borderRadius: 2,
  p: 2,
  overflowY: 'auto',
  border: `1px solid ${theme.palette.divider}`,
  '&::-webkit-scrollbar': {
    width: 8
  },
  '&::-webkit-scrollbar-track': {
    background: 'transparent'
  },
  '&::-webkit-scrollbar-thumb': {
    background: theme.palette.mode === 'dark' ? '#4B5563' : '#9CA3AF',
    borderRadius: 4
  }
});

export const getFileListContainerStyles = (theme) => ({
  flex: 1,
  display: 'flex',
  flexDirection: 'column',
  overflow: 'hidden',
  bgcolor: theme.palette.mode === 'dark'
    ? alpha(theme.palette.background.paper, 0.5)
    : alpha(theme.palette.background.paper, 0.8),
  borderRadius: 2,
  border: `1px solid ${theme.palette.divider}`
});

export const getFileCardStyles = (theme, selected) => ({
  p: 2,
  borderRadius: 2,
  border: `2px solid ${selected
    ? theme.palette.primary.main
    : theme.palette.divider}`,
  bgcolor: selected
    ? theme.palette.mode === 'dark'
      ? alpha(theme.palette.primary.main, 0.2)
      : alpha(theme.palette.primary.main, 0.1)
    : 'transparent',
  transition: 'all 0.2s ease',
  cursor: 'pointer',
  position: 'relative',
  '&:hover': {
    transform: 'translateY(-4px)',
    boxShadow: theme.palette.mode === 'dark'
      ? '0 8px 16px rgba(0, 0, 0, 0.3)'
      : '0 8px 16px rgba(0, 0, 0, 0.1)',
    borderColor: theme.palette.primary.main
  }
});

export const getFileGridStyles = (theme) => ({
  display: 'grid',
  gridTemplateColumns: {
    xs: 'repeat(1, 1fr)',
    sm: 'repeat(2, 1fr)',
    md: 'repeat(3, 1fr)',
    lg: 'repeat(4, 1fr)',
    xl: 'repeat(5, 1fr)'
  },
  gap: 2,
  p: 2,
  overflowY: 'auto',
  flex: 1
});

export const getFileListTableStyles = (theme) => ({
  flex: 1,
  overflowY: 'auto',
  '& .MuiTableCell-root': {
    borderBottom: `1px solid ${theme.palette.divider}`
  },
  '& .MuiTableRow-root:hover': {
    bgcolor: theme.palette.mode === 'dark'
      ? alpha(theme.palette.background.paper, 0.3)
      : alpha(theme.palette.background.paper, 0.5)
  }
});

export const getUploadAreaStyles = (theme, isDragging) => ({
  border: `2px dashed ${isDragging
    ? theme.palette.primary.main
    : theme.palette.divider}`,
  borderRadius: 2,
  p: 4,
  textAlign: 'center',
  bgcolor: isDragging
    ? theme.palette.mode === 'dark'
      ? alpha(theme.palette.primary.main, 0.1)
      : alpha(theme.palette.primary.main, 0.05)
    : 'transparent',
  transition: 'all 0.3s ease',
  cursor: 'pointer',
  '&:hover': {
    borderColor: theme.palette.primary.main,
    bgcolor: theme.palette.mode === 'dark'
      ? alpha(theme.palette.primary.main, 0.1)
      : alpha(theme.palette.primary.main, 0.05)
  }
});

export const getToolbarStyles = (theme) => ({
  p: 2,
  borderBottom: `1px solid ${theme.palette.divider}`,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 2,
  flexWrap: 'wrap'
});

export const getFolderItemStyles = (theme, isActive) => ({
  px: 1.5,
  py: 1,
  borderRadius: 1,
  mb: 0.5,
  cursor: 'pointer',
  display: 'flex',
  alignItems: 'center',
  gap: 1,
  bgcolor: isActive
    ? theme.palette.mode === 'dark'
      ? alpha(theme.palette.primary.main, 0.2)
      : alpha(theme.palette.primary.main, 0.1)
    : 'transparent',
  '&:hover': {
    bgcolor: theme.palette.mode === 'dark'
      ? 'rgba(255, 255, 255, 0.05)'
      : 'rgba(0, 0, 0, 0.04)'
  },
  transition: 'background-color 0.2s ease'
});

