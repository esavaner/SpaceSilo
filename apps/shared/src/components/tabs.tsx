import { I18nManager, Platform, type ViewProps } from 'react-native';
import Animated, { steps, useReducedMotion } from 'react-native-reanimated';
import styled, { css } from 'styled-components/native';
import { focusOutline, theme, useThemeColors } from '../config/theme';
import { useNativeInteraction, webGroupNavigation, webSpaceActivation } from './component-utils';
import { Text } from './text';

const Container = styled.View`
  flex-direction: row;
  width: 100%;
  gap: ${theme.spacing[100]};
  padding: ${theme.spacing[100]};
  border-radius: ${theme.radius[200]};
  background-color: ${theme.colors.surface.medium};
`;

// Each slot includes half the gap on either side, so one slot is exactly one tab step.
const Rail = styled.View`
  position: absolute;
  top: ${theme.spacing[100]};
  bottom: ${theme.spacing[100]};
  left: ${theme.spacing[50]};
  right: ${theme.spacing[50]};
`;

const Highlight = styled.View`
  flex: 1;
  margin: 0 ${theme.spacing[50]};
  border-radius: ${theme.radius[150]};
  background-color: ${theme.colors.primary.default};
`;

const TabLabel = Animated.createAnimatedComponent(Text.S);
const switchAtMidpoint = steps(2, 'jump-none');

const TabButton = styled.Pressable<{ $active: boolean }>`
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
      &[aria-disabled='true'] {
        cursor: not-allowed;
      }

      &:hover:not([aria-disabled='true']):not([aria-selected='true']) {
        background-color: ${theme.colors.surface.weak};
      }
    `
  }

  ${focusOutline('1px')}

  ${({ $active }) =>
    $active &&
    css`
      background-color: ${theme.colors.surface.stronger};
    `}
`;

export type TabItem = {
  accessibilityLabel?: string;
  disabled?: boolean;
  label: string;
  value: string;
};

type TabProps = {
  duration: number;
  item: TabItem;
  onValueChange: (value: string) => void;
  selected: boolean;
  tabIndex: 0 | -1;
};

const Tab = ({ duration, item, onValueChange, selected, tabIndex }: TabProps) => {
  const { isActive, ...interactionHandlers } = useNativeInteraction();
  const { text } = useThemeColors();

  return (
    <TabButton
      $active={isActive && !item.disabled && !selected}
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
      <TabLabel
        weight={selected ? 700 : 500}
        center
        style={{
          color: item.disabled ? text.disabled : selected ? text.light : text.default,
          transitionProperty: 'color',
          transitionDuration: duration,
          transitionTimingFunction: switchAtMidpoint,
        }}
      >
        {item.label}
      </TabLabel>
    </TabButton>
  );
};

type Props = Omit<ViewProps, 'children'> & {
  items: readonly TabItem[];
  onValueChange: (value: string) => void;
  value: string;
};

export const Tabs = ({ items, onValueChange, value, ...rest }: Props) => {
  const selected = items.findIndex((item) => item.value === value && !item.disabled);
  const tabStop = selected < 0 ? items.findIndex((item) => !item.disabled) : selected;
  const duration = useReducedMotion() ? 0 : 190;
  const direction = I18nManager.isRTL ? -1 : 1;

  return (
    <Container {...rest} role="tablist" {...webGroupNavigation('tab')}>
      {selected >= 0 && (
        <Rail pointerEvents="none" aria-hidden>
          <Animated.View
            style={{
              width: `${100 / items.length}%`,
              height: '100%',
              transform: [{ translateX: `${selected * direction * 100}%` }],
              transitionProperty: 'transform',
              transitionDuration: duration,
              transitionTimingFunction: 'ease-in-out',
            }}
          >
            <Highlight />
          </Animated.View>
        </Rail>
      )}
      {items.map((item, index) => (
        <Tab
          key={item.value}
          duration={duration}
          item={item}
          onValueChange={onValueChange}
          selected={item.value === value}
          tabIndex={index === tabStop ? 0 : -1}
        />
      ))}
    </Container>
  );
};
