'use client';

import {
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Paper,
  Typography,
  Box,
  IconButton,
  Chip,
  Tooltip
} from '@mui/material';
import { useTheme, alpha } from '@mui/material/styles';
import { useTranslation } from 'react-i18next';
import RefreshIcon from '@mui/icons-material/Refresh';
import * as styles from '../styles/dashboardStyles';

export default function SharedFilesTable({ files, onRefresh, loading }) {
  const theme = useTheme();
  const { t } = useTranslation();

  const formatFileSize = (sizeInGB) => {
    if (sizeInGB >= 1) {
      return `${sizeInGB.toFixed(1)} GB`;
    } else {
      return `${(sizeInGB * 1024).toFixed(1)} MB`;
    }
  };

  const formatSpeed = (speedInMB) => {
    if (speedInMB >= 1) {
      return `${speedInMB.toFixed(1)} MB/s`;
    } else {
      return `${(speedInMB * 1024).toFixed(0)} KB/s`;
    }
  };

  const truncateHash = (hash) => {
    if (hash.length <= 20) return hash;
    return `${hash.substring(0, 10)}...${hash.substring(hash.length - 10)}`;
  };

  return (
    <Box>
      <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', mb: 2 }}>
        <Typography variant="h6" fontWeight={600}>
          {t('dashboard.sharedFiles.title')}
        </Typography>
        <Tooltip title={t('dashboard.sharedFiles.refresh')}>
          <IconButton
            onClick={onRefresh}
            disabled={loading}
            sx={{
              bgcolor: theme.palette.mode === 'dark'
                ? alpha(theme.palette.background.paper, 0.5)
                : alpha(theme.palette.background.paper, 0.8),
              '&:hover': {
                bgcolor: theme.palette.mode === 'dark'
                  ? alpha(theme.palette.background.paper, 0.7)
                  : alpha(theme.palette.background.paper, 1)
              }
            }}
          >
            <RefreshIcon />
          </IconButton>
        </Tooltip>
      </Box>
      <TableContainer component={Paper} sx={styles.getTableContainerStyles(theme)}>
        <Table>
          <TableHead sx={styles.getTableHeaderStyles(theme)}>
            <TableRow>
              <TableCell>{t('dashboard.sharedFiles.fileName')}</TableCell>
              <TableCell>{t('dashboard.sharedFiles.fileHash')}</TableCell>
              <TableCell align="center">{t('dashboard.sharedFiles.peers')}</TableCell>
              <TableCell align="center">{t('dashboard.sharedFiles.upSpeed')}</TableCell>
              <TableCell align="center">{t('dashboard.sharedFiles.size')}</TableCell>
              <TableCell align="center">{t('dashboard.sharedFiles.status')}</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {files.map((file) => (
              <TableRow
                key={file.id}
                sx={{
                  '&:hover': {
                    bgcolor: theme.palette.mode === 'dark'
                      ? alpha(theme.palette.background.paper, 0.3)
                      : alpha(theme.palette.background.paper, 0.5)
                  }
                }}
              >
                <TableCell>
                  <Typography variant="body2" fontWeight={500}>
                    {file.fileName}
                  </Typography>
                </TableCell>
                <TableCell>
                  <Tooltip title={file.fileHash} placement="top">
                    <Typography
                      variant="body2"
                      sx={{
                        fontFamily: '"JetBrains Mono", monospace',
                        fontSize: '0.75rem',
                        color: 'text.secondary',
                        cursor: 'help'
                      }}
                    >
                      {truncateHash(file.fileHash)}
                    </Typography>
                  </Tooltip>
                </TableCell>
                <TableCell align="center">
                  <Typography variant="body2">{file.peers}</Typography>
                </TableCell>
                <TableCell align="center">
                  <Typography variant="body2" fontWeight={500}>
                    {formatSpeed(file.upSpeed)}
                  </Typography>
                </TableCell>
                <TableCell align="center">
                  <Typography variant="body2" fontWeight={500}>
                    {formatFileSize(file.size)}
                  </Typography>
                </TableCell>
                <TableCell align="center">
                  <Chip
                    label={file.status}
                    size="small"
                    sx={{
                      bgcolor: theme.palette.mode === 'dark'
                        ? alpha(theme.palette.success.main, 0.2)
                        : alpha(theme.palette.success.main, 0.1),
                      color: theme.palette.success.main,
                      fontWeight: 600,
                      fontSize: '0.75rem'
                    }}
                  />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableContainer>
    </Box>
  );
}




