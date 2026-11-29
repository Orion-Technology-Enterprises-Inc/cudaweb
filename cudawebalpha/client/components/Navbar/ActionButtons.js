'use client';

import * as styles from './styles';

import { Avatar, Box, Divider, IconButton, ListItemIcon, ListItemText, Menu, MenuItem, Tooltip, Typography } from '@mui/material';
import React, { useState } from 'react';

import AccountCircleIcon from '@mui/icons-material/AccountCircle';
import DarkModeOutlinedIcon from '@mui/icons-material/DarkModeOutlined';
import DownloadIndicator from '../DownloadIndicator';
import LightModeOutlinedIcon from '@mui/icons-material/LightModeOutlined';
import LogoutIcon from '@mui/icons-material/Logout';
import ModelSelect from '../ModelSelect';
import SystemStats from './SystemStats';
import TaskIcon from '../TaskIcon';
import TrainingIndicator from '../TrainingIndicator';
import UpdateChecker from '../UpdateChecker';
import { useAuth } from '@/hooks/useAuth';
import { useRouter } from 'next/navigation';
import { useTheme } from 'next-themes';
import { useTranslation } from 'react-i18next';

/**
 * Right side of the top bar: live status (system, downloads, training), then
 * a single account menu holding profile, appearance and sign-out.
 */
export default function ActionButtons({ theme, isProjectDetail, currentProject }) {
  const { t } = useTranslation();
  const { user, logout } = useAuth();
  const router = useRouter();
  const { resolvedTheme, setTheme } = useTheme();
  const [menuAnchor, setMenuAnchor] = useState(null);
  const isDark = resolvedTheme === 'dark';

  const closeMenu = () => setMenuAnchor(null);

  const handleProfile = () => {
    closeMenu();
    router.push('/profile');
  };

  const handleToggleTheme = () => {
    setTheme(isDark ? 'light' : 'dark');
  };

  const handleLogout = async () => {
    closeMenu();
    await logout();
    router.push('/auth/login');
  };

  return (
    <Box sx={styles.actionAreaStyles}>
      {isProjectDetail && <ModelSelect projectId={currentProject} />}
      {isProjectDetail && <TaskIcon theme={theme} projectId={currentProject} />}

      <SystemStats theme={theme} />
      <DownloadIndicator theme={theme} />
      <TrainingIndicator theme={theme} />

      <Box sx={{ display: { xs: 'none', xl: 'flex' } }}>
        <UpdateChecker />
      </Box>

      {user && (
        <>
          <Tooltip title={t('common.account', 'Account')}>
            <IconButton
              onClick={e => setMenuAnchor(e.currentTarget)}
              size="small"
              aria-label={t('common.account', 'Account')}
              aria-controls={menuAnchor ? 'account-menu' : undefined}
              aria-haspopup="true"
              aria-expanded={Boolean(menuAnchor)}
              sx={{ ml: 0.5 }}>
              <Avatar
                sx={{
                  width: 30,
                  height: 30,
                  bgcolor: 'primary.main',
                  color: 'primary.contrastText',
                  fontSize: '0.8rem',
                  fontWeight: 700
                }}>
                {(user.name || user.email || 'U').slice(0, 1).toUpperCase()}
              </Avatar>
            </IconButton>
          </Tooltip>
          <Menu
            id="account-menu"
            anchorEl={menuAnchor}
            open={Boolean(menuAnchor)}
            onClose={closeMenu}
            anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
            transformOrigin={{ vertical: 'top', horizontal: 'right' }}
            PaperProps={{ sx: { ...styles.getMenuPaperStyles(theme), width: 280 } }}
            MenuListProps={{ sx: { ...styles.menuListStyles, pt: 0.75 } }}>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.25, px: 2, py: 1.5, minWidth: 0 }}>
              <Avatar
                sx={{
                  width: 38,
                  height: 38,
                  bgcolor: 'primary.main',
                  color: 'primary.contrastText',
                  fontSize: '0.9rem',
                  fontWeight: 700
                }}>
                {(user.name || user.email || 'U').slice(0, 1).toUpperCase()}
              </Avatar>
              <Box sx={{ minWidth: 0 }}>
                <Typography noWrap sx={{ fontSize: '0.9rem', fontWeight: 700 }}>
                  {user.name || user.email}
                </Typography>
                <Typography noWrap color="text.secondary" sx={{ fontSize: '0.72rem' }}>
                  {[user.roleLabel, user.email].filter(Boolean).join(' · ')}
                </Typography>
              </Box>
            </Box>
            <Divider sx={{ mb: 0.5 }} />
            <MenuItem onClick={handleProfile} sx={styles.getCompactMenuItemStyles(theme)}>
              <ListItemIcon sx={styles.getMenuIconContainerStyles(theme)}>
                <AccountCircleIcon fontSize="small" />
              </ListItemIcon>
              <ListItemText
                primary={t('common.profile', 'Profile and account')}
                primaryTypographyProps={{ fontSize: '0.86rem', fontWeight: 600 }}
              />
            </MenuItem>
            <MenuItem onClick={handleToggleTheme} sx={styles.getCompactMenuItemStyles(theme)}>
              <ListItemIcon sx={styles.getMenuIconContainerStyles(theme)}>
                {isDark ? <LightModeOutlinedIcon fontSize="small" /> : <DarkModeOutlinedIcon fontSize="small" />}
              </ListItemIcon>
              <ListItemText
                primary={isDark ? t('theme.switchToLight', 'Switch to light mode') : t('theme.switchToDark', 'Switch to dark mode')}
                primaryTypographyProps={{ fontSize: '0.86rem', fontWeight: 600 }}
              />
            </MenuItem>
            <Divider sx={{ my: 0.75 }} />
            <MenuItem onClick={handleLogout} sx={styles.getDestructiveMenuItemStyles(theme)}>
              <ListItemIcon sx={styles.getMenuIconContainerStyles(theme, false, true)}>
                <LogoutIcon fontSize="small" />
              </ListItemIcon>
              <ListItemText
                primary={t('common.logout', 'Log out')}
                primaryTypographyProps={{ fontSize: '0.86rem', fontWeight: 650 }}
              />
            </MenuItem>
          </Menu>
        </>
      )}
    </Box>
  );
}
