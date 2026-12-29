import { baseColors, lightColors } from '../../../shared/src/config/colors';

export const theme = {
  baseColors,
  colors: lightColors,
  breakpointNumbers: { sm: 768, md: 1024 },
  radius: { 100: '4px' },
  spacing: { 300: '12px', 400: '16px' },
  borderWeight: {},
  zIndex: {},
};
export const useThemeColors = () => lightColors;
export const focusOutline = () => '';

const EmptyIcon = () => null;
export const Icon = new Proxy({}, { get: () => EmptyIcon });
