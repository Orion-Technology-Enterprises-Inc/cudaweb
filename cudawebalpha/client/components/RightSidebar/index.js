'use client';

import * as styles from './styles';

import {
  Box,
  Collapse,
  IconButton,
  List,
  ListItem,
  ListItemButton,
  ListItemIcon,
  ListItemText,
  Paper,
  Tooltip,
  Typography,
  useTheme
} from '@mui/material';
import React, { useEffect, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import Link from 'next/link';

import ChatIcon from '@mui/icons-material/Chat';
import ChevronLeftIcon from '@mui/icons-material/ChevronLeft';
import ChevronRightIcon from '@mui/icons-material/ChevronRight';
import DescriptionOutlinedIcon from '@mui/icons-material/DescriptionOutlined';
import ExpandLess from '@mui/icons-material/ExpandLess';
import ExpandMore from '@mui/icons-material/ExpandMore';
import DatasetOutlinedIcon from '@mui/icons-material/DatasetOutlined';
import ImageIcon from '@mui/icons-material/Image';
import QuestionAnswerOutlinedIcon from '@mui/icons-material/QuestionAnswerOutlined';
import ScienceOutlinedIcon from '@mui/icons-material/ScienceOutlined';
import SettingsOutlinedIcon from '@mui/icons-material/SettingsOutlined';
import StorageIcon from '@mui/icons-material/Storage';
import TokenOutlinedIcon from '@mui/icons-material/TokenOutlined';
import { useTranslation } from 'react-i18next';

const RIGHT_SIDEBAR_STORAGE_KEY = 'right-sidebar-expanded';

// Navigation items configuration - children from the former Dataset item
const NAV_ITEMS = [
  {
    icon: DescriptionOutlinedIcon,
    label: 'Data Source',
    getPath: projectId => (projectId ? `/projects/${projectId}/text-split` : null),
    isActive: pathname => pathname.includes('/text-split') || pathname.includes('/images'),
    children: [
      {
        icon: DescriptionOutlinedIcon,
        label: 'Text Split',
        getPath: projectId => (projectId ? `/projects/${projectId}/text-split` : null),
        isActive: pathname => pathname.includes('/text-split')
      },
      {
        icon: ImageIcon,
        label: 'Images',
        getPath: projectId => (projectId ? `/projects/${projectId}/images` : null),
        isActive: pathname => pathname.includes('/images')
      }
    ]
  },
  {
    icon: TokenOutlinedIcon,
    label: 'Distill',
    getPath: projectId => (projectId ? `/projects/${projectId}/distill` : null),
    isActive: pathname => pathname.includes('/distill')
  },
  {
    icon: QuestionAnswerOutlinedIcon,
    label: 'Questions',
    getPath: projectId => (projectId ? `/projects/${projectId}/questions` : null),
    isActive: pathname => pathname.includes('/questions')
  },
  {
    icon: DatasetOutlinedIcon,
    label: 'Datasets',
    getPath: projectId => (projectId ? `/projects/${projectId}/datasets` : null),
    isActive: pathname =>
      pathname.includes('/datasets') || pathname.includes('/multi-turn') || pathname.includes('/image-datasets'),
    children: [
      {
        icon: DatasetOutlinedIcon,
        label: 'Single Turn',
        getPath: projectId => (projectId ? `/projects/${projectId}/datasets` : null),
        isActive: pathname =>
          pathname.includes('/datasets') &&
          !pathname.includes('/multi-turn') &&
          !pathname.includes('/image-datasets')
      },
      {
        icon: ChatIcon,
        label: 'Multi Turn',
        getPath: projectId => (projectId ? `/projects/${projectId}/multi-turn` : null),
        isActive: pathname => pathname.includes('/multi-turn')
      },
      {
        icon: ImageIcon,
        label: 'Image QA',
        getPath: projectId => (projectId ? `/projects/${projectId}/image-datasets` : null),
        isActive: pathname => pathname.includes('/image-datasets')
      }
    ]
  },
  {
    icon: SettingsOutlinedIcon,
    label: 'More',
    getPath: null,
    isActive: pathname =>
      pathname.includes('/settings') || pathname.includes('/playground') || pathname.includes('/datasets-sq'),
    children: [
      {
        icon: SettingsOutlinedIcon,
        label: 'Settings',
        getPath: projectId => (projectId ? `/projects/${projectId}/settings?tab=model` : null),
        isActive: pathname => pathname.includes('/settings')
      },
      {
        icon: ScienceOutlinedIcon,
        label: 'Playground',
        getPath: projectId => (projectId ? `/projects/${projectId}/playground` : null),
        isActive: pathname => pathname.includes('/playground')
      },
      {
        icon: StorageIcon,
        label: 'Dataset Square',
        getPath: () => '/dataset-square',
        isActive: pathname => pathname.includes('/datasets-sq') || pathname === '/dataset-square'
      }
    ]
  }
];

/**
 * RightSidebar 组件
 * 右侧导航栏，显示项目相关的导航项
 */
export default function RightSidebar({ currentProject }) {
  const { t } = useTranslation();
  const pathname = usePathname();
  const router = useRouter();
  const theme = useTheme();
  const [expanded, setExpanded] = useState(true);
  // State for expanded menu items (items with children)
  const [expandedItems, setExpandedItems] = useState({});

  // 从 localStorage 恢复侧边栏状态
  useEffect(() => {
    const savedState = localStorage.getItem(RIGHT_SIDEBAR_STORAGE_KEY);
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
              return child.children.some(subChild => subChild.isActive(pathname));
            }
            return child.isActive(pathname);
          });
          if (hasActiveChild) {
            setExpandedItems(prev => ({ ...prev, [itemKey]: true }));
          }
          // Recursively check children
          autoExpandItems(item.children, itemKey);
        }
      });
    };

    autoExpandItems(NAV_ITEMS);
  }, [pathname]);

  // 保存侧边栏状态到 localStorage
  const handleToggle = () => {
    const newExpanded = !expanded;
    setExpanded(newExpanded);
    localStorage.setItem(RIGHT_SIDEBAR_STORAGE_KEY, String(newExpanded));
  };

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
    itemIndex,
    children,
    itemKey,
    level = 0
  }) => {
    const hasChildren = children && children.length > 0;
    const isExpanded = expandedItems[itemKey] || false;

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
      // Don't prevent default - let Next.js Link handle the navigation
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

    const buttonContent = (
      <ListItemButton
        component={ButtonComponent}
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
          ...(isSubItem ? {} : { pl: expanded ? 1.5 : 1 }),
          '&:hover': {
            zIndex: 11
          }
        }}
        onClick={path && !hasChildren ? undefined : handleClick}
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
    );

    const content = (
      <>
        {!expanded && !isSubItem ? (
          <Tooltip
            title={tooltipTitle}
            placement="left"
            arrow
            enterDelay={300}
            enterNextDelay={300}
            componentsProps={{
              tooltip: {
                sx: {
                  bgcolor: theme.palette.mode === 'dark' ? 'rgba(30, 30, 30, 0.95)' : 'rgba(255, 255, 255, 0.95)',
                  backdropFilter: 'blur(8px)',
                  border: `1px solid ${theme.palette.divider}`,
                  fontSize: '0.75rem',
                  fontWeight: 500,
                  pointerEvents: 'auto'
                }
              },
              popper: {
                sx: {
                  zIndex: 1300
                }
              }
            }}>
            <span style={{ display: 'block', width: '100%' }}>{buttonContent}</span>
          </Tooltip>
        ) : (
          buttonContent
        )}
        {hasChildren && expanded && (
          <Collapse in={isExpanded} timeout="auto" unmountOnExit>
            <Box sx={styles.submenuContainerStyles(theme)}>
              {children.map((child, childIndex) => (
                <NavItem
                  key={`${itemKey}-child-${childIndex}`}
                  icon={child.icon}
                  label={child.label}
                  path={child.getPath ? child.getPath(currentProject) : null}
                  active={child.isActive(pathname)}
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
    <Paper
      elevation={3}
      sx={styles.getFloatingPanelStyles(theme, expanded)}>
      <Box sx={styles.panelContainerStyles}>
        {/* Header with toggle button */}
        <Box sx={styles.panelHeaderStyles}>
          {expanded && (
            <Typography
              variant="caption"
              sx={{
                fontSize: '0.6875rem',
                fontWeight: 600,
                textTransform: 'uppercase',
                letterSpacing: '0.1em',
                color: theme.palette.text.secondary,
                px: 1.5
              }}>
              {t('sidebar.tools', 'Tools')}
            </Typography>
          )}
          <Tooltip
            title={expanded ? t('common.collapse', 'Collapse') : t('common.expand', 'Expand')}
            placement="left"
            arrow
            enterDelay={300}>
            <IconButton
              onClick={handleToggle}
              size="small"
              sx={{
                minWidth: 32,
                width: 32,
                height: 32,
                ml: 'auto',
                color: theme.palette.text.secondary,
                '&:hover': {
                  bgcolor: theme.palette.mode === 'dark' ? 'rgba(255, 255, 255, 0.08)' : 'rgba(0, 0, 0, 0.04)'
                }
              }}
              aria-label={expanded ? t('common.collapse', 'Collapse') : t('common.expand', 'Expand')}>
              {expanded ? <ChevronRightIcon fontSize="small" /> : <ChevronLeftIcon fontSize="small" />}
            </IconButton>
          </Tooltip>
        </Box>

        {/* 导航列表 */}
        <List sx={styles.panelListStyles(expanded)}>
          {NAV_ITEMS.map((item, index) => (
            <NavItem
              key={item.label}
              icon={item.icon}
              label={item.label}
              path={item.getPath ? item.getPath(currentProject) : null}
              active={item.isActive(pathname)}
              itemIndex={index}
              itemKey={`item-${index}`}
              children={item.children}
            />
          ))}
        </List>
      </Box>
    </Paper>
  );
}

