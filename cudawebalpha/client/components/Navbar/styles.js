/**
 * Navbar 组件样式配置
 */

import { alpha } from '@mui/material/styles';

const lightShellBg = theme => theme.palette.background.subtle || theme.palette.background.default;
const hoverOverlay = theme => alpha(theme.palette.text.primary, theme.palette.mode === 'dark' ? 0.08 : 0.04);
const softOverlay = theme => alpha(theme.palette.text.primary, theme.palette.mode === 'dark' ? 0.06 : 0.04);
const brandOverlay = (theme, opacity) => alpha(theme.palette.primary.main, opacity);
const menuSurface = theme => alpha(theme.palette.background.paper, theme.palette.mode === 'dark' ? 0.98 : 0.98);
const blackShadow = (theme, opacity) => alpha(theme.palette.common.black, opacity);
const lightRing = (theme, opacity) => alpha(theme.palette.common.white, opacity);
const darkRing = (theme, opacity) => alpha(theme.palette.common.black, opacity);

// AppBar styles - same background color and border style as sidebar
export const getAppBarStyles = theme => ({
  bgcolor: theme.palette.mode === 'dark' ? theme.palette.background.paper : lightShellBg(theme),
  boxShadow: 'none',
  borderBottom: `1px solid ${theme.palette.divider}`
});

// Toolbar 样式
export const toolbarStyles = {
  height: '64px',
  minHeight: '64px !important',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  px: { xs: 1.5, sm: 2, md: 2.5 },
  gap: 2
};

// Logo 容器样式
export const logoContainerStyles = {
  display: 'flex',
  alignItems: 'center',
  gap: 1.5,
  flexShrink: 0
};

export const headerIdentityStyles = {
  display: 'flex',
  alignItems: 'center',
  gap: 1.25,
  minWidth: 0,
  flex: 1
};

export const pageTitleBlockStyles = {
  minWidth: 0,
  display: 'flex',
  flexDirection: 'column',
  justifyContent: 'center'
};

export const pageTitleRowStyles = {
  display: 'flex',
  alignItems: 'center',
  gap: 1,
  minWidth: 0
};

export const getPageTitleStyles = theme => ({
  color: theme.palette.text.primary,
  fontSize: { xs: '0.98rem', sm: '1.05rem' },
  fontWeight: 750,
  letterSpacing: 0,
  lineHeight: 1.2,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap'
});

export const getPageScopeStyles = theme => ({
  color: theme.palette.text.secondary,
  fontSize: '0.75rem',
  lineHeight: 1.25,
  mt: 0.25,
  display: { xs: 'none', sm: 'block' },
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap'
});

export const getBreadcrumbsStyles = theme => ({
  '& .MuiBreadcrumbs-ol': {
    flexWrap: 'nowrap',
    minWidth: 0
  },
  '& .MuiBreadcrumbs-li': {
    minWidth: 0,
    overflow: 'hidden'
  },
  '& .MuiBreadcrumbs-separator': {
    mx: 0.5,
    color: theme.palette.text.disabled
  }
});

export const getBreadcrumbSeparatorStyles = theme => ({
  color: theme.palette.text.disabled,
  fontSize: '1rem'
});

export const getBreadcrumbLinkStyles = theme => ({
  color: theme.palette.text.secondary,
  fontSize: '0.875rem',
  fontWeight: 500,
  cursor: 'pointer',
  display: 'block',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  maxWidth: 220,
  textDecoration: 'none',
  borderRadius: 1,
  px: 0.5,
  py: 0.25,
  transition: 'all 0.15s ease',
  '&:hover': {
    color: theme.palette.text.primary,
    bgcolor: alpha(theme.palette.text.primary, theme.palette.mode === 'dark' ? 0.06 : 0.04),
    textDecoration: 'none'
  },
  '&:focus-visible': {
    outline: `2px solid ${theme.palette.mode === 'dark' ? theme.palette.secondary.main : theme.palette.primary.main}`,
    outlineOffset: 2
  }
});

export const getBreadcrumbCurrentStyles = theme => ({
  color: theme.palette.text.primary,
  fontSize: '0.9rem',
  fontWeight: 700,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  maxWidth: 280,
  px: 0.5
});

export const getWorkspaceChipStyles = theme => ({
  display: { xs: 'none', md: 'inline-flex' },
  height: 24,
  maxWidth: 180,
  borderRadius: 1.25,
  color: theme.palette.mode === 'dark' ? theme.palette.text.primary : theme.palette.text.secondary,
  bgcolor: softOverlay(theme),
  border: `1px solid ${theme.palette.divider}`,
  '& .MuiChip-label': {
    px: 1,
    overflow: 'hidden',
    textOverflow: 'ellipsis'
  }
});

// Hamburger menu button styles
export const getHamburgerButtonStyles = theme => ({
  color: theme.palette.text.primary,
  bgcolor: 'transparent',
  border: `1px solid ${theme.palette.divider}`,
  borderRadius: 2,
  minWidth: 40,
  minHeight: 40,
  transition: 'all 0.2s cubic-bezier(0.4, 0, 0.2, 1)',
  '&:hover': {
    bgcolor: hoverOverlay(theme),
    borderColor: theme.palette.divider
  },
  '&:active': {
    transform: 'scale(0.95)'
  },
  '&:focus-visible': {
    outline: `2px solid ${theme.palette.mode === 'dark' ? theme.palette.secondary.main : theme.palette.primary.main}`,
    outlineOffset: 2
  }
});

// Logo link styles
export const getLogoLinkStyles = theme => ({
  display: 'flex',
  alignItems: 'center',
  cursor: 'pointer',
  textDecoration: 'none',
  transition: 'all 0.2s cubic-bezier(0.4, 0, 0.2, 1)',
  borderRadius: 1.5,
  px: 0.5,
  '&:hover': {
    opacity: 0.85,
    transform: 'translateY(-1px)'
  },
  '&:active': {
    transform: 'translateY(0)'
  },
  '&:focus-visible': {
    outline: `2px solid ${theme.palette.mode === 'dark' ? theme.palette.secondary.main : theme.palette.primary.main}`,
    outlineOffset: 2
  }
});

// Logo 图片样式
export const logoImageStyles = {
  width: 32,
  height: 32,
  mr: 1.5,
  transition: 'transform 0.2s ease'
};

// Logo text styles
export const getLogoTextStyles = theme => ({
  fontWeight: 700,
  letterSpacing: 0,
  fontSize: '1.125rem',
  display: { xs: 'none', md: 'block' },
  color: theme.palette.text.primary
});

// 中间导航容器样式
export const navContainerStyles = {
  flexGrow: 1,
  display: 'flex',
  justifyContent: 'center',
  mx: { lg: 1, xl: 3 },
  overflow: 'hidden'
};

// Tabs 样式
export const getTabsStyles = theme => ({
  minHeight: '64px',
  '& .MuiTab-root': {
    minWidth: 100,
    maxWidth: 180,
    fontSize: '0.875rem',
    fontWeight: 500,
    transition: 'all 0.2s cubic-bezier(0.4, 0, 0.2, 1)',
    color: theme.palette.primary.contrastText,
    px: 2,
    minHeight: '64px',
    textTransform: 'none',
    letterSpacing: '0.3px',
    '&:hover': {
      color: theme.palette.primary.contrastText,
      bgcolor: alpha(theme.palette.primary.contrastText, theme.palette.mode === 'dark' ? 0.08 : 0.15)
    }
  },
  '& .Mui-selected': {
    color: `${theme.palette.primary.contrastText} !important`,
    fontWeight: 600,
    bgcolor: alpha(theme.palette.primary.contrastText, theme.palette.mode === 'dark' ? 0.12 : 0.2)
  },
  '& .MuiTabs-indicator': {
    height: 3,
    borderRadius: '3px 3px 0 0',
    backgroundColor: theme.palette.mode === 'dark' ? theme.palette.secondary.main : theme.palette.primary.contrastText,
    boxShadow: `0 0 8px ${alpha(
      theme.palette.mode === 'dark' ? theme.palette.secondary.main : theme.palette.primary.contrastText,
      0.5
    )}`
  }
});

// Tab 图标包装器样式
export const tabIconWrapperStyles = {
  '& .MuiTab-iconWrapper': { mr: 1 }
};

// 右侧操作区容器样式
export const actionAreaStyles = {
  display: 'flex',
  alignItems: 'center',
  gap: 0.75,
  flexShrink: 0
};

export const getWorkspaceSwitcherButtonStyles = theme => ({
  display: { xs: 'none', md: 'flex' },
  minWidth: 0,
  maxWidth: { md: 190, xl: 260 },
  height: 44,
  px: 1.25,
  color: theme.palette.text.primary,
  bgcolor: softOverlay(theme),
  border: `1px solid ${theme.palette.divider}`,
  borderRadius: 2,
  textTransform: 'none',
  justifyContent: 'flex-start',
  '& .MuiButton-startIcon': { flexShrink: 0, mr: 0.75 },
  '& .MuiButton-endIcon': { flexShrink: 0, ml: 0.5 },
  '&:hover': {
    bgcolor: hoverOverlay(theme),
    borderColor: brandOverlay(theme, 0.55)
  },
  '&:focus-visible': {
    outline: `2px solid ${theme.palette.primary.main}`,
    outlineOffset: 2
  }
});

// Icon button styles - black in light mode, light in dark mode
export const getIconButtonStyles = theme => ({
  display: { xs: 'none', xl: 'flex' },
  bgcolor: 'transparent',
  color: theme.palette.text.primary,
  border: `1px solid transparent`,
  borderRadius: 2,
  width: 38,
  height: 38,
  transition: 'all 0.2s cubic-bezier(0.4, 0, 0.2, 1)',
  '&:hover': {
    bgcolor: hoverOverlay(theme),
    borderColor: theme.palette.divider
  },
  '&:focus-visible': {
    outline: `2px solid ${theme.palette.mode === 'dark' ? theme.palette.secondary.main : theme.palette.primary.main}`,
    outlineOffset: 2
  }
});

// User menu trigger button - shows org name or account label with dropdown
export const getUserMenuButtonStyles = theme => ({
  display: { xs: 'none', sm: 'flex' },
  color: theme.palette.mode === 'dark' ? theme.palette.text.primary : theme.palette.text.primary,
  textTransform: 'none',
  fontWeight: 500,
  fontSize: '0.9rem',
  borderRadius: 2,
  py: 0.75,
  px: 1.5,
  minWidth: 0,
  '& .MuiButton-startIcon': { mr: 0.75 },
  '& .MuiButton-endIcon': { ml: 0.25 },
  '&:hover': {
    bgcolor: hoverOverlay(theme),
  },
  '&:focus-visible': {
    outline: `2px solid ${theme.palette.mode === 'dark' ? theme.palette.secondary.main : theme.palette.primary.main}`,
    outlineOffset: 2,
  },
});

// Drawer Paper 样式
export const getDrawerPaperStyles = theme => ({
  width: { xs: '85vw', sm: 320 },
  maxWidth: 380,
  bgcolor: theme.palette.mode === 'dark' ? 'background.paper' : 'background.default',
  backgroundImage:
    theme.palette.mode === 'dark'
      ? `linear-gradient(${alpha(theme.palette.common.white, 0.05)}, ${alpha(theme.palette.common.white, 0.05)})`
      : 'none',
  boxShadow: `0 8px 32px ${blackShadow(theme, theme.palette.mode === 'dark' ? 0.6 : 0.15)}`
});

// Drawer 头部样式
export const getDrawerHeaderStyles = theme => ({
  p: 2.5,
  display: 'flex',
  justifyContent: 'space-between',
  alignItems: 'center',
  borderBottom: `1px solid ${theme.palette.divider}`,
  minHeight: 64
});

// Drawer 关闭按钮样式
export const getDrawerCloseButtonStyles = theme => ({
  minWidth: 44,
  minHeight: 44,
  transition: 'all 0.2s cubic-bezier(0.4, 0, 0.2, 1)',
  '&:hover': {
    transform: 'rotate(90deg)',
    bgcolor: 'action.hover'
  },
  '&:focus-visible': {
    outline: `2px solid ${theme.palette.primary.main}`,
    outlineOffset: 2
  }
});

// Drawer 列表样式
export const drawerListStyles = {
  pt: 1,
  px: 1
};

// Drawer 列表项按钮样式
export const getDrawerListItemButtonStyles = theme => ({
  borderRadius: '8px',
  minHeight: 48,
  transition: 'all 0.2s cubic-bezier(0.4, 0, 0.2, 1)',
  '&:hover': {
    bgcolor: brandOverlay(theme, theme.palette.mode === 'dark' ? 0.12 : 0.08)
  },
  '&:focus-visible': {
    outline: `2px solid ${theme.palette.primary.main}`,
    outlineOffset: -2
  }
});

// Drawer 子菜单容器样式
export const getDrawerSubmenuContainerStyles = theme => ({
  bgcolor: alpha(theme.palette.text.primary, theme.palette.mode === 'dark' ? 0.08 : 0.02),
  borderRadius: '8px',
  my: 0.5
});

// Drawer 子菜单项样式
export const getDrawerSubmenuItemStyles = theme => ({
  pl: 4,
  mx: 1,
  borderRadius: '8px',
  minHeight: 44,
  py: 1.5,
  transition: 'all 0.2s cubic-bezier(0.4, 0, 0.2, 1)',
  '&:hover': {
    bgcolor: brandOverlay(theme, theme.palette.mode === 'dark' ? 0.08 : 0.05)
  },
  '&:focus-visible': {
    outline: `2px solid ${theme.palette.primary.main}`,
    outlineOffset: -2
  }
});

// Drawer 工具区域样式
export const getDrawerUtilitiesStyles = theme => ({
  mt: 'auto',
  pt: 2,
  borderTop: `1px solid ${theme.palette.divider}`
});

// Menu Paper 样式
export const getMenuPaperStyles = theme => ({
  mt: 1.5,
  borderRadius: '10px',
  minWidth: 220,
  overflow: 'visible',
  bgcolor: menuSurface(theme),
  backdropFilter: 'blur(20px)',
  WebkitBackdropFilter: 'blur(20px)',
  boxShadow:
    theme.palette.mode === 'dark'
      ? `0 12px 40px ${blackShadow(theme, 0.6)}, 0 0 0 1px ${lightRing(theme, 0.1)}`
      : `0 12px 40px ${blackShadow(theme, 0.2)}, 0 0 0 1px ${darkRing(theme, 0.05)}`,
  '&::before': {
    content: '""',
    display: 'block',
    position: 'absolute',
    top: 0,
    right: '50%',
    width: 12,
    height: 12,
    bgcolor: menuSurface(theme),
    transform: 'translateY(-50%) translateX(50%) rotate(45deg)',
    zIndex: 0,
    boxShadow: `-2px -2px 4px ${blackShadow(theme, theme.palette.mode === 'dark' ? 0.3 : 0.1)}`
  }
});

// Menu 列表样式
export const menuListStyles = {
  py: 1.5
};

// Menu 项样式
export const getMenuItemStyles = theme => ({
  mx: 1,
  borderRadius: '8px',
  py: 1.25,
  minHeight: 44,
  transition: 'all 0.2s cubic-bezier(0.4, 0, 0.2, 1)',
  '&:hover': {
    bgcolor: brandOverlay(theme, theme.palette.mode === 'dark' ? 0.15 : 0.1)
  },
  '&:focus-visible': {
    outline: `2px solid ${theme.palette.primary.main}`,
    outlineOffset: -2
  }
});

export const getCompactMenuItemStyles = theme => ({
  mx: 1,
  my: 0.25,
  px: 1,
  py: 0.75,
  minHeight: 50,
  gap: 1,
  border: '1px solid transparent',
  borderRadius: 2,
  transition: 'background-color 0.15s ease, border-color 0.15s ease',
  '&:hover': {
    bgcolor: hoverOverlay(theme),
    borderColor: theme.palette.divider
  },
  '&:focus-visible': {
    outline: `2px solid ${theme.palette.primary.main}`,
    outlineOffset: -2
  }
});

export const getMenuIconContainerStyles = (theme, active = false, destructive = false) => ({
  minWidth: '32px !important',
  width: 32,
  height: 32,
  display: 'grid',
  placeItems: 'center',
  borderRadius: 1.5,
  color: destructive
    ? theme.palette.error.main
    : active
      ? theme.palette.primary.main
      : theme.palette.text.secondary,
  bgcolor: destructive
    ? alpha(theme.palette.error.main, 0.1)
    : active
      ? alpha(theme.palette.primary.main, 0.12)
      : softOverlay(theme)
});

export const getDestructiveMenuItemStyles = theme => ({
  ...getCompactMenuItemStyles(theme),
  color: theme.palette.error.main,
  '&:hover': {
    bgcolor: alpha(theme.palette.error.main, 0.1),
    borderColor: alpha(theme.palette.error.main, 0.25)
  }
});

// Info-only menu item (org, email) - no hover, default cursor
export const getInfoMenuItemStyles = () => ({
  cursor: 'default',
  '&:hover': {
    bgcolor: 'transparent',
    transform: 'none'
  }
});

// Dataset/More Menu Paper 样式（简化版）
export const getSimpleMenuPaperStyles = theme => ({
  mt: 1.5,
  borderRadius: '12px',
  minWidth: 220,
  overflow: 'visible',
  bgcolor: menuSurface(theme),
  backdropFilter: 'blur(20px)',
  boxShadow:
    theme.palette.mode === 'dark'
      ? `0 8px 32px ${blackShadow(theme, 0.5)}, 0 0 0 1px ${lightRing(theme, 0.1)}`
      : `0 8px 32px ${blackShadow(theme, 0.15)}, 0 0 0 1px ${darkRing(theme, 0.05)}`,
  '&::before': {
    content: '""',
    display: 'block',
    position: 'absolute',
    top: 0,
    right: '50%',
    width: 12,
    height: 12,
    bgcolor: menuSurface(theme),
    transform: 'translateY(-50%) translateX(50%) rotate(45deg)',
    zIndex: 0
  }
});

// 简化 Menu 列表样式
export const simpleMenuListStyles = {
  py: 1
};

// 简化 Menu 项样式
export const getSimpleMenuItemStyles = theme => ({
  mx: 0.75,
  borderRadius: '8px',
  py: 1,
  transition: 'all 0.15s ease',
  '&:hover': {
    bgcolor: brandOverlay(theme, theme.palette.mode === 'dark' ? 0.15 : 0.1),
    transform: 'translateX(4px)'
  }
});

// ListItemIcon 样式
export const listItemIconStyles = {
  minWidth: 40
};

export const smallListItemIconStyles = {
  minWidth: 36
};

// ListItemText 样式
export const listItemTextStyles = {
  fontWeight: 600,
  fontSize: '0.95rem'
};

export const smallListItemTextStyles = {
  fontSize: '0.9rem',
  fontWeight: 500
};

// 图标颜色样式
export const getIconColorStyles = theme => ({
  color: theme.palette.mode === 'dark' ? 'primary.light' : 'primary.main'
});

export const getPrimaryIconColorStyles = theme => ({
  color: theme.palette.primary.main
});
