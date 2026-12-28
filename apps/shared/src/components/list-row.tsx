import { forwardRef, type ReactNode } from 'react';
import { type ViewInstance, type PressableProps } from 'react-native';
import styled, { css } from 'styled-components/native';
import { focusOutline, theme } from '../config/theme';
import { usePressableInteraction } from './component-utils';
import { Text } from './text';

type StyledProps = {
  $active: boolean;
  $padded: boolean;
  $disabled: boolean;
  $pressable: boolean;
  $selected: boolean;
};

const Container = styled.Pressable<StyledProps>`
  flex-direction: row;
  align-items: center;
  gap: ${theme.spacing[300]};
  padding: ${({ $padded }) => ($padded ? theme.spacing[400] : '0px')};
  border-radius: ${theme.radius[200]};
  background-color: ${({ $padded, $selected }) =>
    $selected ? theme.colors.secondary.default : $padded ? theme.colors.surface.weak : 'transparent'};

  ${({ $disabled, $pressable }) =>
    $pressable &&
    !$disabled &&
    css`
      cursor: pointer;

      &:hover,
      &:active {
        background-color: ${theme.colors.surface.stronger};
      }

      ${focusOutline('-2px')}
    `}

  ${({ $active, $disabled, $pressable }) =>
    $active &&
    !$disabled &&
    $pressable &&
    css`
      background-color: ${theme.colors.surface.stronger};
    `}
`;

const Accessory = styled.View`
  flex-shrink: 0;
`;

const Content = styled.View`
  flex: 1;
  min-width: 0;
  gap: ${theme.spacing[100]};
`;

type Props = Omit<PressableProps, 'children'> & {
  padded?: boolean;
  description?: ReactNode;
  leading?: ReactNode;
  selected?: boolean;
  title: ReactNode;
  trailing?: ReactNode;
};

export const ListRow = forwardRef<ViewInstance, Props>(
  (
    {
      accessibilityState,
      accessibilityRole,
      accessible,
      padded = true,
      description,
      disabled,
      leading,
      onPress,
      selected = false,
      title,
      trailing,
      ...rest
    },
    ref
  ) => {
    const interactive = !!onPress || !!rest.onLongPress;
    const interaction = usePressableInteraction(interactive && !disabled, rest);
    return (
      <Container
        {...rest}
        ref={ref}
        $padded={padded}
        $disabled={!!disabled}
        $pressable={interactive}
        $selected={selected}
        disabled={disabled}
        accessible={accessible ?? interactive}
        accessibilityRole={accessibilityRole ?? (interactive ? 'button' : undefined)}
        onPress={onPress}
        accessibilityState={{
          ...accessibilityState,
          disabled: !!disabled,
          selected: selected || accessibilityState?.selected,
        }}
        {...interaction}
      >
        {leading ? <Accessory>{leading}</Accessory> : null}
        <Content>
          {typeof title === 'string' || typeof title === 'number' ? <Text.M weight={600}>{title}</Text.M> : title}
          {description ? (
            typeof description === 'string' || typeof description === 'number' ? (
              <Text.S color={theme.colors.text.secondary}>{description}</Text.S>
            ) : (
              description
            )
          ) : null}
        </Content>
        {trailing ? <Accessory>{trailing}</Accessory> : null}
      </Container>
    );
  }
);

ListRow.displayName = 'ListRow';
