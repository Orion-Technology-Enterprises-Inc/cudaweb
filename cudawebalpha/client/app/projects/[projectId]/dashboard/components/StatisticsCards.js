'use client';

import { Card, CardContent, Box, Typography, Grid, alpha } from '@mui/material';
import { useTheme } from '@mui/material/styles';
import { useTranslation } from 'react-i18next';
import * as styles from '../styles/dashboardStyles';
import TrendingUpIcon from '@mui/icons-material/TrendingUp';
import TrendingDownIcon from '@mui/icons-material/TrendingDown';
import PeopleIcon from '@mui/icons-material/People';
import FolderIcon from '@mui/icons-material/Folder';

export default function StatisticsCards({ statistics }) {
  const theme = useTheme();
  const { t } = useTranslation();

  const statsCards = [
    {
      label: t('dashboard.statistics.activeUsers'),
      value: statistics.activeUsers.value,
      change: statistics.activeUsers.change,
      changeType: statistics.activeUsers.changeType,
      timeReference: statistics.activeUsers.timeReference,
      icon: <PeopleIcon />,
      color: 'primary'
    },
    {
      label: t('dashboard.statistics.availableFiles'),
      value: statistics.availableFiles.value,
      newFiles: statistics.availableFiles.newFiles,
      timeReference: statistics.availableFiles.timeReference,
      icon: <FolderIcon />,
      color: 'secondary'
    }
  ];

  return (
    <Grid container spacing={1.5}>
      {statsCards.map((card, index) => (
        <Grid item xs={12} sm={6} key={index}>
          <Card sx={styles.getStatisticsCardStyles(theme)}>
            <CardContent sx={{ p: '16px !important', '&:last-child': { pb: '16px' } }}>
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 1.5 }}>
                <Box
                  sx={{
                    p: 1,
                    borderRadius: 1, // 8px
                    bgcolor: theme.palette.mode === 'dark'
                      ? alpha(theme.palette[card.color].main, 0.15)
                      : alpha(theme.palette[card.color].main, 0.08),
                    color: theme.palette[card.color].main,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    minWidth: 36,
                    height: 36
                  }}
                >
                  {card.icon}
                </Box>
                <Box sx={{ flex: 1 }}>
                  <Typography variant="body2" color="text.secondary" fontWeight={500} sx={{ mb: 0.25 }} fontSize="0.8125rem">
                    {card.label}
                  </Typography>
                  <Typography
                    variant="h5"
                    fontWeight={600}
                    color="text.primary"
                  >
                    {card.value.toLocaleString()}
                  </Typography>
                </Box>
              </Box>
              {card.change !== undefined && (
                <Box sx={{ ...styles.getTrendIndicatorStyles(theme, card.changeType === 'increase'), mt: 0.5 }}>
                  {card.changeType === 'increase' ? (
                    <TrendingUpIcon fontSize="small" />
                  ) : (
                    <TrendingDownIcon fontSize="small" />
                  )}
                  <Typography variant="body2" fontWeight={600} fontSize="0.8125rem">
                    {card.change > 0 ? '+' : ''}{card.change}%
                  </Typography>
                  <Typography variant="body2" color="text.secondary" sx={{ ml: 0.5 }} fontSize="0.75rem">
                    {card.timeReference}
                  </Typography>
                </Box>
              )}
              {card.newFiles !== undefined && (
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mt: 0.5 }}>
                  <Typography variant="body2" color="text.secondary" fontSize="0.75rem">
                    {card.newFiles} {card.timeReference}
                  </Typography>
                </Box>
              )}
            </CardContent>
          </Card>
        </Grid>
      ))}
    </Grid>
  );
}

