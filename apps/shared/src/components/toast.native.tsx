import { Toaster as SonnerToaster, toast as serverToast, type ToasterProps } from 'sonner-native';
import { withToastHistory } from './toast-history';
import { Icon } from '../assets/icons';
import { theme, useThemeColors, useThemeMode } from '../config/theme';

const radius = Number.parseFloat(theme.radius[300]);
const borderWeight = Number.parseFloat(theme.borderWeight[25]);

export const Toaster = ({ closeButton, icons, richColors, theme: themeProp, toastOptions, ...rest }: ToasterProps) => {
  const colors = useThemeColors();
  const { scheme } = useThemeMode();
  const variant = (kind: 'success' | 'error' | 'warning' | 'info' | 'loading') => ({
    borderColor: colors[kind === 'loading' ? 'info' : kind].default,
    backgroundColor: colors.surface.default,
    ...toastOptions?.[kind],
  });

  return (
    <SonnerToaster
      {...rest}
      closeButton={closeButton}
      icons={{
        success: <Icon.CircleCheckBig size={20} color={colors.success.default} aria-hidden />,
        error: <Icon.OctagonExclamationPoint size={20} color={colors.error.default} aria-hidden />,
        warning: <Icon.TriangleExclamationPoint size={20} color={colors.warning.default} aria-hidden />,
        info: <Icon.Info size={20} color={colors.info.default} aria-hidden />,
        ...icons,
      }}
      richColors={richColors ?? true}
      theme={themeProp ?? scheme}
      toastOptions={{
        ...toastOptions,
        style: {
          borderRadius: radius,
          borderWidth: borderWeight,
          borderColor: colors.neutral.base,
          backgroundColor: colors.surface.default,
          ...toastOptions?.style,
        },
        titleStyle: { color: colors.text.default, ...toastOptions?.titleStyle },
        descriptionStyle: { color: colors.text.default, ...toastOptions?.descriptionStyle },
        actionButtonStyle: {
          borderRadius: radius,
          borderColor: colors.primary.default,
          backgroundColor: colors.primary.default,
          ...toastOptions?.actionButtonStyle,
        },
        actionButtonTextStyle: {
          color: colors.text.light,
          ...toastOptions?.actionButtonTextStyle,
        },
        cancelButtonTextStyle: {
          color: colors.text.secondary,
          ...toastOptions?.cancelButtonTextStyle,
        },
        success: variant('success'),
        error: variant('error'),
        warning: variant('warning'),
        info: variant('info'),
        loading: variant('loading'),
      }}
    />
  );
};

export { serverToast };
export const toast = withToastHistory(serverToast);
export { subscribeToasts, recordToast, type ToastMessage } from './toast-history';
export type { ToasterProps } from 'sonner-native';
