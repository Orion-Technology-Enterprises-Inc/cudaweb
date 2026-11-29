/**
 * RightSidebar 组件样式配置 - Compact Floating Panel
 */

import { alpha } from '@mui/material/styles';

const lightShellBg = theme => theme.palette.background.subtle || theme.palette.background.default;
const hoverOverlay = theme => alpha(theme.palette.text.primary, theme.palette.mode === 'dark' ? 0.08 : 0.04);
const softOverlay = theme => alpha(theme.palette.text.primary, theme.palette.mode === 'dark' ? 0.05 : 0.04);
const brandOverlay = (theme, opacity) => alpha(theme.palette.primary.main, opacity);

// Floating Panel styles - compact version
export const getFloatingPanelStyles = (theme, expanded) => ({
  position: 'fixed',
  top: 80, // Below navbar
  right: 16,
  width: expanded ? 240 : 64,
  maxHeight: 'min(500px, calc(100vh - 100px))', // Compact height, max 500px
  borderRadius: 2,
  bgcolor: theme.palette.mode === 'dark' ? theme.palette.background.paper : lightShellBg(theme),
  border: `1px solid ${theme.palette.divider}`,
  boxShadow: theme.palette.mode === 'dark'
    ? `0 8px 32px ${alpha(theme.palette.common.black, 0.4)}`
    : `0 8px 32px ${alpha(theme.palette.common.black, 0.12)}`,
  transition: theme.transitions.create(['width'], {
    easing: theme.transitions.easing.easeInOut,
    duration: theme.transitions.duration.standard
  }),
  zIndex: 1200,
  display: 'flex',
  flexDirection: 'column',
  overflow: 'hidden'
});

// Panel container styles
export const panelContainerStyles = {
  display: 'flex',
  flexDirection: 'column',
  height: 'auto',
  maxHeight: 'min(500px, calc(100vh - 100px))',
  overflow: 'hidden'
};

// Panel header styles
export const panelHeaderStyles = {
  display: 'flex',
  alignItems: 'center',
  px: 1,
  py: 1,
  borderBottom: theme => `1px solid ${theme.palette.divider}`,
  minHeight: 48
};

// Panel navigation list styles
export const panelListStyles = (expanded) => ({
  flex: 1,
  overflowY: 'auto',
  overflowX: 'hidden',
  px: expanded ? 1 : 0.5,
  py: 1,
  minHeight: 0,
  maxHeight: 'min(450px, calc(100vh - 150px))', // Allow scrolling if content exceeds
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
    bgcolor: theme => alpha(theme.palette.text.primary, 0.2)
  },
  '&::-webkit-scrollbar-thumb:hover': {
    bgcolor: theme => alpha(theme.palette.text.primary, 0.3)
  }
});

// 导航项按钮样式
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
    ...(active && {
      bgcolor: brandOverlay(theme, theme.palette.mode === 'dark' ? 0.15 : 0.1)
    }),
    ...(!active && {
      bgcolor: 'transparent'
    }),
    '&:hover:not(.Mui-disabled)': {
      bgcolor: active
        ? brandOverlay(theme, theme.palette.mode === 'dark' ? 0.2 : 0.12)
        : softOverlay(theme)
    },
    '&:focus-visible': {
      outline: `2px solid ${theme.palette.primary.main}`,
      outlineOffset: 2,
      borderRadius: expanded ? 1 : 0.75
    },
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
      ? theme.palette.primary.main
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

// 导航项文字样式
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

// 分组标题样式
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
  paddingLeft: '24px',
  paddingTop: '4px',
  paddingBottom: '4px',
  marginTop: '-4px',
  marginBottom: '-4px'
});

// 子菜单项样式
export const getSubmenuItemStyles = (theme, active) => ({
  minHeight: 32,
  pl: 1.5,
  pr: 1.5,
  py: 0.5,
  borderRadius: 1,
  mb: 0.25,
  bgcolor: active
    ? theme.palette.mode === 'dark'
      ? brandOverlay(theme, 0.15)
      : brandOverlay(theme, 0.1)
    : 'transparent',
  '&:hover': {
    bgcolor: active
      ? theme.palette.mode === 'dark'
        ? brandOverlay(theme, 0.2)
        : brandOverlay(theme, 0.12)
      : softOverlay(theme)
  }
});

// 子菜单文字样式
export const smallListItemTextStyles = {
  fontSize: '0.875rem',
  fontWeight: 400,
  lineHeight: 1.5,
  color: 'inherit'
};

// 折叠按钮样式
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
      bgcolor: hoverOverlay(theme),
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
