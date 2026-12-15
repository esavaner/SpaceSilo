import { forwardRef, type ReactNode } from 'react';
import { type ViewInstance, type PressableProps } from 'react-native';
import styled, { css } from 'styled-components/native';
import { outlineOffset, theme } from '../config/theme';
import { pressableFocus, useNativeInteraction } from './component-utils';
import { Text } from './text';

type StyledProps = {
  $active: boolean;
  $bordered: boolean;
  $disabled: boolean;
  $pressable: boolean;
  $selected: boolean;
};

const Container = styled.Pressable<StyledProps>`
  flex-direction: row;
  align-items: center;
  gap: ${theme.spacing[300]};
  padding: ${({ $bordered }) => ($bordered ? theme.spacing[400] : '0px')};
  border-width: ${({ $bordered }) => ($bordered ? theme.borderWeight[25] : '0px')};
  border-color: ${({ $selected }) => ($selected ? theme.colors.primary.inverted : theme.colors.neutral.base)};
  border-radius: ${theme.radius[200]};
  background-color: ${({ $bordered, $selected }) =>
    !$bordered ? 'transparent' : $selected ? theme.colors.surface.stronger : theme.colors.surface.medium};

  ${({ $disabled, $pressable }) =>
    $pressable &&
    !$disabled &&
    css`
      cursor: pointer;

      &:hover {
        background-color: ${theme.colors.surface.stronger};
      }

      &:focus-visible {
        outline: 2px solid ${theme.colors.neutral.active};
        ${outlineOffset('2px')}
      }
    `}

  ${({ $active, $disabled, $pressable }) =>
    $active &&
    !$disabled &&
    $pressable &&
    css`
      background-color: ${theme.colors.surface.stronger};
    `}
`;

const Leading = styled.View`
  flex-shrink: 0;
`;

const Content = styled.View`
  flex: 1;
  gap: ${theme.spacing[100]};
`;

const Trailing = styled.View`
  flex-shrink: 0;
`;

type Props = Omit<PressableProps, 'children'> & {
  bordered?: boolean;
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
      bordered = true,
      description,
      disabled,
      focusable,
      leading,
      onBlur,
      onFocus,
      onPress,
      onPressIn,
      onPressOut,
      selected = false,
      title,
      trailing,
      tabIndex,
      ...rest
    },
    ref
  ) => {
    const { isActive, ...interactionHandlers } = useNativeInteraction({ onFocus, onBlur, onPressIn, onPressOut });

    const interactive = !!onPress || !!rest.onLongPress;
    return (
      <Container
        {...rest}
        ref={ref}
        $active={isActive}
        $bordered={bordered}
        $disabled={!!disabled}
        $pressable={interactive}
        $selected={selected}
        disabled={disabled}
        accessible={accessible ?? interactive}
        accessibilityRole={accessibilityRole ?? (interactive ? 'button' : undefined)}
        onPress={onPress}
        {...pressableFocus(interactive && !disabled, { focusable, tabIndex })}
        accessibilityState={{
          ...accessibilityState,
          disabled: !!disabled,
          selected: selected || accessibilityState?.selected,
        }}
        {...interactionHandlers}
      >
        {leading ? <Leading>{leading}</Leading> : null}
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
        {trailing ? <Trailing>{trailing}</Trailing> : null}
      </Container>
    );
  }
);

ListRow.displayName = 'ListRow';
