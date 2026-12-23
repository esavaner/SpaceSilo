import { Platform, type ViewProps } from 'react-native';
import styled, { css } from 'styled-components/native';
import { outlineOffset, theme } from '../config/theme';
import { useNativeInteraction, webGroupNavigation, webSpaceActivation } from './component-utils';
import { Text } from './text';

type StyledProps = {
  $active: boolean;
  $disabled: boolean;
  $selected: boolean;
};

const Container = styled.View`
  flex-direction: row;
  width: 100%;
  gap: ${theme.spacing[100]};
  padding: ${theme.spacing[100]};
  border-radius: ${theme.radius[200]};
  background-color: ${theme.colors.surface.medium};
`;

const TabButton = styled.Pressable<StyledProps>`
  flex: 1;
  align-items: center;
  justify-content: center;
  min-height: 40px;
  padding: ${theme.spacing[100]} ${theme.spacing[50]};
  border-radius: ${theme.radius[150]};

  cursor: pointer;
  ${
    Platform.OS === 'web' &&
    css`
      transition: background-color 0.15s ease;

      &[aria-disabled='true'] {
        cursor: not-allowed;
      }

      &:hover:not([aria-disabled='true']):not([aria-selected='true']) {
        background-color: ${theme.colors.surface.weak};
      }
    `
  }

  &:focus-visible {
    outline: 2px solid ${theme.colors.neutral.active};
    ${outlineOffset('1px')}
  }

  ${({ $active, $disabled, $selected }) =>
    !$disabled && ($active || $selected)
      ? css`
          background-color: ${$selected ? theme.colors.primary.default : theme.colors.surface.stronger};
        `
      : ''}
`;

export type TabItem = {
  accessibilityLabel?: string;
  disabled?: boolean;
  label: string;
  value: string;
};

type TabProps = {
  item: TabItem;
  onValueChange: (value: string) => void;
  selected: boolean;
  tabIndex: 0 | -1;
};

const Tab = ({ item, onValueChange, selected, tabIndex }: TabProps) => {
  const { isActive, ...interactionHandlers } = useNativeInteraction({});

  return (
    <TabButton
      $active={isActive}
      $disabled={!!item.disabled}
      $selected={selected}
      accessibilityLabel={item.accessibilityLabel ?? item.label}
      aria-selected={selected}
      disabled={item.disabled}
      focusable={!item.disabled}
      onPress={() => onValueChange(item.value)}
      role="tab"
      tabIndex={Platform.OS === 'web' ? tabIndex : undefined}
      {...webSpaceActivation}
      {...interactionHandlers}
    >
      <Text.S
        weight={selected ? 700 : 500}
        color={
          item.disabled ? theme.colors.text.disabled : selected ? theme.colors.text.light : theme.colors.text.default
        }
        center
      >
        {item.label}
      </Text.S>
    </TabButton>
  );
};

type Props = Omit<ViewProps, 'children'> & {
  items: readonly TabItem[];
  onValueChange: (value: string) => void;
  value: string;
};

export const Tabs = ({ items, onValueChange, value, ...rest }: Props) => {
  const tabStop = items.find((item) => item.value === value && !item.disabled) ?? items.find((item) => !item.disabled);

  return (
    <Container {...rest} role="tablist" {...webGroupNavigation('tab')}>
      {items.map((item) => (
        <Tab
          key={item.value}
          item={item}
          onValueChange={onValueChange}
          selected={item.value === value}
          tabIndex={item === tabStop ? 0 : -1}
        />
      ))}
    </Container>
  );
};
