export const baseColors = {
  base: {
    white: '#ffffff',
    white20: '#ffffff33',
    black: '#000000',
    black80: '#000000cc',
  },
  teal: {
    50: '#f4fbfa',
    100: '#eef8f6',
    200: '#c0e2de',
    300: '#97c8c1',
    400: '#6aaa9f',
    500: '#448b7e',
    600: '#307467',
    700: '#235a50',
    800: '#0d2a25',
    900: '#0d2a25',
  },
  brown: {
    50: '#fdfbf9',
    100: '#f7f3f0',
    200: '#f0efeb',
    300: '#e6dfda',
    400: '#c8beb8',
    500: '#a99b93',
    600: '#8c7e76',
    700: '#6b5d55',
    750: '#50443e',
    800: '#3f2c26',
    900: '#2f2520',
  },
  blush: {
    50: '#fef9f7',
    100: '#fdf6f4',
    200: '#f5e7e2',
    300: '#edd3c9',
    400: '#e5beb0',
    500: '#d4907e',
    600: '#c26b54',
    700: '#9c4a35',
    800: '#6b2e1f',
    900: '#3d1a10',
  },
  slate: {
    50: '#f8f9fb',
    100: '#eeeff2',
    200: '#e5e7eb',
    300: '#d0d5de',
    400: '#b8bfcc',
    500: '#99a1af',
    600: '#4b5a6e',
    700: '#2e3a4e',
    800: '#1c2333',
    900: '#0f1117',
  },
  grey: {
    50: '#fafafa',
    100: '#f5f5f5',
    200: '#e5e5e5',
    300: '#d4d4d4',
    400: '#a3a3a3',
    500: '#737373',
    600: '#525252',
    700: '#404040',
    800: '#262626',
    900: '#171717',
    930: '#0f0f0f',
    950: '#0d0d0d',
  },
  green: {
    50: '#e0f4e7',
    100: '#d7f1e0',
    200: '#bce7cd',
    300: '#92d9b2',
    400: '#5fc794',
    500: '#38a77b',
    600: '#1f866f',
    700: '#10655e',
    800: '#094d4d',
    900: '#074244',
  },
  blue: {
    50: '#f1f7f9',
    100: '#e8f2f5',
    200: '#cee2ea',
    300: '#a7c6da',
    400: '#76a0c6',
    500: '#4573b0',
    600: '#294c92',
    700: '#182e74',
    800: '#0f1e5d',
    900: '#0c1955',
  },
  purple: {
    50: '#f7f4fb',
    100: '#f0eaf7',
    200: '#ddd0ee',
    300: '#c2aade',
    400: '#a17ecb',
    500: '#7f53b4',
    600: '#613a95',
    700: '#492a77',
    800: '#351d5c',
    900: '#2b1750',
  },
  yellow: {
    50: '#faf8e2',
    100: '#fbf6bd',
    200: '#feef7e',
    300: '#fedc1e',
    400: '#fdc700',
    500: '#f0b100',
    600: '#d08700',
    700: '#a65f00',
    800: '#894b00',
    900: '#733e0a',
  },
  red: {
    50: '#fefbfc',
    100: '#fceef4',
    200: '#f6d0df',
    300: '#eca2b3',
    400: '#e44a4a',
    500: '#d73e2d',
    600: '#b11e16',
    700: '#8f0e0a',
    800: '#760705',
    900: '#6c0604',
  },
} as const;

export const lightColors = {
  base: baseColors,
  perch: {
    body: baseColors.blue[500],
    breast: '#ffd33e',
    wing: '#0b2245',
    eye: baseColors.grey[930],
    shelf: baseColors.grey[930],
  },
  shadow: {
    base: 'rgba(0, 0, 0, 0.15)',
    focus: '#f5f2ef',
    hover: '#e7f1e9',
  },
  surface: {
    weak: baseColors.base.white,
    default: baseColors.brown[200],
    medium: baseColors.brown[300],
    stronger: baseColors.brown[400],
    darker: baseColors.brown[500],
    brandPrimary: baseColors.blue[500],
    gradient: {
      start: baseColors.blue[500],
      end: baseColors.blue[400],
    },
  },
  overlay: `${baseColors.brown[900]}cc`,
  primary: {
    default: baseColors.blue[500],
    hover: baseColors.blue[600],
    active: baseColors.blue[700],
    inverted: baseColors.blue[500],
  },
  secondary: {
    default: 'transparent',
    base: baseColors.blue[500],
    hover: baseColors.blue[200],
    active: baseColors.blue[300],
  },
  tertiary: {
    default: baseColors.base.white,
    hover: baseColors.slate[100],
    active: baseColors.slate[300],
  },
  switchOff: baseColors.grey[500],
  activeBadge: { background: baseColors.base.white, text: baseColors.blue[600] },
  disabled: baseColors.slate[100],
  neutral: {
    default: baseColors.brown[50],
    base: baseColors.brown[300],
    hover: baseColors.brown[700],
    active: baseColors.brown[700],
  },
  success: {
    default: baseColors.green[500],
  },
  info: {
    default: baseColors.blue[500],
  },
  warning: {
    default: baseColors.yellow[500],
  },
  error: {
    default: baseColors.red[600],
    base: baseColors.red[500],
    hover: baseColors.red[600],
    active: baseColors.red[700],
  },
  text: {
    default: baseColors.brown[900],
    success: baseColors.green[700],
    warning: baseColors.yellow[800],
    error: baseColors.red[600],
    inverted: baseColors.base.white,
    secondary: baseColors.brown[750],
    assistive: baseColors.brown[700],
    disabled: baseColors.slate[600],
    muted: baseColors.slate[600],
    light: baseColors.base.white,
  },
};

type Palette<T> = { [K in keyof T]: T[K] extends string ? string : Palette<T[K]> };
export type ThemeColors = Palette<typeof lightColors>;

export const darkColors: ThemeColors = {
  ...lightColors,
  perch: { ...lightColors.perch, shelf: baseColors.brown[50] },
  shadow: {
    base: 'rgba(0, 0, 0, 0.15)',
    focus: 'rgba(223, 221, 221, 0.15)',
    hover: 'rgba(223, 221, 221, 0.15)',
  },
  surface: {
    weak: baseColors.grey[900],
    default: baseColors.grey[930],
    medium: baseColors.grey[800],
    stronger: baseColors.grey[700],
    darker: baseColors.grey[600],
    brandPrimary: baseColors.blue[500],
    gradient: {
      start: baseColors.blue[700],
      end: baseColors.blue[600],
    },
  },
  overlay: baseColors.base.black80,
  primary: {
    default: baseColors.blue[600],
    hover: baseColors.blue[700],
    active: baseColors.blue[800],
    inverted: baseColors.blue[400],
  },
  secondary: {
    default: 'transparent',
    base: baseColors.blue[500],
    hover: baseColors.blue[600],
    active: baseColors.blue[700],
  },
  tertiary: {
    default: baseColors.grey[900],
    hover: baseColors.slate[800],
    active: baseColors.slate[700],
  },
  switchOff: baseColors.brown[600],
  disabled: baseColors.slate[800],
  neutral: {
    default: baseColors.brown[900],
    base: baseColors.brown[600],
    hover: baseColors.brown[300],
    active: baseColors.brown[300],
  },
  success: {
    default: baseColors.green[500],
  },
  info: {
    default: baseColors.blue[600],
  },
  warning: {
    default: baseColors.yellow[500],
  },
  error: {
    default: baseColors.red[500],
    base: baseColors.red[600],
    hover: baseColors.red[700],
    active: baseColors.red[800],
  },
  text: {
    default: baseColors.brown[50],
    success: baseColors.green[500],
    warning: baseColors.yellow[500],
    error: baseColors.red[400],
    inverted: baseColors.grey[900],
    secondary: baseColors.brown[200],
    assistive: baseColors.brown[400],
    disabled: baseColors.slate[500],
    muted: baseColors.slate[400],
    light: baseColors.base.white,
  },
};

export function contrastTextColor(hex: string, backdrop: string = baseColors.base.white) {
  const alpha = hex.length === 9 ? parseInt(hex.slice(7), 16) / 255 : 1;
  function linear(offset: number) {
    const channel = parseInt(hex.slice(offset, offset + 2), 16);
    const behind = parseInt(backdrop.slice(offset, offset + 2), 16);
    const srgb = (channel * alpha + behind * (1 - alpha)) / 255;
    return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  }
  const luminance = 0.2126 * linear(1) + 0.7152 * linear(3) + 0.0722 * linear(5);
  // This is where black and white have equal WCAG contrast.
  return luminance < Math.sqrt(0.05 * 1.05) - 0.05 ? baseColors.base.white : baseColors.base.black;
}
