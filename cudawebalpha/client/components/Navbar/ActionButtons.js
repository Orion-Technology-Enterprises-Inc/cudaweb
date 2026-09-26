'use client';

import * as styles from './styles';

import { Box, IconButton, Tooltip } from '@mui/material';

import DarkModeOutlinedIcon from '@mui/icons-material/DarkModeOutlined';
import DownloadIndicator from '../DownloadIndicator';
import GitHubIcon from '@mui/icons-material/GitHub';
import HelpOutlineIcon from '@mui/icons-material/HelpOutline';
import LanguageSwitcher from '../LanguageSwitcher';
import LightModeOutlinedIcon from '@mui/icons-material/LightModeOutlined';
import LogoutIcon from '@mui/icons-material/Logout';
import ModelSelect from '../ModelSelect';
import React from 'react';
import SystemStats from './SystemStats';
import TaskIcon from '../TaskIcon';
import TrainingIndicator from '../TrainingIndicator';
import UpdateChecker from '../UpdateChecker';
import { useAuth } from '@/hooks/useAuth';
import { useRouter } from 'next/navigation';
import { useTranslation } from 'react-i18next';

/**
 * ActionButtons 组件
 * 右侧操作区按钮：语言切换、主题切换、文档、GitHub、更新检查
 */
export default function ActionButtons({ theme, resolvedTheme, toggleTheme, isProjectDetail, currentProject }) {
  const { t, i18n } = useTranslation();
  const { user, logout } = useAuth();
  const router = useRouter();

  const handleLogout = () => {
    logout();
    router.push('/auth/login');
  };

  return (
    <Box sx={styles.actionAreaStyles}>
      {isProjectDetail && <ModelSelect projectId={currentProject} />}
      {isProjectDetail && <TaskIcon theme={theme} projectId={currentProject} />}

      {/* System Stats - CPU, RAM, VRAM */}
      <SystemStats theme={theme} />

      {/* Download Indicator - Shows active HF model downloads */}
      <DownloadIndicator theme={theme} />

      {/* Training Indicator - Always visible when IPC is available */}
      <TrainingIndicator theme={theme} />

      {/* Language Switcher - Always visible */}
      <LanguageSwitcher />

      {/* Theme Toggle - Always visible */}
      <Tooltip
        title={
          resolvedTheme === 'dark'
            ? t('theme.switchToLight', 'Switch to light mode')
            : t('theme.switchToDark', 'Switch to dark mode')
        }>
        <IconButton
          onClick={toggleTheme}
          size="medium"
          aria-label={
            resolvedTheme === 'dark'
              ? t('theme.switchToLight', 'Switch to light mode')
              : t('theme.switchToDark', 'Switch to dark mode')
          }
          sx={styles.getIconButtonStyles(theme)}>
          {resolvedTheme === 'dark' ? (
            <LightModeOutlinedIcon fontSize="small" />
          ) : (
            <DarkModeOutlinedIcon fontSize="small" />
          )}
        </IconButton>
      </Tooltip>

      {/* Logout Button - Only show when user is logged in */}
      {user && (
        <Tooltip title={t('common.logout', 'Logout')}>
          <IconButton
            onClick={handleLogout}
            size="medium"
            aria-label={t('common.logout', 'Logout')}
            sx={styles.getIconButtonStyles(theme)}>
            <LogoutIcon fontSize="small" />
          </IconButton>
        </Tooltip>
      )}

      {/* Documentation - Hide below xl */}
      <Tooltip title={t('documentation')}>
        <IconButton
          component="a"
          href={i18n.language === 'zh-CN' ? 'https://docs.alphaweb.com/' : 'https://docs.alphaweb.com/en'}
          target="_blank"
          rel="noopener noreferrer"
          size="medium"
          sx={styles.getIconButtonStyles(theme)}>
          <HelpOutlineIcon fontSize="small" />
        </IconButton>
      </Tooltip>

      {/* GitHub - Hide at larger tablet screens and below */}
      <Tooltip title={t('common.visitGitHub', 'View on GitHub')}>
        <IconButton
          component="a"
          href="https://github.com/ConardLi/cudaweb-client"
          target="_blank"
          rel="noopener noreferrer"
          size="medium"
          aria-label={t('common.visitGitHub', 'Open GitHub repository')}
          sx={styles.getIconButtonStyles(theme)}>
          <GitHubIcon fontSize="small" />
        </IconButton>
      </Tooltip>

      {/* Update Checker - Hide below xl */}
      <Box sx={{ display: { xs: 'none', xl: 'flex' } }}>
        <UpdateChecker />
      </Box>
    </Box>
  );
}
