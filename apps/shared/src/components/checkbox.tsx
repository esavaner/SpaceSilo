import { forwardRef } from 'react';
import { type ViewInstance } from 'react-native';
import styled, { css } from 'styled-components/native';
import { Icon } from '../assets/icons';
import { outlineOffset, theme, useThemeColors } from '../config/theme';
import { type ToggleProps, useToggleField } from './use-toggle-field';

type CheckboxVisualProps = {
  $isActive: boolean;
  $checked: boolean;
  $disabled?: boolean;
  $error?: boolean;
};

const Wrapper = styled.View`
  flex-direction: column;
`;

const CheckboxVisual = styled.View<CheckboxVisualProps>`
  width: 20px;
  height: 20px;
  align-items: center;
  justify-content: center;
  border-radius: ${theme.radius[150]};
  border: 1px solid
    ${({ $disabled, $error, $isActive }) =>
      $disabled
        ? theme.colors.text.disabled
        : $error
          ? theme.colors.error.default
          : $isActive
            ? theme.colors.neutral.active
            : theme.colors.primary.inverted};
  background-color: ${({ $disabled, $checked }) =>
    $disabled ? theme.colors.disabled : $checked ? theme.colors.primary.default : theme.colors.tertiary.default};
  ${({ $isActive, $disabled }) => $isActive && !$disabled && `box-shadow: 0 0 0 4px ${theme.colors.shadow.focus};`}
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

    &:focus-visible {
      outline: 2px solid ${theme.colors.neutral.active};
      ${outlineOffset('2px')}
    }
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
  const { disabled, error, hideLabel } = props;
  const { controlProps, isActive, isChecked, labelId, style, label, messages } = useToggleField(
    'checkbox',
    props,
    name
  );
  return (
    <Wrapper style={style}>
      <Label {...controlProps} ref={ref} $disabled={disabled}>
        <CheckboxVisual $checked={isChecked} $disabled={disabled} $error={!!error} $isActive={isActive}>
          {isChecked && (
            <Icon.Check size={16} color={disabled ? colors.text.disabled : colors.text.light} aria-hidden />
          )}
        </CheckboxVisual>
        {!hideLabel && <LabelText nativeID={labelId}>{label}</LabelText>}
      </Label>
      {messages}
    </Wrapper>
  );
});

Checkbox.displayName = 'Checkbox';
