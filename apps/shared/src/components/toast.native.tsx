import { cloneElement, isValidElement, useContext, type ReactNode } from 'react';
import { View } from 'react-native';
import { Toaster as SonnerToaster, toast, type ToastProps } from 'sonner-native';
import { ToastPressContext, type ToasterProps } from './toast-press';
import { Icon } from '../assets/icons';
import { theme, useThemeColors, useThemeMode } from '../config/theme';

const radius = Number.parseFloat(theme.radius[300]);
const borderWeight = Number.parseFloat(theme.borderWeight[25]);
const icons = {
  success: Icon.CircleCheckBig,
  error: Icon.OctagonExclamationPoint,
  warning: Icon.TriangleExclamationPoint,
  info: Icon.Info,
};

// Let Sonner's own tap gesture compete with its swipe gesture.
function ToastWrapper({ children, toastId }: { children: ReactNode; toastId: string | number }) {
  const { onPress, pressLabel } = useContext(ToastPressContext);
  const colors = useThemeColors();
  if (!isValidElement<ToastProps>(children)) return children;
  const { action, cancel, onPress: customPress, variant, title } = children.props;
  if (variant === 'loading') return children;
  const StatusIcon = icons[variant];
  const icon = children.props.icon ?? <StatusIcon size={20} color={colors[variant].default} aria-hidden />;
  if (!onPress || action || cancel || customPress) return cloneElement(children, { icon });
  const activate = () => {
    toast.dismiss(toastId);
    onPress();
  };
  return cloneElement(children, {
    onPress: activate,
    icon: (
      <View
        accessible
        accessibilityRole="button"
        accessibilityLabel={title}
        accessibilityHint={pressLabel}
        onAccessibilityTap={activate}
        accessibilityActions={[{ name: 'activate' }]}
        onAccessibilityAction={activate}
      >
        {icon}
      </View>
    ),
  });
}

export const Toaster = ({ offset, onPress, pressLabel }: ToasterProps) => {
  const colors = useThemeColors();
  const { scheme } = useThemeMode();
  const variant = (borderColor: string) => ({ borderColor, backgroundColor: colors.surface.default });

  return (
    <ToastPressContext value={{ onPress, pressLabel }}>
      <SonnerToaster
        ToastWrapper={ToastWrapper}
        position="bottom-center"
        offset={offset}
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
    </ToastPressContext>
  );
};

export { toast };
