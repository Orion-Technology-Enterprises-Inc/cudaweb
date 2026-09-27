'use client';

import * as styles from './styles';

import {
  Box,
  Chip,
  Collapse,
  Divider,
  Drawer,
  IconButton,
  List,
  ListItem,
  ListItemButton,
  ListItemIcon,
  ListItemText,
  Tooltip,
  Typography,
  useTheme
} from '@mui/material';
import React, { useEffect, useRef, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';

import AccountCircleIcon from '@mui/icons-material/AccountCircle';
import AutoAwesomeIcon from '@mui/icons-material/AutoAwesome';
import ChevronLeftIcon from '@mui/icons-material/ChevronLeft';
import ChevronRightIcon from '@mui/icons-material/ChevronRight';
import DashboardIcon from '@mui/icons-material/Dashboard';
import GroupsIcon from '@mui/icons-material/Groups';
import HubIcon from '@mui/icons-material/Hub';
import PrecisionManufacturingIcon from '@mui/icons-material/PrecisionManufacturing';
import ViewInArIcon from '@mui/icons-material/ViewInAr';
import VpnKeyIcon from '@mui/icons-material/VpnKey';
import ForumIcon from "@mui/icons-material/Forum";
import ExpandLess from '@mui/icons-material/ExpandLess';
import ExpandMore from '@mui/icons-material/ExpandMore';
import FolderIcon from '@mui/icons-material/Folder';
import InsertDriveFileIcon from '@mui/icons-material/InsertDriveFile';
import Link from 'next/link';
import Logo from '../Navbar/Logo';
import MemoryIcon from '@mui/icons-material/Memory';
import PsychologyIcon from '@mui/icons-material/Psychology';
import PublicIcon from '@mui/icons-material/Public';
import SchoolIcon from '@mui/icons-material/School';
import WorkIcon from '@mui/icons-material/Work';
import { useTranslation } from 'react-i18next';
import { useAuth } from '@/hooks/useAuth';

const SIDEBAR_STORAGE_KEY = 'sidebar-expanded';

// Navigation items configuration
const NAV_ITEMS = {
  main: [
    {
      icon: DashboardIcon,
      label: "Dashboard",
      getPath: (projectId) =>
        projectId ? `/projects/${projectId}/dashboard` : "/dashboard",
      isActive: (pathname, searchParams) => pathname.includes("/dashboard"),
      comingSoon: false,
    },
    {
      icon: AccountCircleIcon,
      label: "Profile",
      getPath: () => "/profile",
      isActive: (pathname) => pathname.startsWith("/profile"),
      comingSoon: false,
    },
  ],
  // Still to come: Agents, IntellEval, Orion Instruct.
  tools: [
    {
      icon: WorkIcon,
      label: "Projects",
      getPath: () => "/projects-list",
      isActive: (pathname, searchParams) =>
        pathname === "/projects-list" || pathname.startsWith("/projects-list"),
      comingSoon: false,
    },
    {
      icon: FolderIcon,
      label: "File Management",
      getPath: (projectId) =>
        projectId
          ? `/projects/${projectId}/file-management`
          : "/file-management",
      isActive: (pathname, searchParams) =>
        pathname.includes("/file-management"),
      comingSoon: false,
    },
    {
      icon: SchoolIcon,
      label: "Training",
      getPath: () => "/train",
      isActive: (pathname, searchParams) =>
        pathname === "/train" ||
        (pathname.startsWith("/train") &&
          !pathname.startsWith("/trained-models")),
      comingSoon: false,
    },
    {
      icon: MemoryIcon,
      label: "Trained Models",
      getPath: () => "/trained-models",
      isActive: (pathname, searchParams) =>
        pathname === "/trained-models" ||
        pathname.startsWith("/trained-models"),
      comingSoon: false,
    },
    {
      icon: PsychologyIcon,
      label: "Hugging Face",
      getPath: () => "/huggingface",
      isActive: (pathname, searchParams) =>
        pathname === "/huggingface" || pathname.startsWith("/huggingface"),
      comingSoon: false,
    },
    {
      icon: HubIcon,
      label: "cudawebDC",
      getPath: () => "/cudawebdc",
      isActive: (pathname) => pathname.startsWith("/cudawebdc"),
      comingSoon: false,
    },
    {
      // NVIDIA Jetson / Orin edge devices paired with this machine.
      icon: PrecisionManufacturingIcon,
      label: "Robotics",
      getPath: () => "/robotics",
      isActive: (pathname) => pathname.startsWith("/robotics"),
      comingSoon: false,
    },
    {
      // Omniverse apps on this machine and across the cluster: stream them to
      // another device (over Tailscale when it is elsewhere).
      icon: ViewInArIcon,
      label: "Omniverse",
      getPath: () => "/omniverse",
      isActive: (pathname) => pathname.startsWith("/omniverse"),
      comingSoon: false,
    },
    {
      icon: PublicIcon,
      label: "LinkdOut",
      getPath: () => "/linkdout",
      isActive: (pathname) => pathname.startsWith("/linkdout"),
      comingSoon: false,
      // Open to every account level. What a person can DO there depends on
      // whether they are an org admin, org user, personal pro or personal -
      // and that is decided by the control plane when the page loads, not by
      // hiding the tab.
    },
    {
      icon: GroupsIcon,
      label: "Organization",
      getPath: () => "/organization",
      isActive: (pathname) => pathname.startsWith("/organization"),
      comingSoon: false,
      // Org admins only: this is where child nodes are approved and shards
      // assigned. Members have no business seeing it.
      requiresOrgAdmin: true,
    },
    {
      icon: ForumIcon,
      label: "Messages",
      getPath: () => "/messages",
      isActive: (pathname) => pathname.startsWith("/messages"),
      comingSoon: false,
    },
    {
      icon: VpnKeyIcon,
      label: "API Manager",
      getPath: () => "/api-manager",
      isActive: (pathname) => pathname.startsWith("/api-manager"),
      comingSoon: false,
    },
  ],
};

/**
 * Sidebar 组件
 * Persistent desktop sidebar: cudaweb home button plus project navigation
 */
export default function Sidebar({ currentProject }) {
  const { isOrgAdmin } = useAuth();

  // Hide admin-only entries from members rather than showing a tab that
  // errors on open.
  const visibleTools = NAV_ITEMS.tools.filter(
    (item) => !item.requiresOrgAdmin || isOrgAdmin
  );

  const { t } = useTranslation();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const router = useRouter();
  const theme = useTheme();
  const [expanded, setExpanded] = useState(true);
  const navItemRefs = useRef({});
  const navListRef = useRef(null);
  const [focusedIndex, setFocusedIndex] = useState(null);
  // State for expanded menu items (items with children)
  const [expandedItems, setExpandedItems] = useState({});

  // Key of the entry matching the current route, used to scroll it into view.
  const activeMainIndex = NAV_ITEMS.main.findIndex(item => item.isActive(pathname, searchParams));
  const activeToolIndex = visibleTools.findIndex(item => item.isActive(pathname, searchParams));
  const activeItemKey =
    activeMainIndex >= 0
      ? `main-${activeMainIndex}`
      : activeToolIndex >= 0
        ? `tools-${activeToolIndex}`
        : null;

  // 从 localStorage 恢复侧边栏状态
  useEffect(() => {
    const savedState = localStorage.getItem(SIDEBAR_STORAGE_KEY);
    if (savedState !== null) {
      setExpanded(savedState === 'true');
    }

    // Auto-expand items if their children are active
    const autoExpandItems = (items, parentKey = '') => {
      items.forEach((item, index) => {
        const itemKey = parentKey ? `${parentKey}-${index}` : `item-${index}`;
        if (item.children && item.children.length > 0) {
          const hasActiveChild = item.children.some(child => {
            if (child.children) {
              return child.children.some(subChild => subChild.isActive(pathname, searchParams));
            }
            return child.isActive(pathname, searchParams);
          });
          if (hasActiveChild) {
            setExpandedItems(prev => ({ ...prev, [itemKey]: true }));
          }
          // Recursively check children
          autoExpandItems(item.children, itemKey);
        }
      });
    };

    autoExpandItems([...NAV_ITEMS.main, ...visibleTools]);
  }, [pathname, searchParams]);

  // Bring the current page's entry into view.
  //
  // The list scrolls when the window is short - a 1200x800 frame at 150%
  // Windows display scaling leaves roughly 530 CSS px, which is less than the
  // menu needs. The entries at the bottom (cudawebDC, Organization, API
  // Manager) then start out below the fold, so opening one of those pages
  // showed a menu that appeared to stop short and gave no hint it scrolled.
  useEffect(() => {
    if (!activeItemKey) return;
    // Read the live DOM rather than navItemRefs: NavItem is declared inside
    // this component, so every render produces a new component type and React
    // remounts the items. The refs left behind point at detached nodes, and
    // scrolling one of those does nothing at all.
    // Retried, because on the first frame the list has not been given its
    // constrained height yet - nothing overflows, so scrolling is a no-op and
    // the entry stays below the fold.
    let cancelled = false;
    const timers = [];
    const bring = () => {
      if (cancelled) return;
      const list = navListRef.current;
      const active = list?.querySelector('[data-nav-active="true"]');
      if (!list || !active) return;
      if (list.scrollHeight > list.clientHeight) {
        active.scrollIntoView({ block: 'nearest', behavior: 'auto' });
      }
    };
    const raf = requestAnimationFrame(bring);
    timers.push(setTimeout(bring, 250), setTimeout(bring, 700));
    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
      timers.forEach(clearTimeout);
    };
  }, [activeItemKey, expanded]);

  // 保存侧边栏状态到 localStorage
  const handleToggle = () => {
    const newExpanded = !expanded;
    setExpanded(newExpanded);
    localStorage.setItem(SIDEBAR_STORAGE_KEY, String(newExpanded));
    // 触发自定义事件以通知布局组件
    window.dispatchEvent(new CustomEvent('sidebar-toggle'));
  };

  // 键盘导航处理
  useEffect(() => {
    const handleKeyDown = e => {
      if (!expanded) return;

      const allItems = [...NAV_ITEMS.main, ...visibleTools];
      const currentIndex =
        focusedIndex !== null ? focusedIndex : allItems.findIndex(item => item.isActive(pathname, searchParams));

      if (e.key === 'ArrowDown') {
        e.preventDefault();
        const nextIndex = (currentIndex + 1) % allItems.length;
        setFocusedIndex(nextIndex);
        navItemRefs.current[`item-${nextIndex}`]?.focus();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        const prevIndex = currentIndex <= 0 ? allItems.length - 1 : currentIndex - 1;
        setFocusedIndex(prevIndex);
        navItemRefs.current[`item-${prevIndex}`]?.focus();
      } else if (e.key === 'Enter' && focusedIndex !== null) {
        e.preventDefault();
        const item = allItems[focusedIndex];
        if (item.getPath) {
          const path = item.getPath(currentProject);
          if (path) {
            router.push(path);
          }
        }
      } else if (e.key === 'Escape') {
        setFocusedIndex(null);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [expanded, focusedIndex, pathname, router, currentProject]);

  // Toggle expanded state for items with children
  const handleToggleExpand = itemKey => {
    setExpandedItems(prev => ({
      ...prev,
      [itemKey]: !prev[itemKey]
    }));
  };

  // Navigation item component - supports submenus
  const NavItem = ({
    icon: Icon,
    label,
    path,
    active,
    onClick,
    comingSoon,
    inProgress,
    itemIndex,
    children,
    itemKey,
    level = 0
  }) => {
    const itemRef = useRef(null);
    const hasChildren = children && children.length > 0;
    const isExpanded = expandedItems[itemKey] || false;

    useEffect(() => {
      if (itemRef.current) {
        navItemRefs.current[itemKey] = itemRef.current;
      }
    }, [itemKey]);

    const handleClick = e => {
      // If item has children, toggle expansion instead of navigating
      if (hasChildren) {
        e.preventDefault();
        e.stopPropagation();
        handleToggleExpand(itemKey);
        return;
      }

      // If no path, prevent navigation
      if (!path) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }

      // For items with path and Link component, let Link handle navigation naturally
      // Only call custom onClick if provided, but don't prevent default
      if (onClick) {
        onClick(e);
      }
      // Don't prevent default - let Next.js Link handle the navigation
    };

    const handleFocus = () => {
      setFocusedIndex(itemIndex);
    };

    const handleBlur = () => {
      // 延迟清除焦点，以便键盘导航可以工作
      setTimeout(() => {
        if (document.activeElement !== itemRef.current) {
          setFocusedIndex(null);
        }
      }, 100);
    };

    const tooltipTitle = label;

    const isSubItem = level > 0;
    const buttonStyles = isSubItem
      ? styles.getSubmenuItemStyles(theme, active)
      : styles.getNavItemButtonStyles(theme, active, expanded, !path && !hasChildren);

    // Use Link for navigation when path exists, otherwise use div
    const ButtonComponent = path && !hasChildren ? Link : 'div';
    const buttonProps = path && !hasChildren 
      ? { href: path, prefetch: true }
      : {};

    const content = (
      <>
        <ListItemButton
          ref={itemRef}
          component={ButtonComponent}
          data-nav-active={active ? 'true' : undefined}
          {...buttonProps}
          sx={{
            ...buttonStyles,
            cursor: path || hasChildren ? 'pointer' : 'default',
            userSelect: 'none',
            WebkitUserSelect: 'none',
            pointerEvents: 'auto',
            position: 'relative',
            zIndex: 10,
            width: '100%',
            display: 'flex',
            alignItems: 'center',
            textDecoration: 'none',
            // Only apply padding from buttonStyles, don't override for subitems
            ...(isSubItem ? {} : { pl: expanded ? 1.5 : 1 }),
            '&:hover': {
              zIndex: 11
            }
          }}
          onClick={path && !hasChildren ? undefined : handleClick}
          // onBlur={handleBlur}
          disabled={!path && !hasChildren}
          tabIndex={path || hasChildren ? 0 : -1}
          disableRipple={false}>
          {!isSubItem && (
            <ListItemIcon
              sx={{
                ...styles.getNavItemIconStyles(theme, active, expanded),
                marginRight: expanded ? 1 : 0,
                justifyContent: expanded ? 'flex-start' : 'center',
                minWidth: expanded ? 36 : 'auto'
              }}>
              <Icon fontSize={expanded ? 'medium' : 'small'} />
            </ListItemIcon>
          )}
          <ListItemText
            sx={{
              flex: 1,
              minWidth: 0,
              margin: 0
            }}
            primary={
              <Box sx={{ display: 'flex', alignItems: 'center', width: '100%', gap: 0.5 }}>
                <Box component="span" sx={{ flex: 1, minWidth: 0, ...(isSubItem && { ml: 0 }) }}>
                  {label}
                </Box>
                {comingSoon && expanded && !isSubItem && (
                  <Chip label="Soon" size="small" sx={styles.getComingSoonBadgeStyles(theme)} />
                )}
                {hasChildren && expanded && (
                  <IconButton
                    size="small"
                    onClick={e => {
                      e.stopPropagation();
                      handleToggleExpand(itemKey);
                    }}
                    sx={{
                      ml: 'auto',
                      flexShrink: 0,
                      p: 0.5,
                      minWidth: 24,
                      width: 24,
                      height: 24,
                      '&:hover': {
                        bgcolor: 'transparent'
                      }
                    }}>
                    {isExpanded ? <ExpandLess fontSize="small" /> : <ExpandMore fontSize="small" />}
                  </IconButton>
                )}
              </Box>
            }
            primaryTypographyProps={
              isSubItem ? styles.smallListItemTextStyles : styles.getNavItemTextStyles(theme, expanded)
            }
          />
        </ListItemButton>
        {hasChildren && expanded && (
          <Collapse in={isExpanded} timeout="auto" unmountOnExit>
            <Box sx={styles.submenuContainerStyles(theme)}>
              {children.map((child, childIndex) => (
                <NavItem
                  key={`${itemKey}-child-${childIndex}`}
                  icon={child.icon}
                  label={child.label}
                  path={child.getPath ? child.getPath(currentProject) : null}
                  active={child.isActive(pathname, searchParams)}
                  itemIndex={`${itemIndex}-${childIndex}`}
                  itemKey={`${itemKey}-child-${childIndex}`}
                  children={child.children}
                  level={level + 1}
                />
              ))}
            </Box>
          </Collapse>
        )}
      </>
    );

    if (!expanded && !isSubItem) {
      return (
        <Tooltip
          title={tooltipTitle}
          placement="right"
          arrow
          enterDelay={300}
          disableInteractive
          componentsProps={{
            tooltip: {
              sx: {
                bgcolor: theme.palette.mode === 'dark' ? 'rgba(30, 30, 30, 0.95)' : 'rgba(255, 255, 255, 0.95)',
                backdropFilter: 'blur(8px)',
                border: `1px solid ${theme.palette.divider}`,
                fontSize: '0.75rem',
                fontWeight: 500,
                pointerEvents: 'none'
              }
            },
            popper: {
              sx: {
                pointerEvents: 'none',
                zIndex: 9999
              }
            }
          }}>
          <ListItem disablePadding sx={{ position: 'relative', zIndex: 10 }}>
            {content}
          </ListItem>
        </Tooltip>
      );
    }

    // For sub-items, don't wrap in ListItem to avoid extra spacing
    if (isSubItem) {
      return <Box sx={{ width: '100%' }}>{content}</Box>;
    }
    return (
      <ListItem
        disablePadding
        sx={{
          width: '100%',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'stretch'
        }}>
        {content}
      </ListItem>
    );
  };

  return (
    <Drawer
      variant="permanent"
      sx={{
        width: expanded ? 240 : 64,
        flexShrink: 0,
        display: { xs: 'block', sm: 'block' },
        height: '100vh',
        maxHeight: '100vh',
        '& .MuiDrawer-paper': {
          ...styles.getDrawerPaperStyles(theme, expanded)
        }
      }}>
      <Box sx={styles.sidebarContainerStyles}>
        {/* cudaweb home button */}
        <Logo theme={theme} variant="sidebar" expanded={expanded} />

        {/* 导航列表 */}
        <List ref={navListRef} sx={styles.navListStyles(expanded)}>
          {/* Main Section */}
          {NAV_ITEMS.main.length > 0 && (
            <>
              {expanded && (
                <Typography component="div" sx={styles.getGroupTitleStyles(theme, expanded)}>
                  {t('sidebar.main', 'Main')}
                </Typography>
              )}
              {NAV_ITEMS.main.map((item, index) => (
                <NavItem
                  key={item.label}
                  icon={item.icon}
                  label={item.label}
                  path={item.getPath ? item.getPath(currentProject) : null}
                  active={item.isActive(pathname, searchParams)}
                  comingSoon={item.comingSoon}
                  inProgress={item.inProgress}
                  itemIndex={index}
                  itemKey={`main-${index}`}
                  children={item.children}
                />
              ))}
            </>
          )}

          {/* Tools Section */}
          {visibleTools.length > 0 && (
            <>
              {expanded && (
                <Typography component="div" sx={styles.getGroupTitleStyles(theme, expanded)}>
                  {t('sidebar.tools', 'Tools')}
                </Typography>
              )}
              {visibleTools.map((item, index) => (
                <NavItem
                  key={item.label}
                  icon={item.icon}
                  label={item.label}
                  path={item.getPath ? item.getPath(currentProject) : null}
                  active={item.isActive(pathname, searchParams)}
                  comingSoon={item.comingSoon}
                  inProgress={item.inProgress}
                  itemIndex={NAV_ITEMS.main.length + index}
                  itemKey={`tools-${index}`}
                  children={item.children}
                />
              ))}
            </>
          )}
        </List>
      </Box>

      {/* 折叠/展开按钮 - 位于侧边栏底部 */}
      {/*
        In the flow of the column rather than absolutely positioned over it.
        Floating, it covered the bottom of the nav list, so the last entries -
        cudawebDC, Organization, API Manager - sat underneath a button instead
        of taking their own clicks. As a flex row after the (flex: 1) list it
        occupies its own space and the list scrolls above it.
      */}
      <Box
        sx={{
          flexShrink: 0,
          mt: 'auto',
          pt: 1,
          pb: 2,
          width: '100%',
          display: 'flex',
          justifyContent: 'center'
        }}>
        <Tooltip
          title={expanded ? t('common.collapse', 'Collapse') : t('common.expand', 'Expand')}
          placement="right"
          arrow
          enterDelay={300}
          componentsProps={{
            tooltip: {
              sx: {
                bgcolor: theme.palette.mode === 'dark' ? 'rgba(30, 30, 30, 0.95)' : 'rgba(255, 255, 255, 0.95)',
                backdropFilter: 'blur(8px)',
                border: `1px solid ${theme.palette.divider}`,
                fontSize: '0.75rem',
                fontWeight: 500
              }
            }
          }}>
          <IconButton
            onClick={handleToggle}
            sx={styles.getToggleButtonStyles(theme, expanded)}
            size="medium"
            aria-label={expanded ? t('common.collapse', 'Collapse sidebar') : t('common.expand', 'Expand sidebar')}
            aria-expanded={expanded}>
            {expanded ? <ChevronLeftIcon /> : <ChevronRightIcon />}
          </IconButton>
        </Tooltip>
      </Box>
    </Drawer>
  );
}

