import { I18nManager, Platform, type ViewProps } from 'react-native';
import Animated, { steps, useReducedMotion } from 'react-native-reanimated';
import styled, { css } from 'styled-components/native';
import { focusOutline, theme, useThemeColors } from '../config/theme';
import { useNativeInteraction, webGroupNavigation, webSpaceActivation } from './component-utils';
import { Text } from './text';

type Direction = { $vertical: boolean };

const Container = styled.View<Direction>`
  flex-direction: ${({ $vertical }) => ($vertical ? 'column' : 'row')};
  width: 100%;
  gap: ${theme.spacing[100]};
  padding: ${theme.spacing[100]};
  border-radius: ${theme.radius[200]};
  background-color: ${theme.colors.surface.medium};
`;

// Each slot includes half the gap on either side, so one slot is exactly one tab step.
const Rail = styled.View<Direction>`
  position: absolute;
  top: ${({ $vertical }) => theme.spacing[$vertical ? 50 : 100]};
  bottom: ${({ $vertical }) => theme.spacing[$vertical ? 50 : 100]};
  left: ${({ $vertical }) => theme.spacing[$vertical ? 100 : 50]};
  right: ${({ $vertical }) => theme.spacing[$vertical ? 100 : 50]};
`;

const Highlight = styled.View<Direction>`
  flex: 1;
  margin: ${({ $vertical }) => ($vertical ? `${theme.spacing[50]} 0` : `0 ${theme.spacing[50]}`)};
  border-radius: ${theme.radius[150]};
  background-color: ${theme.colors.primary.default};
`;

const TabLabel = Animated.createAnimatedComponent(Text.S);
const VerticalLabel = Animated.createAnimatedComponent(Text.L);
const switchAtMidpoint = steps(2, 'jump-none');

const TabButton = styled.Pressable<Direction & { $active: boolean; $selected: boolean }>`
  justify-content: center;
  ${({ $vertical }) =>
    $vertical
      ? css`
          height: 56px;
          padding: 0 ${theme.spacing[400]};
        `
      : css`
          flex: 1;
          align-items: center;
          min-height: 40px;
          padding: ${theme.spacing[100]} ${theme.spacing[50]};
        `}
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

  ${({ $active, $selected }) =>
    $active &&
    !$selected &&
    css`
      background-color: ${theme.colors.surface.stronger};
    `}
  ${({ $active, $vertical }) =>
    Platform.isTV &&
    $vertical &&
    css`
      border: 2px solid ${$active ? theme.colors.text.default : 'transparent'};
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
  vertical: boolean;
};

const Tab = ({ duration, item, onValueChange, selected, tabIndex, vertical }: TabProps) => {
  const select = () => onValueChange(item.value);
  const { isActive, ...interactionHandlers } = useNativeInteraction({
    onFocus: vertical && Platform.isTV && !selected && !item.disabled ? select : undefined,
  });
  const { text } = useThemeColors();
  const Label = vertical ? VerticalLabel : TabLabel;

  return (
    <TabButton
      $vertical={vertical}
      $active={isActive && !item.disabled}
      $selected={selected}
      accessibilityLabel={item.accessibilityLabel ?? item.label}
      aria-selected={selected}
      disabled={item.disabled}
      focusable={!item.disabled}
      onPress={select}
      role="tab"
      tabIndex={Platform.OS === 'web' ? tabIndex : undefined}
      {...webSpaceActivation}
      {...interactionHandlers}
    >
      <Label
        weight={selected ? 700 : 500}
        center={!vertical}
        numberOfLines={vertical ? 1 : undefined}
        style={{
          color: item.disabled ? text.disabled : selected ? text.light : text.default,
          transitionProperty: 'color',
          transitionDuration: duration,
          transitionTimingFunction: switchAtMidpoint,
        }}
      >
        {item.label}
      </Label>
    </TabButton>
  );
};

type Props = Omit<ViewProps, 'children'> & {
  items: readonly TabItem[];
  orientation?: 'horizontal' | 'vertical';
  onValueChange: (value: string) => void;
  value: string;
};

export const Tabs = ({ items, onValueChange, value, orientation = 'horizontal', ...rest }: Props) => {
  const selected = items.findIndex((item) => item.value === value && !item.disabled);
  const tabStop = selected < 0 ? items.findIndex((item) => !item.disabled) : selected;
  const duration = useReducedMotion() ? 0 : 190;
  const direction = I18nManager.isRTL ? -1 : 1;
  const vertical = orientation === 'vertical';
  const slot = `${100 / items.length}%` as const;

  return (
    <Container
      {...rest}
      role="tablist"
      aria-orientation={orientation}
      $vertical={vertical}
      {...webGroupNavigation('tab', orientation)}
    >
      {selected >= 0 && (
        <Rail $vertical={vertical} pointerEvents="none" aria-hidden>
          <Animated.View
            style={{
              width: vertical ? '100%' : slot,
              height: vertical ? slot : '100%',
              transform: vertical
                ? [{ translateY: `${selected * 100}%` }]
                : [{ translateX: `${selected * direction * 100}%` }],
              transitionProperty: 'transform',
              transitionDuration: duration,
              transitionTimingFunction: 'ease-in-out',
            }}
          >
            <Highlight $vertical={vertical} />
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
          vertical={vertical}
        />
      ))}
    </Container>
  );
};
