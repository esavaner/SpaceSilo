import styled, { css } from 'styled-components/native';
import {
  Platform,
  Pressable,
  type TextInputInstance,
  type GestureResponderEvent,
  type TextInputProps,
  type ViewProps,
  type PressableProps,
  View,
  type ViewInstance,
} from 'react-native';
import { outlineOffset, theme, useThemeColors } from '../config/theme';
import { Text } from './text';
import { Icon } from '../assets/icons';
import { forwardRef, type JSX, type ReactNode, useRef } from 'react';
import { useControlId, useNativeInteraction, usePressableInteraction, webSpaceActivation } from './component-utils';

type InputInfoProps = {
  $isError?: boolean;
  $hasIcon?: boolean;
  $hasIconLeft?: boolean;
  $disabled?: boolean;
  $isActive?: boolean;
};

const InputWrapper = Platform.OS === 'web' ? View : Pressable;
const LabelRow = styled.View<{ $toggle?: boolean }>`
  flex-direction: row;
  gap: ${theme.spacing[50]};
  ${({ $toggle }) =>
    $toggle
      ? 'flex: 1;'
      : css`
          padding-bottom: ${theme.spacing[100]};
          padding-left: ${theme.spacing[150]};
        `}
`;

type FieldLabelProps = {
  id?: string;
  label: ReactNode;
  required?: boolean;
  toggle?: boolean;
  disabled?: boolean;
};

export function FieldLabel({ id, label, required, toggle, disabled }: FieldLabelProps) {
  const Label = toggle ? Text.FormMessage : Text.FormLabel;
  return (
    <LabelRow $toggle={toggle}>
      <Label nativeID={id} style={{ flexShrink: 1 }} color={disabled ? theme.colors.text.disabled : undefined}>
        {label}
      </Label>
      {required && (
        <Text.FormLabel aria-hidden color={theme.colors.text.error}>
          *
        </Text.FormLabel>
      )}
    </LabelRow>
  );
}

const InputContainer = styled.View`
  position: relative;
  border-radius: ${theme.radius[150]};
  background-color: ${theme.colors.surface.default};
`;
// Absolute children without top/bottom are centered by justify-content on native and web.
const InputField = styled.View`
  position: relative;
  justify-content: center;
`;
const iconStyles = css`
  position: absolute;
  z-index: ${theme.zIndex.raised};
  color: ${theme.colors.text.secondary};
  ${
    Platform.OS === 'web' &&
    css`
      & > svg {
        display: block;
      }
    `
  }
`;
const IconSlot = styled.View.attrs({ pointerEvents: 'none' })<{ $left?: boolean }>`
  ${iconStyles}
  ${({ $left }) => `${$left ? 'left' : 'right'}: ${theme.spacing[300]};`}
`;
const commonInputStyles = css<InputInfoProps>`
  ${theme.text.formPlaceholder}
  width: 100%;
  padding: 7px ${theme.spacing[300]};
  padding-right: ${({ $hasIcon }) => ($hasIcon ? theme.spacing[1200] : theme.spacing[300])};
  padding-left: ${({ $hasIconLeft }) => ($hasIconLeft ? theme.spacing[1200] : theme.spacing[300])};
  border-radius: ${theme.radius[200]};
  background-color: ${({ $disabled }) => ($disabled ? theme.colors.disabled : theme.colors.surface.medium)};
  border: 1px solid
    ${({ $isError, $disabled, $isActive }) =>
      $disabled
        ? 'transparent'
        : $isError
          ? theme.colors.text.error
          : $isActive
            ? theme.colors.neutral.active
            : 'transparent'};
  color: ${({ $disabled }) => ($disabled ? theme.colors.text.disabled : theme.colors.text.default)};
  cursor: pointer;
`;
const inputStateStyles = css`
  &:hover:not(:disabled) {
    box-shadow: 0 0 0 4px ${theme.colors.shadow.focus};
  }
  &:active:not(:disabled),
  &:focus:not(:disabled) {
    border: 1px solid ${theme.colors.neutral.active};
    outline: 1px solid ${theme.colors.neutral.active};
  }
  &:disabled {
    background-color: ${theme.colors.disabled};
    color: ${theme.colors.text.disabled};
    cursor: not-allowed;
  }
`;
const StyledInput = styled.TextInput<InputInfoProps>`
  ${commonInputStyles}
  ${Platform.OS === 'web' && 'cursor: text;'}
  ${Platform.OS === 'web' && inputStateStyles}
`;
const CustomInputWrapper = styled.View<InputInfoProps>`
  ${commonInputStyles}
  padding-top: 0;
  padding-bottom: 0;
  ${({ $disabled }) =>
    $disabled
      ? 'cursor: not-allowed;'
      : css`
          &:hover {
            box-shadow: 0 0 0 4px ${theme.colors.shadow.focus};
          }
          &:focus-within {
            border: 1px solid ${theme.colors.neutral.active};
            outline: 1px solid ${theme.colors.neutral.active};
            ${outlineOffset('-1px')}
          }
        `}
`;
const InputInfoRow = styled.View`
  flex-direction: row;
  align-items: flex-start;
  gap: ${theme.spacing[100]};
  padding: ${theme.spacing[150]};
`;

export const InputInfo = ({
  id,
  error,
  children,
  style,
}: {
  id?: string;
  error?: boolean;
  children: ReactNode;
  style?: ViewProps['style'];
}) => {
  const colors = useThemeColors();
  const color = error ? colors.text.error : colors.text.secondary;

  return (
    <InputInfoRow
      nativeID={id}
      role={error ? 'alert' : 'status'}
      aria-live={error ? 'assertive' : 'polite'}
      style={style}
    >
      <Icon.Info size={18} color={color} style={{ marginTop: 1 }} aria-hidden />
      <Text.FormMessage color={color} style={{ flex: 1 }}>
        {children}
      </Text.FormMessage>
    </InputInfoRow>
  );
};

export const getFieldA11y = (
  id: string,
  { info, error, disabled }: { info?: string; error?: string; disabled?: boolean },
  style?: ViewProps['style']
) => {
  const hasInfo = !!info;
  const hasError = !!error && !disabled;
  const infoId = `${id}-info`;
  const errorId = `${id}-error`;

  return {
    hasInfo,
    hasError,
    infoId,
    errorId,
    messages: (hasInfo || hasError) && (
      <>
        {hasInfo && (
          <InputInfo id={infoId} style={style}>
            {info}
          </InputInfo>
        )}
        {hasError && (
          <InputInfo id={errorId} error style={style}>
            {error}
          </InputInfo>
        )}
      </>
    ),
    describedBy: [hasInfo && infoId, hasError && errorId].filter(Boolean).join(' ') || undefined,
    accessibilityHint: [hasInfo && info, hasError && error].filter(Boolean).join(' ') || undefined,
  };
};

/** Uses TextInput props and refs on native and React Native Web. */
export type InputProps = TextInputProps & {
  disabled?: boolean;
  required?: boolean;
  label?: string;
  hideLabel?: boolean;
  info?: string;
  error?: string;
  icon?: JSX.Element;
  iconComponent?: JSX.Element;
  leftIcon?: JSX.Element;
  customInput?: JSX.Element;
  wrapperStyle?: ViewProps['style'];
  wrapperOnPress?: PressableProps['onPress'];
};

export const Input = forwardRef<TextInputInstance, InputProps>(
  (
    {
      hideLabel,
      info,
      error,
      icon,
      iconComponent,
      leftIcon,
      customInput,
      wrapperStyle,
      wrapperOnPress,
      id,
      nativeID,
      label,
      placeholder,
      required,
      disabled,
      editable,
      onPress,
      accessibilityState,
      ...props
    },
    ref
  ) => {
    const inputId = useControlId('input', id || nativeID);
    const colors = useThemeColors();
    const inputRef = useRef<TextInputInstance>(null);
    const { isActive, ...interactionHandlers } = useNativeInteraction(props);
    const labelId = `${inputId}-label`;
    const isDisabled = !!disabled || editable === false;
    const { hasError, messages, describedBy, accessibilityHint } = getFieldA11y(inputId, {
      info,
      error,
      disabled: isDisabled,
    });
    const fieldProps = {
      nativeID: inputId,
      $isError: hasError,
      $hasIcon: !!icon || !!iconComponent,
      $hasIconLeft: !!leftIcon,
      $disabled: isDisabled,
    };
    const handleWrapperPress = (event: GestureResponderEvent) => {
      if (!customInput && !isDisabled) inputRef.current?.focus();
      (wrapperOnPress ?? onPress)?.(event);
    };
    const wrapperProps =
      Platform.OS === 'web'
        ? { onClick: isDisabled ? undefined : handleWrapperPress }
        : { onPress: handleWrapperPress, disabled: isDisabled, accessible: false, focusable: false };

    const inputProps = {
      ...fieldProps,
      ref: (node: TextInputInstance | null) => {
        inputRef.current = node;
        if (typeof ref === 'function') return ref(node);
        if (ref) ref.current = node;
      },
      editable: !isDisabled,
      focusable: !isDisabled,
      ...(Platform.OS === 'web' ? { disabled: isDisabled } : {}),
      accessibilityState: { ...accessibilityState, disabled: isDisabled },
      onPress,
      placeholder: placeholder || label,
      placeholderTextColor: isDisabled ? colors.text.disabled : colors.text.secondary,
      accessibilityLabel: label,
      accessibilityHint,
      'aria-labelledby': !hideLabel && label && !props.accessibilityLabel && !props['aria-label'] ? labelId : undefined,
      'aria-describedby': describedBy,
      'aria-invalid': hasError || undefined,
      'aria-required': required || undefined,
      $isActive: isActive,
      ...props,
      ...interactionHandlers,
    };

    return (
      <InputWrapper style={wrapperStyle} {...wrapperProps}>
        {!hideLabel && !!label && <FieldLabel id={labelId} label={label} required={required} disabled={isDisabled} />}
        <InputContainer>
          <InputField>
            {leftIcon && <IconSlot $left>{leftIcon}</IconSlot>}
            {customInput ? (
              <CustomInputWrapper
                {...fieldProps}
                // Expo widens TextStyle.cursor to string on web, though TextStyle extends ViewStyle.
                style={props.style as ViewProps['style']}
              >
                {customInput}
              </CustomInputWrapper>
            ) : Platform.OS === 'web' && onPress ? (
              <Pressable accessible={false} focusable={false} tabIndex={-1} disabled={isDisabled} onPress={onPress}>
                <StyledInput {...inputProps} />
              </Pressable>
            ) : (
              <StyledInput {...inputProps} />
            )}
            {iconComponent || (icon && <IconSlot>{icon}</IconSlot>)}
          </InputField>
          {messages}
        </InputContainer>
      </InputWrapper>
    );
  }
);

Input.displayName = 'Input';

const InputIconButtonVisual = styled.Pressable<{ $active: boolean }>`
  ${iconStyles}
  border-radius: ${theme.radius[100]};
  right: ${theme.spacing[400]};
  padding: 0;
  cursor: pointer;
  &:hover:not([aria-disabled='true']) {
    background-color: rgba(0, 0, 0, 0.05);
  }
  &[aria-disabled='true'] {
    color: ${theme.colors.text.disabled};
    cursor: not-allowed;
  }
  &:focus,
  &:focus-visible {
    outline: 2px solid ${theme.colors.neutral.active};
    border-radius: ${theme.radius[100]};
  }
  ${({ $active }) =>
    $active &&
    css`
      border: 2px solid ${theme.colors.neutral.active};
      border-radius: ${theme.radius[100]};
    `}
`;

export const InputIconButton = forwardRef<ViewInstance, PressableProps>(
  ({ accessibilityRole, accessibilityState, disabled, role, ...rest }, ref) => {
    const interaction = usePressableInteraction(!disabled, rest);

    return (
      <InputIconButtonVisual
        {...rest}
        ref={ref}
        accessibilityRole={accessibilityRole ?? 'button'}
        accessibilityState={{ ...accessibilityState, disabled: !!disabled }}
        disabled={disabled}
        role={role ?? 'button'}
        {...interaction}
        {...webSpaceActivation}
      />
    );
  }
);

InputIconButton.displayName = 'InputIconButton';

type SearchInputProps = Omit<InputProps, 'leftIcon' | 'icon' | 'iconComponent'> & {
  label: string;
  value: string;
  onChangeText: (value: string) => void;
  clearLabel?: string;
};

export function SearchInput({ clearLabel, value, onChangeText, ...props }: SearchInputProps) {
  const colors = useThemeColors();
  const disabled = props.disabled || props.editable === false || props.readOnly;
  return (
    <Input
      hideLabel
      autoCapitalize="none"
      autoCorrect={false}
      // A web search input already has a browser clear action.
      inputMode={clearLabel && Platform.OS === 'web' ? 'text' : 'search'}
      returnKeyType="search"
      {...props}
      value={value}
      onChangeText={onChangeText}
      leftIcon={<Icon.Search size={18} color={disabled ? colors.text.disabled : colors.text.secondary} aria-hidden />}
      iconComponent={
        value && clearLabel && !disabled ? (
          <InputIconButton accessibilityLabel={clearLabel} onPress={() => onChangeText('')}>
            <Icon.X size={18} aria-hidden />
          </InputIconButton>
        ) : undefined
      }
    />
  );
}
