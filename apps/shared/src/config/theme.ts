import { createContext, useContext } from 'react';
import { Platform } from 'react-native';
import { createTheme, css } from 'styled-components/native';
import { baseColors, lightColors, type ThemeColors } from './colors';

// Leaves are placeholders resolved against the nearest ThemeProvider at render time, so styles follow live theme changes.
export const themeTokens = createTheme({ colors: lightColors });

const LANDSCAPE_BREAKPOINT = 450;

const breakpointNumbers = {
  xs: 480,
  sm: 768,
  md: 1024,
  lg: 1280,
  xl: 1440,
};

const breakpoints = {
  sm: `@media (min-width: ${breakpointNumbers.sm}px) and (min-height: ${LANDSCAPE_BREAKPOINT}px)`,
  md: `@media (min-width: ${breakpointNumbers.md}px)`,
  lg: `@media (min-width: ${breakpointNumbers.lg}px)`,
} as const;

const family = {
  title: 'Lora, serif',
  body: 'Lato, sans-serif',
} as const;

const fontSize = {
  xs: '0.75rem',
  sm: '0.875rem',
  base: '1rem',
  md: '1rem',
  lg: '1.25rem',
  xl: '1.5rem',
  '2xl': '2rem',
  '3xl': '2.25rem',
  '4xl': '2.625rem',
} as const;

type FontSize = (typeof fontSize)[keyof typeof fontSize];

// Native percentages use the inherited font size, so resolve the line height in rem.
const lineHeight = (size: FontSize, ratio: number) => `${parseFloat(size) * ratio}rem`;

const heading = (size: FontSize, ratio: number) => css`
  font-family: ${family.title};
  font-size: ${size};
  font-weight: 600;
  line-height: ${lineHeight(size, ratio)};
`;

const body = (size: FontSize, ratio: number, spacing?: string, weight?: number) => css`
  font-family: ${family.body};
  font-size: ${size};
  ${
    weight &&
    css`
      font-weight: ${weight};
    `
  }
  line-height: ${lineHeight(size, ratio)};
  ${
    spacing &&
    css`
      letter-spacing: ${spacing};
    `
  }
`;

export const theme = {
  family,
  fontSize,
  spacing: {
    50: '2px',
    100: '4px',
    150: '6px',
    200: '8px',
    300: '12px',
    400: '16px',
    600: '24px',
    800: '32px',
    1000: '40px',
    1200: '48px',
  },
  radius: {
    100: '4px',
    150: '6px',
    200: '8px',
    300: '12px',
    400: '16px',
    600: '24px',
    800: '32px',
    1000: '40px',
    full: '999px',
  },
  borderWeight: {
    25: '1px',
    50: '2px',
    100: '4px',
  },
  text: {
    displayXL: heading(fontSize['4xl'], 1.15),
    displayL: heading(fontSize['3xl'], 1.15),
    H1: heading(fontSize['2xl'], 1.2),
    H2: heading(fontSize.xl, 1.25),
    H3: heading(fontSize.lg, 1.35),
    L: body(fontSize.lg, 1.6),
    M: body(fontSize.base, 1.6),
    S: body(fontSize.sm, 1.45),
    button: body(fontSize.base, 1.5, '0.3px', 700),
    label: body(fontSize.sm, 1.2, '0.3px', 700),
    caption: body(fontSize.xs, 1.4, '0.25px'),
    formLabel: body(fontSize.xs, 1.4, '0.25px', 700),
    formPlaceholder: body(fontSize.base, 1.5, '0.3px'),
    formMessage: body(fontSize.sm, 1.4, '0.25px'),
  },
  zIndex: {
    fullPageLoader: 10000,
    toast: 1500,
    dropdown: 1100,
    modal: 1000,
    banner: 100,
    raised: 10,
    base: 0,
    below: -10,
    bg: -1000,
  },
  colors: themeTokens.colors,
  baseColors,
  breakpointNumbers,
  breakpoints,
} as const;

// styled-components passes outline-offset to native views as a string, which crashes focused Android (TV) views.
export const outlineOffset = (value: string) => (Platform.OS === 'web' ? `outline-offset: ${value};` : '');

export type ThemeMode = 'light' | 'dark' | 'system';

type ThemeModeContextType = {
  mode: ThemeMode;
  setMode: (mode: ThemeMode) => void;
  scheme: 'light' | 'dark';
  colors: ThemeColors;
};

export const ThemeModeContext = createContext<ThemeModeContextType>({
  mode: 'system',
  setMode: () => {},
  scheme: 'light',
  colors: lightColors,
});

export const useThemeMode = () => useContext(ThemeModeContext);

// Real color values for props that bypass styled templates (icon colors, placeholderTextColor, inline styles).
export const useThemeColors = () => useContext(ThemeModeContext).colors;
