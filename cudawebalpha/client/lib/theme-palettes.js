export const PALETTE_STORAGE_KEY = 'cudawebPalette';

export const DEFAULT_PALETTE_ID = 'green';

export const PALETTE_PRESETS = [
  {
    id: 'green',
    name: 'Alpha Green',
    primary: { main: '#4CAF50', dark: '#388E3C', light: '#66BB6A' },
    secondary: { main: '#10B981', dark: '#059669', light: '#34D399' },
    dataViz: ['#4CAF50', '#10B981', '#F59E0B', '#EC4899', '#8B5CF6', '#F97316']
  },
  {
    id: 'blue',
    name: 'Deep Blue',
    primary: { main: '#2563EB', dark: '#1D4ED8', light: '#60A5FA' },
    secondary: { main: '#06B6D4', dark: '#0891B2', light: '#67E8F9' },
    dataViz: ['#2563EB', '#06B6D4', '#22C55E', '#F59E0B', '#EC4899', '#8B5CF6']
  },
  {
    id: 'violet',
    name: 'Violet',
    primary: { main: '#7C3AED', dark: '#6D28D9', light: '#A78BFA' },
    secondary: { main: '#DB2777', dark: '#BE185D', light: '#F9A8D4' },
    dataViz: ['#7C3AED', '#DB2777', '#2563EB', '#10B981', '#F59E0B', '#EF4444']
  },
  {
    id: 'slate',
    name: 'Slate',
    primary: { main: '#475569', dark: '#334155', light: '#94A3B8' },
    secondary: { main: '#0F766E', dark: '#115E59', light: '#5EEAD4' },
    dataViz: ['#475569', '#0F766E', '#2563EB', '#CA8A04', '#9333EA', '#DC2626']
  }
];

export function getPalettePreset(paletteId) {
  return PALETTE_PRESETS.find(palette => palette.id === paletteId) || PALETTE_PRESETS[0];
}
