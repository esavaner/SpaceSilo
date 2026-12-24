import { forwardRef } from 'react';
import { View, type ViewInstance } from 'react-native';
import styled, { css } from 'styled-components/native';
import { Icon } from '../assets/icons';
import { focusOutline, theme, useThemeColors } from '../config/theme';
import { type ToggleProps, type ToggleVisualProps, useToggleField } from './use-toggle-field';

const CheckboxVisual = styled.View<ToggleVisualProps>`
  width: 20px;
  height: 20px;
  align-items: center;
  justify-content: center;
  border-radius: ${theme.radius[150]};
  border: 1px solid
    ${({ $disabled, $error, $active }) =>
      $disabled
        ? theme.colors.text.disabled
        : $error
          ? theme.colors.error.default
          : $active
            ? theme.colors.neutral.active
            : theme.colors.primary.inverted};
  background-color: ${({ $disabled, $checked }) =>
    $disabled ? theme.colors.disabled : $checked ? theme.colors.primary.default : theme.colors.tertiary.default};
  ${({ $active, $disabled }) => $active && !$disabled && `box-shadow: 0 0 0 4px ${theme.colors.shadow.focus};`}
`;

const Label = styled.Pressable<{ $disabled?: boolean }>`
  flex-direction: row;
  min-height: 24px;
  align-items: center;
  gap: ${theme.spacing[300]};

  ${({ $disabled }) => css`
    cursor: ${$disabled ? 'not-allowed' : 'pointer'};

    &:hover ${CheckboxVisual} {
      border-color: ${$disabled ? theme.colors.text.disabled : theme.colors.primary.inverted};
      box-shadow: ${$disabled ? 'none' : `0 0 0 4px ${theme.colors.shadow.hover}`};
    }

    ${focusOutline()}
  `}
`;

const LabelText = styled.Text`
  ${theme.text.formMessage}
  color: ${theme.colors.text.default};
  flex: 1;
`;

type Props = ToggleProps & { name?: string };

export const Checkbox = forwardRef<ViewInstance, Props>(({ name, ...props }, ref) => {
  const colors = useThemeColors();
  const { disabled, hideLabel } = props;
  const { controlProps, visualProps, labelId, style, label, messages } = useToggleField('checkbox', props, name);
  return (
    <View style={style}>
      <Label {...controlProps} ref={ref} $disabled={disabled}>
        <CheckboxVisual {...visualProps}>
          {visualProps.$checked && (
            <Icon.Check size={16} color={disabled ? colors.text.disabled : colors.text.light} aria-hidden />
          )}
        </CheckboxVisual>
        {!hideLabel && <LabelText nativeID={labelId}>{label}</LabelText>}
      </Label>
      {messages}
    </View>
  );
});

Checkbox.displayName = 'Checkbox';
