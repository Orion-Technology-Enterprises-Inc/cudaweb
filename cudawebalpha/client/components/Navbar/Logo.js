'use client';

import * as sidebarStyles from '../Sidebar/styles';
import * as styles from './styles';

import { Box, Tooltip, Typography } from '@mui/material';

import HomeIcon from '@mui/icons-material/Home';
import Link from 'next/link';
import React from 'react';
import { useTranslation } from 'react-i18next';

/**
 * Logo 组件
 * 显示应用 Logo 和标题，支持点击跳转到首页
 * @param {Object} props
 * @param {Object} props.theme - MUI theme object
 * @param {string} props.variant - 'navbar' | 'sidebar' - 组件变体
 * @param {boolean} props.expanded - 侧边栏是否展开（仅用于 sidebar 变体）
 */
export default function Logo({ theme, variant = 'navbar', expanded = true }) {
  const { t } = useTranslation();

  // Sidebar 变体
  if (variant === 'sidebar') {
    return (
      <Box
        component={Link}
        href="/"
        sx={{
          textDecoration: 'none',
          ...sidebarStyles.getHomeButtonStyles(theme, expanded)
        }}
        aria-label={t('common.goHome', 'Go to Home')}>
        <Box sx={sidebarStyles.homeButtonContentStyles(expanded)}>
          {/* <HomeIcon sx={sidebarStyles.homeButtonIconStyles(theme)} /> */}
          <Typography sx={sidebarStyles.getHomeButtonTextStyles(theme, expanded)}>cudaweb</Typography>
        </Box>
      </Box>
    );
  }

  // Navbar 变体（默认）
  return (
    <Tooltip title={t('common.goHome', 'Go to Home')} placement="bottom">
      <Box
        component="a"
        href="/"
        role="link"
        aria-label={t('common.goToHomePage', 'Go to home page')}
        tabIndex={0}
        sx={styles.getLogoLinkStyles(theme)}
        onClick={e => {
          e.preventDefault();
          window.location.href = '/';
        }}
        onKeyDown={e => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            window.location.href = '/';
          }
        }}>
        <Typography variant="h6" sx={styles.getLogoTextStyles(theme)}>
          cudaweb
        </Typography>
      </Box>
    </Tooltip>
  );
}
