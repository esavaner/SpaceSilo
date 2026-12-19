import type { CSSProperties } from 'react';
import { Toaster as SonnerToaster, toast as serverToast } from 'sonner';
import { withToastHistory } from './toast-history';
import { Icon } from '../assets/icons';
import { theme, useThemeColors, useThemeMode } from '../config/theme';

type ToastCssProperties = CSSProperties & Record<`--${string}`, string>;

export const Toaster = ({ offset }: { offset?: number }) => {
  const colors = useThemeColors();
  const { scheme } = useThemeMode();
  const themedStyle: ToastCssProperties = {
    fontFamily: theme.family.body,
    '--border-radius': theme.radius[300],
    '--normal-bg': colors.surface.default,
    '--normal-border': colors.neutral.base,
    '--normal-text': colors.text.default,
    '--success-bg': colors.surface.default,
    '--success-border': colors.success.default,
    '--success-text': colors.text.default,
    '--info-bg': colors.surface.default,
    '--info-border': colors.info.default,
    '--info-text': colors.text.default,
    '--warning-bg': colors.surface.default,
    '--warning-border': colors.warning.default,
    '--warning-text': colors.text.default,
    '--error-bg': colors.surface.default,
    '--error-border': colors.error.default,
    '--error-text': colors.text.default,
  };

  return (
    <SonnerToaster
      position="bottom-center"
      offset={offset}
      mobileOffset={offset ? { bottom: offset } : undefined}
      icons={{
        success: <Icon.CircleCheckBig size={20} color={colors.success.default} aria-hidden />,
        error: <Icon.OctagonExclamationPoint size={20} color={colors.error.default} aria-hidden />,
        warning: <Icon.TriangleExclamationPoint size={20} color={colors.warning.default} aria-hidden />,
        info: <Icon.Info size={20} color={colors.info.default} aria-hidden />,
        close: <Icon.X size={14} color={colors.text.secondary} aria-hidden />,
      }}
      richColors
      style={themedStyle}
      theme={scheme}
      toastOptions={{
        style: {
          borderRadius: theme.radius[300],
          fontFamily: theme.family.body,
        },
        actionButtonStyle: {
          color: colors.text.light,
          background: colors.primary.default,
          borderRadius: theme.radius[200],
        },
        cancelButtonStyle: {
          color: colors.text.secondary,
          background: colors.surface.stronger,
          borderRadius: theme.radius[200],
        },
      }}
    />
  );
};

export { serverToast };
export const toast = withToastHistory(serverToast);
export { subscribeToasts, recordToast } from './toast-history';
