'use client';

// Import fonts
import '@fontsource/inter/300.css';
import '@fontsource/inter/400.css';
import '@fontsource/inter/500.css';
import '@fontsource/inter/600.css';
import '@fontsource/inter/700.css';
import '@fontsource/jetbrains-mono/400.css';
import '@fontsource/jetbrains-mono/500.css';

import { ThemeProvider as NextThemeProvider, useTheme } from 'next-themes';
import { ThemeProvider, createTheme } from '@mui/material/styles';
import { useEffect, useState } from 'react';
import { DEFAULT_PALETTE_ID, PALETTE_STORAGE_KEY, getPalettePreset } from '@/lib/theme-palettes';

import CssBaseline from '@mui/material/CssBaseline';

// Create theme configuration
const getTheme = (mode, paletteId = DEFAULT_PALETTE_ID) => {
  const palettePreset = getPalettePreset(paletteId);
  const darkGray = '#2D2D2D';

  // Status colors
  const successColor = '#4CAF50'; // Green
  const warningColor = '#F59E0B'; // Amber
  const errorColor = '#EF4444'; // Red

  const gradientPrimary = `linear-gradient(90deg, ${palettePreset.primary.main} 0%, ${palettePreset.secondary.main} 100%)`;

  // 根据模式调整颜色
  return createTheme({
    palette: {
      mode,
      primary: {
        main: palettePreset.primary.main,
        dark: palettePreset.primary.dark,
        light: palettePreset.primary.light,
        contrastText: '#FFFFFF'
      },
      secondary: {
        main: palettePreset.secondary.main,
        dark: palettePreset.secondary.dark,
        light: palettePreset.secondary.light,
        contrastText: '#FFFFFF'
      },
      error: {
        main: errorColor,
        dark: '#DC2626',
        light: '#F87171'
      },
      warning: {
        main: warningColor,
        dark: '#D97706',
        light: '#FBBF24'
      },
      success: {
        main: successColor,
        dark: '#059669',
        light: '#34D399'
      },
      background: {
        default: mode === 'dark' ? '#121212' : '#F8F9FA',
        paper: mode === 'dark' ? '#1E1E1E' : '#FFFFFF',
        subtle: mode === 'dark' ? '#2A2A2A' : '#F3F4F6'
      },
      text: {
        primary: mode === 'dark' ? '#F3F4F6' : darkGray,
        secondary: mode === 'dark' ? '#9CA3AF' : '#6B7280',
        disabled: mode === 'dark' ? '#4B5563' : '#9CA3AF'
      },
      divider: mode === 'dark' ? 'rgba(255, 255, 255, 0.12)' : 'rgba(0, 0, 0, 0.12)',
      brand: palettePreset,
      dataViz: palettePreset.dataViz,
      gradient: {
        primary: gradientPrimary
      }
    },
    typography: {
      fontFamily:
        '"Inter", "HarmonyOS Sans", "PingFang SC", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif',
      fontSize: 14,
      fontWeightLight: 300,
      fontWeightRegular: 400,
      fontWeightMedium: 500,
      fontWeightBold: 600,
      h1: {
        fontSize: '2rem', // 32px
        fontWeight: 600,
        lineHeight: 1.2,
        letterSpacing: '-0.01em'
      },
      h2: {
        fontSize: '1.5rem', // 24px
        fontWeight: 600,
        lineHeight: 1.3,
        letterSpacing: '-0.005em'
      },
      h3: {
        fontSize: '1.25rem', // 20px
        fontWeight: 600,
        lineHeight: 1.4
      },
      h4: {
        fontSize: '1.125rem', // 18px
        fontWeight: 600,
        lineHeight: 1.4
      },
      h5: {
        fontSize: '1rem', // 16px
        fontWeight: 600,
        lineHeight: 1.5
      },
      h6: {
        fontSize: '0.875rem', // 14px
        fontWeight: 600,
        lineHeight: 1.5
      },
      body1: {
        fontSize: '1rem', // 16px
        lineHeight: 1.5
      },
      body2: {
        fontSize: '0.875rem', // 14px
        lineHeight: 1.5
      },
      caption: {
        fontSize: '0.75rem', // 12px
        lineHeight: 1.5
      },
      code: {
        fontFamily: '"JetBrains Mono", monospace',
        fontSize: '0.875rem'
      }
    },
    shape: {
      borderRadius: 8
    },
    spacing: 8, // 基础间距单位为8px
    components: {
      MuiCssBaseline: {
        styleOverrides: {
          ':root': {
            '--cudaweb-gradient-primary': gradientPrimary
          },
          body: {
            scrollbarWidth: 'thin',
            scrollbarColor: mode === 'dark' ? '#4B5563 transparent' : '#9CA3AF transparent',
            '&::-webkit-scrollbar': {
              width: '8px',
              height: '8px'
            },
            '&::-webkit-scrollbar-track': {
              background: 'transparent'
            },
            '&::-webkit-scrollbar-thumb': {
              background: mode === 'dark' ? '#4B5563' : '#9CA3AF',
              borderRadius: '4px'
            }
          },
          // 确保代码块使用 JetBrains Mono 字体
          'code, pre': {
            fontFamily: '"JetBrains Mono", monospace'
          },
          // 自定义渐变文本的通用样式
          '.gradient-text': {
            background: gradientPrimary,
            WebkitBackgroundClip: 'text',
            WebkitTextFillColor: 'transparent',
            backgroundClip: 'text',
            textFillColor: 'transparent'
          }
        }
      },
      MuiButton: {
        styleOverrides: {
          root: {
            textTransform: 'none',
            fontWeight: 500,
            borderRadius: '8px',
            padding: '6px 16px',
            boxShadow: 'none',
            '&:hover': {
              boxShadow: 'none'
            },
            '&:active': {
              boxShadow: 'none'
            },
            '&:focus': {
              boxShadow: 'none'
            }
          },
          contained: {
            boxShadow: 'none',
            '&:hover': {
              boxShadow: 'none'
            }
          },
          containedPrimary: {
            background: palettePreset.primary.main,
            '&:hover': {
              backgroundColor: palettePreset.primary.dark,
              boxShadow: 'none'
            }
          },
          containedSecondary: {
            background: palettePreset.secondary.main,
            '&:hover': {
              backgroundColor: palettePreset.secondary.dark,
              boxShadow: 'none'
            }
          },
          outlined: {
            borderWidth: '1.5px',
            boxShadow: 'none',
            '&:hover': {
              borderWidth: '1.5px',
              boxShadow: 'none'
            }
          },
          text: {
            boxShadow: 'none',
            '&:hover': {
              boxShadow: 'none'
            }
          }
        }
      },
      MuiAppBar: {
        styleOverrides: {
          root: {
            boxShadow: 'none',
            background: mode === 'dark' ? '#1A1A1A' : palettePreset.primary.main
          }
        }
      },
      MuiCard: {
        styleOverrides: {
          root: {
            borderRadius: '8px',
            boxShadow: 'none'
          }
        }
      },
      MuiPaper: {
        styleOverrides: {
          root: {
            borderRadius: '8px',
            boxShadow: 'none'
          },
          elevation1: {
            boxShadow: 'none'
          },
          elevation2: {
            boxShadow: 'none'
          },
          elevation3: {
            boxShadow: 'none'
          },
          elevation4: {
            boxShadow: 'none'
          },
          elevation5: {
            boxShadow: 'none'
          },
          elevation6: {
            boxShadow: 'none'
          },
          elevation7: {
            boxShadow: 'none'
          },
          elevation8: {
            boxShadow: 'none'
          },
          elevation9: {
            boxShadow: 'none'
          },
          elevation10: {
            boxShadow: 'none'
          },
          elevation11: {
            boxShadow: 'none'
          },
          elevation12: {
            boxShadow: 'none'
          },
          elevation13: {
            boxShadow: 'none'
          },
          elevation14: {
            boxShadow: 'none'
          },
          elevation15: {
            boxShadow: 'none'
          },
          elevation16: {
            boxShadow: 'none'
          },
          elevation17: {
            boxShadow: 'none'
          },
          elevation18: {
            boxShadow: 'none'
          },
          elevation19: {
            boxShadow: 'none'
          },
          elevation20: {
            boxShadow: 'none'
          },
          elevation21: {
            boxShadow: 'none'
          },
          elevation22: {
            boxShadow: 'none'
          },
          elevation23: {
            boxShadow: 'none'
          },
          elevation24: {
            boxShadow: 'none'
          }
        }
      },
      MuiChip: {
        styleOverrides: {
          root: {
            borderRadius: '6px',
            fontWeight: 500
          }
        }
      },
      MuiTableHead: {
        styleOverrides: {
          root: {
            '& .MuiTableCell-head': {
              fontWeight: 600,
              backgroundColor: mode === 'dark' ? '#2A2A2A' : '#F3F4F6'
            }
          }
        }
      },
      MuiTabs: {
        styleOverrides: {
          indicator: {
            height: '3px',
            borderRadius: '3px 3px 0 0'
          }
        }
      },
      MuiTab: {
        styleOverrides: {
          root: {
            textTransform: 'none',
            fontWeight: 500,
            '&.Mui-selected': {
              fontWeight: 600
            }
          }
        }
      },
      MuiListItemButton: {
        styleOverrides: {
          root: {
            borderRadius: '8px'
          }
        }
      },
      MuiDialogTitle: {
        styleOverrides: {
          root: {
            fontSize: '1.25rem',
            fontWeight: 600
          }
        }
      }
    }
  });
};

export default function ThemeRegistry({ children }) {
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  if (!mounted) {
    return null;
  }

  return (
    <NextThemeProvider attribute="class" defaultTheme="system" enableSystem>
      <InnerThemeRegistry>{children}</InnerThemeRegistry>
    </NextThemeProvider>
  );
}

function InnerThemeRegistry({ children }) {
  const { resolvedTheme } = useTheme();
  const [paletteId, setPaletteId] = useState(DEFAULT_PALETTE_ID);

  useEffect(() => {
    const readPalette = () => {
      const nextPaletteId = localStorage.getItem(PALETTE_STORAGE_KEY) || DEFAULT_PALETTE_ID;
      setPaletteId(getPalettePreset(nextPaletteId).id);
    };

    readPalette();

    const handleStorage = event => {
      if (!event.key || event.key === PALETTE_STORAGE_KEY) {
        readPalette();
      }
    };

    window.addEventListener('storage', handleStorage);
    window.addEventListener('cudaweb-palette-change', readPalette);

    return () => {
      window.removeEventListener('storage', handleStorage);
      window.removeEventListener('cudaweb-palette-change', readPalette);
    };
  }, []);

  const theme = getTheme(resolvedTheme === 'dark' ? 'dark' : 'light', paletteId);

  return (
    <ThemeProvider theme={theme}>
      <CssBaseline />
      {children}
    </ThemeProvider>
  );
}
