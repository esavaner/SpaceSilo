import { forwardRef } from 'react';
import { Image, Platform, type PressableProps, type View } from 'react-native';
import styled, { css } from 'styled-components/native';
import { outlineOffset, theme } from '../config/theme';
import { Text } from './text';
import { useNativeInteraction } from './component-utils';

type Props = PressableProps & {
  src?: string;
  alt?: string;
  size?: 'sm' | 'md' | 'lg';
  color?: string;
};

const dimensions = { sm: 32, md: 48, lg: 80 } as const;

const Container = styled.Pressable<{ $size: keyof typeof dimensions; $color?: string; $active: boolean }>`
  width: ${({ $size }) => dimensions[$size]}px;
  height: ${({ $size }) => dimensions[$size]}px;
  border-radius: ${theme.radius.full};
  align-items: center;
  justify-content: center;
  overflow: hidden;
  background-color: ${({ $color }) => $color ?? theme.colors.surface.stronger};
  ${({ $active }) =>
    $active &&
    Platform.OS !== 'web' &&
    css`
      box-shadow: 0 0 0 2px ${theme.colors.border.input.active};
    `}
  &:focus-visible {
    outline: 2px solid ${theme.colors.border.input.active};
    ${outlineOffset('2px')}
  }
`;

export const getInitials = (name?: string) => {
  if (!name) return 'N/A';
  const [first, last] = name.split(' ');
  if (!first || !last) return first ? first.charAt(0).toUpperCase() : '';
  return `${first.charAt(0)}${last.charAt(0)}`.toUpperCase();
};

export const Avatar = forwardRef<View, Props>(
  (
    {
      src,
      alt,
      color,
      size = 'md',
      onPress,
      onFocus,
      onBlur,
      onPressIn,
      onPressOut,
      disabled,
      accessible,
      accessibilityLabel,
      accessibilityRole,
      accessibilityState,
      focusable,
      tabIndex,
      ...rest
    },
    ref
  ) => {
    const { isActive, ...interactionHandlers } = useNativeInteraction({ onFocus, onBlur, onPressIn, onPressOut });
    const isInteractive = !!onPress;

    return (
      <Container
        {...rest}
        ref={ref}
        $size={size}
        $color={color}
        $active={isActive}
        onPress={onPress}
        disabled={disabled}
        accessible={accessible ?? isInteractive}
        accessibilityLabel={accessibilityLabel ?? (isInteractive ? alt : undefined)}
        accessibilityRole={accessibilityRole ?? (isInteractive ? 'button' : undefined)}
        accessibilityState={{ ...accessibilityState, disabled: !!disabled }}
        focusable={focusable ?? (isInteractive && !disabled)}
        tabIndex={tabIndex ?? (isInteractive && !disabled ? undefined : -1)}
        {...interactionHandlers}
      >
        {src ? (
          <Image source={{ uri: src }} alt={alt} style={{ width: '100%', height: '100%' }} />
        ) : size === 'lg' ? (
          <Text.H1>{getInitials(alt)}</Text.H1>
        ) : size === 'md' ? (
          <Text.H3>{getInitials(alt)}</Text.H3>
        ) : (
          <Text>{getInitials(alt)}</Text>
        )}
      </Container>
    );
  }
);

Avatar.displayName = 'Avatar';
