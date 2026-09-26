/**
 * Sidebar 组件样式配置 - Minimal & Modern Design
 */

import { alpha } from '@mui/material/styles';

// Drawer Paper styles - clean solid background, no border radius
export const getDrawerPaperStyles = (theme, expanded) => ({
  width: expanded ? 240 : 64,
  // The paper is a flex item, so `width` alone loses to its automatic
  // min-content size: the nav labels are still in the DOM when collapsed, and
  // they held the paper at its full 240px while the layout had already
  // reserved only 64px for it. The paper then hung over the page content.
  minWidth: expanded ? 240 : 64,
  maxWidth: expanded ? 240 : 64,
  flexShrink: 0,
  boxSizing: 'border-box',
  overflowX: 'visible',
  overflowY: 'hidden',
  borderRight: `1px solid ${theme.palette.divider}`,
  borderRadius: 0, // No border radius
  bgcolor: theme.palette.mode === 'dark' ? theme.palette.background.paper : '#F5F5F5', // Light grey background like Flup
  boxShadow: 'none',
  transition: theme.transitions.create(['width'], {
    easing: theme.transitions.easing.easeInOut,
    duration: theme.transitions.duration.standard
  }),
  position: 'relative',
  height: '100vh',
  maxHeight: '100vh',
  display: 'flex',
  flexDirection: 'column',
  top: 0,
  left: 0,
  zIndex: 1200,
  isolation: 'isolate'
});

// Sidebar 容器样式
export const sidebarContainerStyles = {
  display: 'flex',
  flexDirection: 'column',
  // flex: 1 rather than height: 100% so the collapse button, which is a
  // sibling in the same column, gets its own space at the bottom instead of
  // being pushed off the paper.
  flex: 1,
  minHeight: 0,
  maxHeight: '100vh',
  overflow: 'hidden',
  pt: 2,
  pb: 0,
  position: 'relative'
};

// cudaweb Home 按钮样式 - 无边框无背景（Flup风格）
export const getHomeButtonStyles = (theme, expanded) => ({
  mx: expanded ? 1.5 : 1,
  mb: 2,
  mt: 0,
  borderRadius: 0, // No border radius
  minHeight: 48,
  display: 'flex',
  alignItems: 'center',
  justifyContent: expanded ? 'flex-start' : 'center',
  bgcolor: 'transparent', // No background
  border: 'none', // No border
  transition: theme.transitions.create(['background-color'], {
    easing: theme.transitions.easing.easeInOut,
    duration: theme.transitions.duration.shorter
  }),
  '&:hover': {
    bgcolor: 'transparent' // No hover background
  }
});

// Home 按钮内容样式
export const homeButtonContentStyles = (expanded) => ({
  display: 'flex',
  alignItems: 'center',
  justifyContent: expanded ? 'flex-start' : 'center',
  gap: expanded ? 1.5 : 0,
  width: '100%',
  px: expanded ? 1 : 0,
  transition: theme => theme.transitions.create(['gap', 'padding'], {
    easing: theme.transitions.easing.easeInOut,
    duration: theme.transitions.duration.standard
  })
});

// Home 按钮图标样式
export const homeButtonIconStyles = theme => ({
  fontSize: 24,
  color: theme.palette.text.primary,
  flexShrink: 0
});

// Home 按钮文字样式
export const getHomeButtonTextStyles = (theme, expanded) => ({
  fontWeight: 600,
  fontSize: '0.9375rem',
  color: theme.palette.text.primary,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  opacity: expanded ? 1 : 0,
  width: expanded ? 'auto' : 0,
  maxWidth: expanded ? '100%' : 0,
  transition: theme.transitions.create(['opacity', 'width', 'max-width'], {
    easing: theme.transitions.easing.easeInOut,
    duration: theme.transitions.duration.standard
  })
});

// 导航列表样式
export const navListStyles = (expanded) => ({
  flex: 1,
  overflowY: 'auto',
  overflowX: 'hidden',
  px: expanded ? 1 : 0.5,
  pt: 1,
  // The list is the only thing that scrolls; the collapse button below it is
  // in the flow, so a small pad is enough to keep the last entry off the
  // divider.
  pb: 1,
  minHeight: 0,
  transition: theme => theme.transitions.create('padding', {
    easing: theme.transitions.easing.easeInOut,
    duration: theme.transitions.duration.standard
  }),
  '&::-webkit-scrollbar': {
    width: 4
  },
  '&::-webkit-scrollbar-track': {
    background: 'transparent'
  },
  '&::-webkit-scrollbar-thumb': {
    borderRadius: 2,
    bgcolor: 'rgba(0, 0, 0, 0.2)'
  },
  '&::-webkit-scrollbar-thumb:hover': {
    bgcolor: 'rgba(0, 0, 0, 0.3)'
  }
});

// 导航项按钮样式 - Flup风格：浅绿色活跃背景
export const getNavItemButtonStyles = (theme, active, expanded, disabled = false) => {
  return {
    position: 'relative',
    borderRadius: expanded ? 1 : 0.75,
    minHeight: expanded ? 40 : 48,
    mb: 0.5,
    px: expanded ? 1.5 : 0,
    py: expanded ? 0.875 : 1,
    justifyContent: 'center',
    alignItems: 'center',
    width: '100%',
    cursor: disabled ? 'default' : 'pointer',
    pointerEvents: 'auto',
    zIndex: 10,
    transition: theme.transitions.create(['background-color', 'border-radius'], {
      easing: theme.transitions.easing.easeOut,
      duration: theme.transitions.duration.shorter
    }),
    // Active state - light green background
    ...(active && {
      bgcolor:
        theme.palette.mode === 'dark'
          ? 'rgba(76, 175, 80, 0.15)' // Dark mode: darker green
          : 'rgba(76, 175, 80, 0.1)' // Light mode: light green background
    }),
    // Inactive state
    ...(!active && {
      bgcolor: 'transparent'
    }),
    // Hover effect
    '&:hover:not(.Mui-disabled)': {
      bgcolor: active
        ? theme.palette.mode === 'dark'
          ? 'rgba(76, 175, 80, 0.2)' // Darker green on hover when active
          : 'rgba(76, 175, 80, 0.12)' // Slightly darker green on hover
        : theme.palette.mode === 'dark'
        ? 'rgba(255, 255, 255, 0.05)'
        : 'rgba(0, 0, 0, 0.04)'
    },
    '&:focus-visible': {
      outline: `2px solid ${theme.palette.primary.main}`,
      outlineOffset: 2,
      borderRadius: expanded ? 1 : 0.75
    },
    // Disabled state
    '&.Mui-disabled': {
      opacity: 0.4,
      cursor: 'not-allowed',
      '&:hover': {
        bgcolor: 'transparent'
      }
    }
  };
};

// Navigation item icon styles
export const getNavItemIconStyles = (theme, active, expanded) => {
  return {
    minWidth: expanded ? 36 : 24,
    maxWidth: expanded ? 36 : 24,
    width: expanded ? 36 : 24,
    flexShrink: 0,
    color: active
      ? '#4CAF50' // Green for active state
      : theme.palette.text.secondary,
    transition: theme.transitions.create(['color', 'min-width', 'max-width', 'width'], {
      easing: theme.transitions.easing.easeOut,
      duration: theme.transitions.duration.shorter
    }),
    fontSize: expanded ? '1.375rem' : '1.25rem',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center'
  };
};

// 导航项文字样式 - 简化版
export const getNavItemTextStyles = (theme, expanded) => ({
  fontWeight: 500,
  fontSize: '0.875rem',
  letterSpacing: '0.01em',
  lineHeight: 1.5,
  opacity: expanded ? 1 : 0,
  width: expanded ? 'auto' : 0,
  maxWidth: expanded ? '100%' : 0,
  transition: theme.transitions.create(['opacity', 'width', 'max-width'], {
    easing: theme.transitions.easing.easeOut,
    duration: theme.transitions.duration.shorter
  }),
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap'
});

// 分隔线样式 - 简化版
export const dividerStyles = (theme, expanded) => ({
  my: 1.5,
  mx: expanded ? 1.5 : 1,
  borderColor: theme.palette.divider,
  transition: theme.transitions.create('margin', {
    easing: theme.transitions.easing.easeInOut,
    duration: theme.transitions.duration.standard
  })
});

// 折叠按钮样式 - 极简设计
export const getToggleButtonStyles = (theme, expanded) => {
  return {
    position: 'relative',
    minWidth: 36,
    minHeight: 36,
    width: 36,
    height: 36,
    borderRadius: '50%',
    bgcolor: 'transparent',
    border: 'none',
    color: theme.palette.text.secondary,
    transition: theme.transitions.create(['background-color', 'color'], {
      easing: theme.transitions.easing.easeOut,
      duration: theme.transitions.duration.shorter
    }),
    '&:hover': {
      bgcolor: theme.palette.mode === 'dark' ? 'rgba(255, 255, 255, 0.08)' : 'rgba(0, 0, 0, 0.04)',
      color: theme.palette.text.primary
    },
    '&:focus-visible': {
      outline: `2px solid ${theme.palette.primary.main}`,
      outlineOffset: 2
    },
    '& svg': {
      fontSize: '1.25rem',
      transition: theme.transitions.create('transform', {
        easing: theme.transitions.easing.easeOut,
        duration: theme.transitions.duration.shorter
      })
    }
  };
};

// 分组标题样式 - 简化版
export const getGroupTitleStyles = (theme, expanded) => ({
  px: 1.5,
  py: 1,
  mt: 2,
  mb: 0.5,
  fontSize: '0.6875rem',
  fontWeight: 600,
  textTransform: 'uppercase',
  letterSpacing: '0.1em',
  color: theme.palette.text.secondary,
  opacity: expanded ? 1 : 0,
  transition: theme.transitions.create(['opacity'], {
    easing: theme.transitions.easing.easeOut,
    duration: theme.transitions.duration.shorter
  }),
  overflow: 'hidden',
  whiteSpace: 'nowrap'
});

// 子菜单容器样式
export const submenuContainerStyles = theme => ({
  paddingLeft: '24px', // Minimal indent for children
  paddingTop: '4px',
  paddingBottom: '4px',
  marginTop: '-4px',
  marginBottom: '-4px'
});

// 子菜单项样式 - 使用与父级相同的绿色背景
export const getSubmenuItemStyles = (theme, active) => ({
  minHeight: 32,
  pl: 1.5,
  pr: 1.5,
  py: 0.5,
  borderRadius: 1,
  mb: 0.25,
  bgcolor: active
    ? theme.palette.mode === 'dark'
      ? 'rgba(76, 175, 80, 0.15)' // Same green as parent item
      : 'rgba(76, 175, 80, 0.1)' // Same green as parent item
    : 'transparent',
  '&:hover': {
    bgcolor: active
      ? theme.palette.mode === 'dark'
        ? 'rgba(76, 175, 80, 0.2)' // Same hover green as parent item
        : 'rgba(76, 175, 80, 0.12)' // Same hover green as parent item
      : theme.palette.mode === 'dark'
      ? 'rgba(255, 255, 255, 0.05)'
      : 'rgba(0, 0, 0, 0.04)'
  }
});

// 子菜单图标样式 (not used for sub-items, they don't have icons)
export const smallListItemIconStyles = {
  minWidth: 32,
  color: 'inherit'
};

// 子菜单文字样式
export const smallListItemTextStyles = {
  fontSize: '0.875rem',
  fontWeight: 400,
  lineHeight: 1.5,
  color: 'inherit'
};

// 键盘快捷键样式 - 简化版
export const getKeyboardShortcutStyles = (theme, expanded) => ({
  display: expanded ? 'flex' : 'none',
  alignItems: 'center',
  justifyContent: 'center',
  ml: 'auto',
  px: 0.75,
  py: 0.25,
  minWidth: 20,
  height: 18,
  fontSize: '0.6875rem',
  fontFamily: '"JetBrains Mono", monospace',
  fontWeight: 400,
  color: theme.palette.text.secondary,
  bgcolor: theme.palette.mode === 'dark'
    ? 'rgba(255, 255, 255, 0.05)'
    : 'rgba(0, 0, 0, 0.04)',
  border: `1px solid ${alpha(theme.palette.divider, 0.5)}`,
  borderRadius: 0.5,
  opacity: expanded ? 1 : 0,
  transition: theme.transitions.create(['opacity'], {
    easing: theme.transitions.easing.easeOut,
    duration: theme.transitions.duration.shorter
  })
});

// 禁用项徽章样式 - 简化版
export const getComingSoonBadgeStyles = (theme) => ({
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  ml: 0.5,
  px: 0.75,
  py: 0.125,
  fontSize: '0.625rem',
  fontWeight: 500,
  textTransform: 'uppercase',
  letterSpacing: '0.05em',
  color: theme.palette.text.secondary,
  bgcolor: theme.palette.mode === 'dark'
    ? 'rgba(255, 255, 255, 0.05)'
    : 'rgba(0, 0, 0, 0.04)',
  border: `1px solid ${alpha(theme.palette.divider, 0.5)}`,
  borderRadius: 0.5,
  lineHeight: 1
});

// 进行中徽章样式
export const getInProgressBadgeStyles = (theme) => ({
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  ml: 0.5,
  px: 0.75,
  py: 0.125,
  fontSize: '0.625rem',
  fontWeight: 500,
  textTransform: 'uppercase',
  letterSpacing: '0.05em',
  color: theme.palette.mode === 'dark' ? '#FFA726' : '#F57C00', // Orange color for in progress
  bgcolor: theme.palette.mode === 'dark'
    ? 'rgba(255, 167, 38, 0.15)' // Dark mode: darker orange background
    : 'rgba(255, 167, 38, 0.1)', // Light mode: light orange background
  border: `1px solid ${alpha(theme.palette.mode === 'dark' ? '#FFA726' : '#F57C00', 0.3)}`,
  borderRadius: 0.5,
  lineHeight: 1
});