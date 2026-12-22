import { useContext, type CSSProperties } from 'react';
import { Toaster as SonnerToaster, toast as sonner, type ExternalToast } from 'sonner';
import { ToastPressContext, type ToasterProps } from './toast-press';
import { Icon } from '../assets/icons';
import { theme, useThemeColors, useThemeMode } from '../config/theme';

type ToastCssProperties = CSSProperties & Record<`--${string}`, string>;

// Sonner makes each toast focusable but only exposes click handlers on action buttons.
// Attach to that existing focus target so the icon, text and padding all work as one button.
function ToastTitle({ title, dismiss }: { title: string; dismiss: () => void }) {
  const { onPress, pressLabel } = useContext(ToastPressContext);
  if (!onPress) return title;
  const attach = (node: HTMLSpanElement | null) => {
    const item = node?.closest<HTMLElement>('[data-sonner-toast]');
    if (!item) return;
    item.setAttribute('role', 'button');
    if (pressLabel) item.setAttribute('aria-description', pressLabel);
    const activate = () => {
      if (item.dataset.removed === 'true' || item.dataset.swipeOut === 'true') return;
      dismiss();
      onPress();
    };
    const keyDown = (event: KeyboardEvent) => {
      if (event.target !== item || (event.key !== 'Enter' && event.key !== ' ')) return;
      event.preventDefault();
      if (!event.repeat) activate();
    };
    // Pointer capture can deliver a click even after a drag snaps back into place.
    let start: PointerEvent | undefined;
    const pointerDown = (event: PointerEvent) => {
      start = event;
    };
    const click = (event: MouseEvent) => {
      if (event.target instanceof Element && event.target.closest('button, a')) return;
      if (event.detail && start && Math.hypot(event.clientX - start.clientX, event.clientY - start.clientY) > 8) return;
      activate();
    };
    item.addEventListener('pointerdown', pointerDown);
    item.addEventListener('keydown', keyDown);
    item.addEventListener('click', click);
    return () => {
      item.removeEventListener('pointerdown', pointerDown);
      item.removeEventListener('keydown', keyDown);
      item.removeEventListener('click', click);
      item.removeAttribute('role');
      item.removeAttribute('aria-description');
    };
  };
  return <span ref={attach}>{title}</span>;
}

function show(tone: 'success' | 'error' | 'info' | 'warning') {
  return (title: string, options?: ExternalToast) => {
    const dismiss = () => sonner.dismiss(id);
    const id = sonner[tone](<ToastTitle title={title} dismiss={dismiss} />, options);
    return id;
  };
}

export const toast = Object.assign(sonner.bind(null), sonner, {
  success: show('success'),
  error: show('error'),
  info: show('info'),
  warning: show('warning'),
});

export const Toaster = ({ offset, onPress, pressLabel }: ToasterProps) => {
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
    <ToastPressContext value={{ onPress, pressLabel }}>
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
            cursor: onPress ? 'pointer' : undefined,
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
    </ToastPressContext>
  );
};
