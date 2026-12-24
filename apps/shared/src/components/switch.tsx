import { forwardRef, isValidElement } from 'react';
import { View, type ViewInstance } from 'react-native';
import styled, { css } from 'styled-components/native';
import { outlineOffset, theme } from '../config/theme';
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
  ${({ $active, $disabled }) =>
    $active &&
    !$disabled &&
    css`
      box-shadow: 0 0 0 4px ${theme.colors.shadow.focus};
    `}
`;

const Thumb = styled.View<ToggleVisualProps>`
  position: absolute;
  left: ${({ $checked }) => ($checked ? '23px' : '3px')};
  width: 18px;
  height: 18px;
  border-radius: ${theme.radius.full};
  background-color: ${({ $disabled }) => ($disabled ? theme.colors.text.disabled : theme.colors.text.light)};

  transition: left 0.15s ease;
`;

const LabelText = styled.Text<{ $disabled?: boolean }>`
  ${theme.text.formMessage}
  color: ${({ $disabled }) => ($disabled ? theme.colors.text.disabled : theme.colors.text.default)};
  flex: 1;
`;

type Props = ToggleProps & { reverse?: boolean };

export const Switch = forwardRef<ViewInstance, Props>(({ reverse, ...props }, ref) => {
  const { disabled, hideLabel } = props;
  const { controlProps, visualProps, labelId, style, label, messages } = useToggleField('switch', props);
  return (
    <View style={style}>
      <Control {...controlProps} ref={ref} $reverse={reverse}>
        <Track {...visualProps}>
          <Thumb {...visualProps} />
        </Track>
        {hideLabel ? null : isValidElement(label) ? (
          <View nativeID={labelId} style={{ flex: 1, alignItems: 'flex-start' }}>
            {label}
          </View>
        ) : (
          <LabelText nativeID={labelId} $disabled={disabled}>
            {label}
          </LabelText>
        )}
      </Control>
      {messages}
    </View>
  );
});

Switch.displayName = 'Switch';
