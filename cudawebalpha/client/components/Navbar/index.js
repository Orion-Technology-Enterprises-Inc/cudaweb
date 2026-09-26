'use client';

// 样式
import * as styles from './styles';

import { AppBar, Box, IconButton, Toolbar, Tooltip, useMediaQuery, useTheme as useMuiTheme } from '@mui/material';
import React, { useState } from 'react';

import ActionButtons from './ActionButtons';
import ContextBar from './ContextBar';
// 子组件
import Logo from './Logo';
import MenuIcon from '@mui/icons-material/Menu';
import MobileDrawer from './MobileDrawer';
import { usePathname } from 'next/navigation';
import { useTheme } from 'next-themes';
import { useTranslation } from 'react-i18next';

export default function Navbar({ projects = [], currentProject }) {
  const { t, i18n } = useTranslation();
  const pathname = usePathname();
  const theme = useMuiTheme();
  const { resolvedTheme, setTheme } = useTheme();
  const isProjectDetail = pathname.includes('/projects/') && pathname.split('/').length > 3;

  // 检测移动设备
  const isMobile = useMediaQuery(theme.breakpoints.down('lg'));

  // 移动端抽屉状态
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [expandedMenu, setExpandedMenu] = useState(null);

  // ContextBar 悬浮状态
  const [contextBarHovered, setContextBarHovered] = useState(false);

  const toggleDrawer = () => {
    setDrawerOpen(!drawerOpen);
    setExpandedMenu(null);
  };

  const toggleMobileSubmenu = menuType => {
    setExpandedMenu(expandedMenu === menuType ? null : menuType);
  };

  const toggleTheme = () => {
    setTheme(resolvedTheme === 'dark' ? 'light' : 'dark');
  };

  return (
    <>
      <AppBar
        component="nav"
        position="sticky"
        elevation={0}
        color="transparent"
        sx={styles.getAppBarStyles(theme)}
        style={{ borderRadius: 0, zIndex: 1200 }}
        role="navigation"
        aria-label={t('common.mainNavigation', 'Main navigation')}>
        <Toolbar sx={styles.toolbarStyles}>
          {/* 左侧: 汉堡菜单(移动端) + Logo */}
          <Box sx={styles.logoContainerStyles} onMouseEnter={() => isProjectDetail && setContextBarHovered(true)}>
            {/* 汉堡菜单按钮 */}
            {isProjectDetail && isMobile && (
              <Tooltip title={t('common.menu', 'Menu')} placement="bottom">
                <IconButton
                  onClick={toggleDrawer}
                  size="medium"
                  aria-label={t('common.openMenu', 'Open navigation menu')}
                  aria-expanded={drawerOpen}
                  aria-controls="mobile-navigation-drawer"
                  sx={styles.getHamburgerButtonStyles(theme)}>
                  <MenuIcon />
                </IconButton>
              </Tooltip>
            )}
          </Box>

          {/* NavigationTabs removed - items are now in sidebar */}

          {/* 右侧操作区 */}
          <ActionButtons
            theme={theme}
            resolvedTheme={resolvedTheme}
            toggleTheme={toggleTheme}
            isProjectDetail={isProjectDetail}
            currentProject={currentProject}
          />
        </Toolbar>
      </AppBar>

      {/* ContextBar - 在 Logo 或 ContextBar 悬浮时展示 */}
      {isProjectDetail && contextBarHovered && (
        <Box onMouseLeave={() => setContextBarHovered(false)}>
          <ContextBar
            projects={projects}
            currentProjectId={currentProject}
            onMouseLeave={() => setContextBarHovered(false)}
          />
        </Box>
      )}

      {/* 移动端抽屉组件 */}
      <MobileDrawer
        theme={theme}
        drawerOpen={drawerOpen}
        toggleDrawer={toggleDrawer}
        expandedMenu={expandedMenu}
        toggleMobileSubmenu={toggleMobileSubmenu}
        currentProject={currentProject}
      />

      {/* DesktopMenus removed - items are now in sidebar */}
    </>
  );
}
