import { useId, useState, type ReactNode } from 'react';
import { type GestureResponderEvent, type PressableProps, type ViewProps } from 'react-native';
import { getFieldA11y, InputInfo } from './input';
import { pressableFocus, useNativeInteraction, webSpaceActivation } from './component-utils';

export type ToggleProps = Omit<PressableProps, 'children' | 'disabled' | 'onPress' | 'style'> & {
  children?: ReactNode;
  defaultChecked?: boolean;
  disabled?: boolean;
  error?: string;
  id?: string;
  info?: string;
  label?: string;
  hideLabel?: boolean;
  onPress?: PressableProps['onPress'];
  onValueChange?: (checked: boolean) => void;
  required?: boolean;
  checked?: boolean;
  style?: ViewProps['style'];
};

export const useToggleField = (
  role: 'checkbox' | 'switch',
  {
    id,
    nativeID,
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
  }: ToggleProps,
  name?: string
) => {
  const generatedId = useId();
  const inputId = id || nativeID || name || `${role}-${generatedId.replace(/:/g, '')}`;
  const labelId = `${inputId}-label`;
  const [internalChecked, setInternalChecked] = useState(!!defaultChecked);
  const isChecked = checked === undefined ? internalChecked : checked;
  const { isActive, ...interactionHandlers } = useNativeInteraction({ onFocus, onBlur, onPressIn, onPressOut });
  const { hasInfo, hasError, infoId, errorId, describedBy, accessibilityHint } = getFieldA11y(inputId, {
    info,
    error,
    disabled,
  });

  const controlProps = {
    ...rest,
    nativeID: inputId,
    disabled,
    ...pressableFocus(!disabled, rest),
    accessibilityRole: role,
    accessibilityLabel: rest.accessibilityLabel ?? label,
    accessibilityHint: rest.accessibilityHint ?? accessibilityHint,
    'aria-labelledby':
      rest['aria-labelledby'] ?? (hideLabel || rest.accessibilityLabel || rest['aria-label'] ? undefined : labelId),
    'aria-checked': isChecked,
    'aria-describedby': describedBy,
    'aria-invalid': !!error || undefined,
    'aria-required': required || undefined,
    ...interactionHandlers,
    ...webSpaceActivation,
    onPress: (event: GestureResponderEvent) => {
      if (checked === undefined) setInternalChecked(!isChecked);
      onValueChange?.(!isChecked);
      onPress?.(event);
    },
  };

  return {
    controlProps,
    isActive,
    isChecked,
    labelId,
    style,
    label: children || label,
    messages: (
      <>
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
      </>
    ),
  };
};
