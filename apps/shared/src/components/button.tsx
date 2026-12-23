import { Children, useContext, type KeyboardEventHandler, type MouseEventHandler, type ReactNode } from 'react';
import { ActivityIndicator, Platform, type GestureResponderEvent, type PressableProps } from 'react-native';
import styled, { css } from 'styled-components/native';
import { IconProvider } from '../assets/icons';
import { outlineOffset, theme, useThemeColors } from '../config/theme';
import { ModalRegion, pressableFocus, useNativeInteraction } from './component-utils';
import { TextProvider } from './text';

type Variant = 'primary' | 'secondary' | 'tertiary' | 'destructive' | 'link';
type Size = 'small' | 'medium' | 'large';

const sizes = {
  small: { height: '30px', padding: theme.spacing[200] },
  medium: { height: '40px', padding: theme.spacing[300] },
  large: { height: '46px', padding: theme.spacing[400] },
};

type StyleProps = {
  textColor: 'light' | 'default' | 'primary';
  default: ReturnType<typeof css>;
  hover: ReturnType<typeof css>;
  clicked: ReturnType<typeof css>;
};

const surface = (background: string, border = background) => css`
  background-color: ${background};
  border-color: ${border};
`;

const linkSurface = (background: string) => css`
  ${surface(background, 'transparent')}
  text-decoration: underline;
`;

const styles: Record<Variant, StyleProps> = {
  primary: {
    textColor: 'light',
    default: surface(theme.colors.primary.default),
    hover: css`
      ${surface(theme.colors.primary.hover)}
      box-shadow: 0 0 0 4px ${theme.colors.shadow.hover};
    `,
    clicked: surface(theme.colors.primary.active),
  },
  secondary: {
    textColor: 'default',
    default: surface(theme.colors.secondary.default, theme.colors.secondary.base),
    hover: surface(theme.colors.secondary.hover),
    clicked: surface(theme.colors.secondary.active),
  },
  tertiary: {
    textColor: 'primary',
    default: surface(theme.colors.tertiary.default, 'transparent'),
    hover: surface(theme.colors.tertiary.hover, 'transparent'),
    clicked: surface(theme.colors.tertiary.active, 'transparent'),
  },
  destructive: {
    textColor: 'light',
    default: surface(theme.colors.error.base),
    hover: surface(theme.colors.error.hover),
    clicked: surface(theme.colors.error.active),
  },
  link: {
    textColor: 'default',
    default: linkSurface('transparent'),
    hover: linkSurface(theme.colors.tertiary.hover),
    clicked: linkSurface(theme.colors.tertiary.active),
  },
};

type ButtonAttributes = Omit<
  React.ButtonHTMLAttributes<HTMLButtonElement>,
  'children' | 'style' | 'onClick' | 'onKeyDown' | 'disabled' | keyof PressableProps
>;
type AnchorAttributes = Omit<
  React.AnchorHTMLAttributes<HTMLAnchorElement>,
  'children' | 'style' | 'onClick' | 'onKeyDown' | 'href' | 'disabled' | keyof PressableProps
>;
type WebProps = {
  onClick?: MouseEventHandler<HTMLElement>;
  onKeyDown?: KeyboardEventHandler<HTMLElement>;
};

type CommonProps = {
  variant?: Variant;
  isIcon?: boolean;
  loading?: boolean;
  children?: ReactNode;
  size?: Size;
  center?: boolean;
} & Omit<PressableProps, 'children' | 'style'> &
  WebProps & {
    style?: PressableProps['style'];
  };

type ButtonProps = CommonProps & ButtonAttributes & { href?: undefined };
type AnchorProps = CommonProps & AnchorAttributes & { href: string };
type Props = ButtonProps | AnchorProps;

type StyledProps = {
  $variant: Variant;
  $size: Size;
  $isIcon: boolean;
  $disabled?: boolean;
  $isActive?: boolean;
  $center?: boolean;
  $sheetAction?: boolean;
  children?: ReactNode;
  style?: PressableProps['style'];
} & Omit<PressableProps, 'children' | 'style'> &
  WebProps & {
    href?: string;
    target?: string;
    rel?: string;
    download?: string | boolean;
    hrefAttrs?: { target?: string; rel?: string; download?: string | boolean };
    type?: string;
    name?: string;
    value?: string | number | readonly string[];
    form?: string;
    tabIndex?: number;
  };

const smallTextStyles = css`
  ${theme.text.S}
  letter-spacing: 0.01875rem;
`;

const StyledButton = styled.Pressable<StyledProps>`
  ${theme.text.button}
  flex-direction: row;
  align-items: center;
  justify-content: center;
  align-self: ${({ $center }) => ($center ? 'center' : 'flex-start')};
  gap: ${theme.spacing[200]};
  position: relative;
  border-width: 1px;
  border-radius: ${theme.radius[150]};

  ${({ $variant }) => styles[$variant].default}

  ${({ $size }) => $size === 'small' && smallTextStyles}
  ${({ $size, $isIcon, $sheetAction }) =>
    $isIcon
      ? css`
          width: ${sizes[$size].height};
          height: ${sizes[$size].height};
          flex-shrink: 0;
          padding: 0;
        `
      : css`
          min-height: ${sizes[$size].height};
          max-width: 100%;
          padding: 0 ${sizes[$size].padding};
          ${$sheetAction && 'min-height: 44px;'}
        `}

  ${({ $disabled, $variant }) =>
    $disabled &&
    css`
      color: ${theme.colors.text.disabled};
      ${surface($variant === 'tertiary' || $variant === 'link' ? 'transparent' : theme.colors.disabled)}
    `}

  ${({ $variant }) =>
    Platform.OS === 'web' &&
    css`
      cursor: pointer;
      transition:
        color 0.15s ease,
        background-color 0.15s ease,
        border-color 0.15s ease,
        box-shadow 0.15s ease,
        outline-color 0.01s ease 0.1s;

      &[aria-disabled='true'] {
        cursor: not-allowed;
      }

      &:hover:not([aria-disabled='true']):not(:active):not(:focus-visible) {
        ${styles[$variant].hover}
      }

      &:active:not([aria-disabled='true']),
      &:focus-visible:not([aria-disabled='true']) {
        ${styles[$variant].clicked}
      }
    `}

 &:focus-visible {
    outline: 2px solid ${theme.colors.neutral.active};
    ${outlineOffset('2px')}
  }

  ${({ $disabled, $isActive, $variant }) => (!$disabled && $isActive ? styles[$variant].clicked : '')}
`;

const ButtonText = styled.Text<{ $color: string; $size: Size; $underline?: boolean }>`
  ${theme.text.button}
  flex-shrink: 1;
  text-align: center;
  color: ${({ $color }) => $color};
  ${({ $size }) => $size === 'small' && smallTextStyles}
  ${({ $underline }) => $underline && 'text-decoration-line: underline;'}
`;

const SpinnerWrapper = styled.View<{ $active: boolean }>`
  overflow: hidden;
  height: 1.125rem;
  align-items: center;
  justify-content: center;
  transition: all 0.2s cubic-bezier(0.645, 0.045, 0.355, 1);
  ${({ $active }) =>
    $active
      ? css`
          margin-left: 0;
          width: 1.125rem;
        `
      : css`
          margin-left: -0.5rem;
          width: 0;
        `}
`;

export const Button = ({
  variant = 'primary',
  isIcon = false,
  loading,
  size = 'medium',
  children,
  center,
  style,
  href,
  disabled,
  onFocus,
  onBlur,
  onPressIn,
  onPressOut,
  onPress,
  onClick,
  onKeyDown,
  accessibilityState,
  accessibilityRole,
  accessible,
  focusable,
  tabIndex,
  ...props
}: Props) => {
  const { isActive, ...interactionHandlers } = useNativeInteraction({ onFocus, onBlur, onPressIn, onPressOut });
  const colors = useThemeColors();
  const region = useContext(ModalRegion);
  const textColor = disabled
    ? colors.text.disabled
    : styles[variant].textColor === 'primary'
      ? colors.primary.inverted
      : colors.text[styles[variant].textColor];
  const handlePress =
    onPress || (Platform.OS === 'web' && onClick)
      ? (event: GestureResponderEvent) => {
          onPress?.(event);
          if (Platform.OS === 'web') {
            onClick?.(event as unknown as React.MouseEvent<HTMLElement>);
          }
        }
      : undefined;
  const unavailable = !!disabled || !!loading;
  const spinner = loading && <ActivityIndicator size={18} color={textColor} aria-hidden />;

  return (
    <StyledButton
      {...props}
      href={Platform.OS === 'web' && !unavailable ? href : undefined}
      hrefAttrs={
        Platform.OS === 'web' && href
          ? {
              target: 'target' in props ? props.target : undefined,
              rel: 'rel' in props ? props.rel : undefined,
              download: 'download' in props ? props.download : undefined,
            }
          : undefined
      }
      $variant={variant}
      $size={size}
      $isIcon={isIcon}
      $disabled={!!disabled}
      $isActive={isActive}
      $center={center}
      $sheetAction={region === 'sheetActions'}
      disabled={unavailable}
      onPress={handlePress}
      onKeyDown={Platform.OS === 'web' ? onKeyDown : undefined}
      accessibilityRole={accessibilityRole ?? (href ? 'link' : 'button')}
      accessible={accessible ?? true}
      {...pressableFocus(!unavailable, { focusable, tabIndex })}
      accessibilityState={accessibilityState}
      aria-checked={props['aria-checked'] ?? accessibilityState?.checked}
      aria-selected={props['aria-selected'] ?? accessibilityState?.selected}
      aria-busy={loading || props['aria-busy'] || accessibilityState?.busy}
      aria-expanded={props['aria-expanded'] ?? accessibilityState?.expanded}
      style={style}
      {...interactionHandlers}
    >
      {!isIcon && (
        <SpinnerWrapper $active={!!loading} aria-hidden>
          {spinner}
        </SpinnerWrapper>
      )}
      <TextProvider color={textColor}>
        <IconProvider color={textColor}>
          {Children.map(isIcon && loading ? spinner : children, (child) =>
            typeof child === 'string' || typeof child === 'number' ? (
              <ButtonText $color={textColor} $size={size} $underline={variant === 'link'}>
                {child}
              </ButtonText>
            ) : (
              child
            )
          )}
        </IconProvider>
      </TextProvider>
    </StyledButton>
  );
};
