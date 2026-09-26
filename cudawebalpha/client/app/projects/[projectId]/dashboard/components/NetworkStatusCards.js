'use client';

import { Card, CardContent, Box, Typography, Chip, LinearProgress, Grid, alpha } from '@mui/material';
import { useTheme } from '@mui/material/styles';
import { useTranslation } from 'react-i18next';
import * as styles from '../styles/dashboardStyles';
import SecurityIcon from '@mui/icons-material/Security';
import CheckCircleIcon from '@mui/icons-material/CheckCircle';
import FavoriteIcon from '@mui/icons-material/Favorite';

export default function NetworkStatusCards({ networkStatus }) {
  const theme = useTheme();
  const { t } = useTranslation();

  const statusCards = [
    {
      label: t('dashboard.networkStatus.protocol'),
      value: networkStatus.protocol,
      icon: <SecurityIcon />,
      showBadge: false
    },
    {
      label: t('dashboard.networkStatus.networkStatus'),
      value: networkStatus.networkStatus,
      icon: <CheckCircleIcon />,
      showBadge: true
    },
    {
      label: t('dashboard.networkStatus.health'),
      value: `${networkStatus.health}%`,
      icon: <FavoriteIcon />,
      showBadge: false,
      showProgress: true,
      progressValue: networkStatus.health
    }
  ];

  return (
    <Grid container spacing={1.5}>
      {statusCards.map((card, index) => (
        <Grid item xs={12} sm={6} md={4} key={index}>
          <Card sx={styles.getNetworkStatusCardStyles(theme)}>
            <CardContent sx={{ p: '16px !important', '&:last-child': { pb: '16px' } }}>
              <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                  <Box
                    sx={{
                      p: 0.75,
                      borderRadius: 1, // 8px
                      bgcolor: theme.palette.mode === 'dark'
                        ? alpha(theme.palette.primary.main, 0.15)
                        : alpha(theme.palette.primary.main, 0.08),
                      color: theme.palette.primary.main,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      minWidth: 32,
                      height: 32
                    }}
                  >
                    {card.icon}
                  </Box>
                  <Typography variant="body2" color="text.secondary" fontWeight={500} fontSize="0.8125rem">
                    {card.label}
                  </Typography>
                </Box>
                <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  {card.showBadge ? (
                    <Chip
                      label={card.value}
                      size="small"
                      sx={styles.getStatusBadgeStyles(theme, card.value)}
                    />
                  ) : (
                    <Typography
                      variant="h6"
                      fontWeight={600}
                      color="text.primary"
                    >
                      {card.value}
                    </Typography>
                  )}
                </Box>
                {card.showProgress && (
                  <Box sx={styles.getHealthProgressStyles(theme, card.progressValue)}>
                    <LinearProgress
                      variant="determinate"
                      value={card.progressValue}
                      sx={{
                        height: '100%',
                        borderRadius: 4,
                        '& .MuiLinearProgress-bar': {
                          borderRadius: 4
                        }
                      }}
                    />
                  </Box>
                )}
              </Box>
            </CardContent>
          </Card>
        </Grid>
      ))}
    </Grid>
  );
}

