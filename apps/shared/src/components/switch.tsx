import { forwardRef, isValidElement } from 'react';
import { StyleSheet, View, type ViewInstance } from 'react-native';
import Animated, { useAnimatedStyle, withTiming } from 'react-native-reanimated';
import styled from 'styled-components/native';
import { FieldLabel } from './input';
import { outlineOffset, theme, useThemeColors } from '../config/theme';
import { type ToggleProps, type ToggleVisualProps, useToggleField } from './use-toggle-field';

const Control = styled.Pressable<{ $reverse?: boolean }>`
  flex-direction: ${({ $reverse }) => ($reverse ? 'row-reverse' : 'row')};
  align-items: center;
  gap: ${theme.spacing[300]};

  cursor: pointer;
  border-radius: ${theme.radius.full};

  &[aria-disabled='true'] {
    cursor: not-allowed;
  }

  &:focus-visible:not([aria-disabled='true']) {
    outline: 2px solid ${theme.colors.neutral.active};
    ${outlineOffset('2px')}
  }
`;

const Track = styled.View<ToggleVisualProps>`
  position: relative;
  width: 44px;
  height: 24px;
  justify-content: center;
  border-radius: ${theme.radius.full};
  background-color: ${({ $checked, $disabled, $error }) =>
    $disabled
      ? theme.colors.disabled
      : $checked
        ? theme.colors.primary.default
        : $error
          ? theme.colors.error.base
          : theme.colors.surface.darker};
  ${({ $active, $disabled }) => $active && !$disabled && `box-shadow: 0 0 0 4px ${theme.colors.shadow.focus};`}
`;

const styles = StyleSheet.create({
  thumb: { position: 'absolute', left: 3, width: 18, height: 18, borderRadius: 9 },
});

type Props = ToggleProps & { reverse?: boolean };

export const Switch = forwardRef<ViewInstance, Props>(({ reverse, ...props }, ref) => {
  const { disabled, hideLabel } = props;
  const { text } = useThemeColors();
  const { controlProps, visualProps, labelId, style, label, messages } = useToggleField('switch', props);
  const checked = visualProps.$checked;
  const slide = useAnimatedStyle(() => ({
    transform: [{ translateX: withTiming(checked ? 20 : 0, { duration: 150 }) }],
  }));
  return (
    <View style={style}>
      <Control {...controlProps} ref={ref} $reverse={reverse}>
        <Track {...visualProps}>
          <Animated.View style={[styles.thumb, { backgroundColor: disabled ? text.disabled : text.light }, slide]} />
        </Track>
        {hideLabel ? null : isValidElement(label) ? (
          <View nativeID={labelId} style={{ flex: 1, alignItems: 'flex-start' }}>
            {label}
          </View>
        ) : (
          <FieldLabel toggle id={labelId} label={label} required={props.required} disabled={disabled} />
        )}
      </Control>
      {messages}
    </View>
  );
});

Switch.displayName = 'Switch';
