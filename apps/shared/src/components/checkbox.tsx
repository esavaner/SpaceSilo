import { forwardRef, useId, useState, type ReactNode } from 'react';
import { View, type PressableProps, type ViewProps } from 'react-native';
import styled, { css } from 'styled-components/native';
import { Icon } from '../assets/icons';
import { outlineOffset, theme, useThemeColors } from '../config/theme';
import { getFieldA11y, InputInfo } from './input';
import { pressableFocus, useNativeInteraction, webSpaceActivation } from './component-utils';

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

type Props = Omit<PressableProps, 'children' | 'disabled' | 'onPress' | 'style'> & {
  children?: ReactNode;
  defaultChecked?: boolean;
  disabled?: boolean;
  error?: string;
  id?: string;
  info?: string;
  label?: string;
  hideLabel?: boolean;
  name?: string;
  onPress?: PressableProps['onPress'];
  onValueChange?: (checked: boolean) => void;
  required?: boolean;
  checked?: boolean;
  style?: ViewProps['style'];
};

export const Checkbox = forwardRef<View, Props>(
  (
    {
      id,
      nativeID,
      name,
      children,
      label,
      hideLabel,
      checked,
      defaultChecked,
      info,
      error,
      disabled,
      style,
      onPress,
      onValueChange,
      required,
      onFocus,
      onBlur,
      onPressIn,
      onPressOut,
      ...rest
    },
    ref
  ) => {
    const generatedId = useId();
    const colors = useThemeColors();
    const inputId = id || nativeID || name || `checkbox-${generatedId.replace(/:/g, '')}`;
    const labelId = `${inputId}-label`;
    const [internalChecked, setInternalChecked] = useState(() => !!defaultChecked);
    const { isActive, ...interactionHandlers } = useNativeInteraction({ onFocus, onBlur, onPressIn, onPressOut });
    const isControlled = checked !== undefined;
    const isChecked = isControlled ? checked : internalChecked;
    const { hasInfo, hasError, infoId, errorId, describedBy, accessibilityHint } = getFieldA11y(inputId, {
      info,
      error,
      disabled,
    });

    return (
      <Wrapper style={style}>
        <Label
          {...rest}
          ref={ref}
          nativeID={inputId}
          $disabled={disabled}
          disabled={disabled}
          {...pressableFocus(!disabled, rest)}
          accessibilityRole="checkbox"
          accessibilityLabel={rest.accessibilityLabel ?? label}
          accessibilityHint={rest.accessibilityHint ?? accessibilityHint}
          aria-labelledby={
            rest['aria-labelledby'] ??
            (hideLabel || rest.accessibilityLabel || rest['aria-label'] ? undefined : labelId)
          }
          aria-checked={isChecked}
          aria-describedby={describedBy}
          aria-invalid={!!error || undefined}
          aria-required={required || undefined}
          {...interactionHandlers}
          {...webSpaceActivation}
          onPress={(event) => {
            if (!isControlled) {
              setInternalChecked(!isChecked);
            }
            onValueChange?.(!isChecked);
            onPress?.(event);
          }}
        >
          <CheckboxVisual $checked={isChecked} $disabled={disabled} $error={!!error} $isActive={isActive}>
            {isChecked && (
              <Icon.Check size={16} color={disabled ? colors.text.disabled : colors.text.light} aria-hidden />
            )}
          </CheckboxVisual>
          {!hideLabel && <LabelText nativeID={labelId}>{children || label}</LabelText>}
        </Label>
        {hasInfo && (
          <InputInfo id={infoId} style={{ paddingLeft: 0 }}>
            {info}
          </InputInfo>
        )}
        {hasError && (
          <InputInfo id={errorId} error style={{ paddingLeft: 0 }}>
            {error}
          </InputInfo>
        )}
      </Wrapper>
    );
  }
);

Checkbox.displayName = 'Checkbox';
