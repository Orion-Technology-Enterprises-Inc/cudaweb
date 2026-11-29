'use client';

import * as styles from './styles';

import {
  AppBar,
  Box,
  Breadcrumbs,
  IconButton,
  Link as MuiLink,
  ListItemText,
  Menu,
  MenuItem,
  Toolbar,
  Tooltip,
  Typography,
  useMediaQuery,
  useTheme as useMuiTheme
} from '@mui/material';
import React, { useState } from 'react';
import { getPageMeta, getProjectPageTitle } from '@/lib/page-meta';
import { usePathname, useRouter } from 'next/navigation';

import ActionButtons from './ActionButtons';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import Link from 'next/link';
import Logo from './Logo';
import MenuIcon from '@mui/icons-material/Menu';
import MobileDrawer from './MobileDrawer';
import NavigateNextIcon from '@mui/icons-material/NavigateNext';
import { useTranslation } from 'react-i18next';

/**
 * Top bar: where you are on the left, status and account on the right.
 *
 * It is the only place a page's title is rendered. Inside a project it shows a
 * breadcrumb instead, and the project name opens a switcher - this replaced a
 * hover-only project bar that could not be discovered.
 */
export default function Navbar({ projects = [], currentProject }) {
  const { t } = useTranslation();
  const pathname = usePathname();
  const router = useRouter();
  const theme = useMuiTheme();
  const isProjectDetail = pathname.includes('/projects/') && pathname.split('/').length > 3;
  const pageMeta = getPageMeta(pathname);
  const project = projects.find(item => String(item?.id) === String(currentProject));
  const projectLabel = project?.name || project?.title || t('common.project', 'Project');

  const isMobile = useMediaQuery(theme.breakpoints.down('lg'));

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [expandedMenu, setExpandedMenu] = useState(null);
  const [projectMenuAnchor, setProjectMenuAnchor] = useState(null);

  const toggleDrawer = () => {
    setDrawerOpen(!drawerOpen);
    setExpandedMenu(null);
  };

  const toggleMobileSubmenu = menuType => {
    setExpandedMenu(expandedMenu === menuType ? null : menuType);
  };

  // Keep the user on the same sub-page when switching project.
  const switchProject = projectId => {
    setProjectMenuAnchor(null);
    if (String(projectId) === String(currentProject)) return;
    const rest = pathname.split('/').slice(3, 4).join('/');
    router.push(`/projects/${projectId}${rest ? `/${rest}` : ''}`);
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
          <Box sx={styles.headerIdentityStyles}>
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
            {!isProjectDetail && isMobile && <Logo theme={theme} />}
            <Box sx={styles.pageTitleBlockStyles}>
              {isProjectDetail ? (
                <Breadcrumbs
                  aria-label={t('common.breadcrumb', 'Breadcrumb')}
                  separator={<NavigateNextIcon fontSize="small" sx={styles.getBreadcrumbSeparatorStyles(theme)} />}
                  sx={styles.getBreadcrumbsStyles(theme)}>
                  <MuiLink component={Link} href="/projects-list" underline="hover" sx={styles.getBreadcrumbLinkStyles(theme)}>
                    {t('sidebar.projects', 'Projects')}
                  </MuiLink>
                  <MuiLink
                    component="button"
                    type="button"
                    underline="none"
                    onClick={e => setProjectMenuAnchor(e.currentTarget)}
                    aria-haspopup="true"
                    aria-expanded={Boolean(projectMenuAnchor)}
                    sx={{ ...styles.getBreadcrumbLinkStyles(theme), display: 'inline-flex', alignItems: 'center', gap: 0.25 }}>
                    {projectLabel}
                    {projects.length > 1 && <ExpandMoreIcon sx={{ fontSize: '1rem' }} />}
                  </MuiLink>
                  <Typography component="h1" sx={styles.getBreadcrumbCurrentStyles(theme)}>
                    {getProjectPageTitle(pathname)}
                  </Typography>
                </Breadcrumbs>
              ) : (
                <>
                  <Typography component="h1" sx={styles.getPageTitleStyles(theme)}>
                    {pageMeta.title}
                  </Typography>
                  <Typography component="p" sx={styles.getPageScopeStyles(theme)}>
                    {pageMeta.scope}
                  </Typography>
                </>
              )}
            </Box>
          </Box>

          <ActionButtons theme={theme} isProjectDetail={isProjectDetail} currentProject={currentProject} />
        </Toolbar>
      </AppBar>

      <Menu
        anchorEl={projectMenuAnchor}
        open={Boolean(projectMenuAnchor) && projects.length > 1}
        onClose={() => setProjectMenuAnchor(null)}
        PaperProps={{ sx: { ...styles.getMenuPaperStyles(theme), maxHeight: 360, minWidth: 220 } }}
        MenuListProps={{ sx: styles.menuListStyles }}>
        {projects.map(item => (
          <MenuItem
            key={item.id}
            selected={String(item.id) === String(currentProject)}
            onClick={() => switchProject(item.id)}
            sx={styles.getCompactMenuItemStyles(theme)}>
            <ListItemText primary={item.name || item.title} primaryTypographyProps={{ fontSize: '0.86rem', noWrap: true }} />
          </MenuItem>
        ))}
      </Menu>

      <MobileDrawer
        theme={theme}
        drawerOpen={drawerOpen}
        toggleDrawer={toggleDrawer}
        expandedMenu={expandedMenu}
        toggleMobileSubmenu={toggleMobileSubmenu}
        currentProject={currentProject}
      />
    </>
  );
}
