import { isValidElement, useState, type ReactNode } from 'react';
import { View, type GestureResponderEvent, type PressableProps, type ViewProps } from 'react-native';
import { FieldLabel, getFieldA11y } from './input';
import { useControlId, usePressableInteraction, webSpaceActivation } from './component-utils';

export type ToggleProps = Omit<PressableProps, 'children' | 'disabled' | 'style'> & {
  children?: ReactNode;
  defaultChecked?: boolean;
  disabled?: boolean;
  error?: string;
  id?: string;
  info?: string;
  label?: string;
  hideLabel?: boolean;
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
    ...rest
  }: ToggleProps,
  name?: string
) => {
  const inputId = useControlId(role, id || nativeID || name);
  const labelId = `${inputId}-label`;
  const [internalChecked, setInternalChecked] = useState(!!defaultChecked);
  const isChecked = checked === undefined ? internalChecked : checked;
  const { $active, ...interactionHandlers } = usePressableInteraction(!disabled, rest);
  const { hasError, messages, describedBy, accessibilityHint } = getFieldA11y(
    inputId,
    { info, error, disabled },
    { paddingLeft: 0 }
  );

  const controlProps = {
    ...rest,
    nativeID: inputId,
    disabled,
    accessibilityRole: role,
    accessibilityLabel: rest.accessibilityLabel ?? label,
    accessibilityHint: rest.accessibilityHint ?? accessibilityHint,
    'aria-labelledby':
      rest['aria-labelledby'] ?? (hideLabel || rest.accessibilityLabel || rest['aria-label'] ? undefined : labelId),
    'aria-checked': isChecked,
    'aria-describedby': describedBy,
    'aria-invalid': hasError || undefined,
    'aria-required': required || undefined,
    ...interactionHandlers,
    ...webSpaceActivation,
    onPress: (event: GestureResponderEvent) => {
      if (checked === undefined) setInternalChecked(!isChecked);
      onValueChange?.(!isChecked);
      onPress?.(event);
    },
  };

  const content = children || label;
  return {
    controlProps,
    visualProps: { $active, $checked: isChecked, $disabled: disabled, $error: hasError },
    style,
    label: hideLabel ? null : role === 'switch' && isValidElement(content) ? (
      <View nativeID={labelId} style={{ flex: 1, alignItems: 'flex-start' }}>
        {content}
      </View>
    ) : (
      <FieldLabel toggle id={labelId} label={content} required={required} disabled={disabled} />
    ),
    messages,
  };
};

export type ToggleVisualProps = ReturnType<typeof useToggleField>['visualProps'];
