import { forwardRef } from 'react';
import { Image, Platform, type PressableProps, type ViewInstance } from 'react-native';
import styled, { css } from 'styled-components/native';
import { contrastTextColor } from '../config/colors';
import { focusOutline, theme } from '../config/theme';
import { Text } from './text';
import { pressableFocus, useNativeInteraction } from './component-utils';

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
      box-shadow: 0 0 0 2px ${theme.colors.neutral.active};
    `}
  ${focusOutline()}
`;

const getInitials = (name?: string) => {
  if (!name) return 'N/A';
  const [first, last] = name.split(' ');
  if (!first || !last) return first ? first.charAt(0).toUpperCase() : '';
  return `${first.charAt(0)}${last.charAt(0)}`.toUpperCase();
};

export const Avatar = forwardRef<ViewInstance, Props>(
  (
    {
      src,
      alt,
      color,
      size = 'md',
      onPress,
      disabled,
      accessible,
      accessibilityLabel,
      accessibilityRole,
      accessibilityState,
      ...rest
    },
    ref
  ) => {
    const { isActive, ...interactionHandlers } = useNativeInteraction(rest);
    const Initials = size === 'lg' ? Text.H1 : size === 'md' ? Text.H3 : Text;
    const initialsColor = color ? contrastTextColor(color) : undefined;
    const isInteractive = !!onPress || !!rest.onLongPress;

    return (
      <Container
        {...rest}
        ref={ref}
        $size={size}
        $color={color}
        $active={isActive}
        onPress={onPress}
        disabled={disabled}
        accessible={accessible ?? (isInteractive || !!alt)}
        accessibilityLabel={accessibilityLabel ?? alt}
        accessibilityRole={accessibilityRole ?? (isInteractive ? 'button' : alt ? 'image' : undefined)}
        accessibilityState={{ ...accessibilityState, disabled: !!disabled }}
        {...pressableFocus(isInteractive && !disabled, rest)}
        {...interactionHandlers}
      >
        {src ? (
          <Image source={{ uri: src }} alt="" style={{ width: '100%', height: '100%' }} />
        ) : (
          <Initials color={initialsColor} role={size === 'sm' ? undefined : 'presentation'}>
            {getInitials(alt)}
          </Initials>
        )}
      </Container>
    );
  }
);

Avatar.displayName = 'Avatar';
