import { Toaster as SonnerToaster, toast as serverToast } from 'sonner-native';
import { withToastHistory } from './toast-history';
import { Icon } from '../assets/icons';
import { theme, useThemeColors, useThemeMode } from '../config/theme';

const radius = Number.parseFloat(theme.radius[300]);
const borderWeight = Number.parseFloat(theme.borderWeight[25]);

export const Toaster = ({ offset }: { offset?: number }) => {
  const colors = useThemeColors();
  const { scheme } = useThemeMode();
  const variant = (borderColor: string) => ({ borderColor, backgroundColor: colors.surface.default });

  return (
    <SonnerToaster
      position="bottom-center"
      offset={offset}
      icons={{
        success: <Icon.CircleCheckBig size={20} color={colors.success.default} aria-hidden />,
        error: <Icon.OctagonExclamationPoint size={20} color={colors.error.default} aria-hidden />,
        warning: <Icon.TriangleExclamationPoint size={20} color={colors.warning.default} aria-hidden />,
        info: <Icon.Info size={20} color={colors.info.default} aria-hidden />,
      }}
      richColors
      theme={scheme}
      toastOptions={{
        style: {
          borderRadius: radius,
          borderWidth: borderWeight,
          borderColor: colors.neutral.base,
          backgroundColor: colors.surface.default,
        },
        titleStyle: { color: colors.text.default },
        descriptionStyle: { color: colors.text.default },
        actionButtonStyle: {
          borderRadius: radius,
          borderColor: colors.primary.default,
          backgroundColor: colors.primary.default,
        },
        actionButtonTextStyle: { color: colors.text.light },
        cancelButtonTextStyle: { color: colors.text.secondary },
        success: variant(colors.success.default),
        error: variant(colors.error.default),
        warning: variant(colors.warning.default),
        info: variant(colors.info.default),
        loading: variant(colors.info.default),
      }}
    />
  );
};

export { serverToast };
export const toast = withToastHistory(serverToast);
export { subscribeToasts, recordToast } from './toast-history';
