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
import { forwardRef, type JSX, type ReactNode, useId, useRef } from 'react';
import { pressableFocus, useNativeInteraction, webSpaceActivation } from './component-utils';

type InputInfoProps = {
  $isError?: boolean;
  $hasIcon?: boolean;
  $hasIconLeft?: boolean;
  $disabled?: boolean;
  $isActive?: boolean;
  $filled?: boolean;
};

const InputWrapper = Platform.OS === 'web' ? View : Pressable;
const InputLabel = styled(Text.FormLabel)`
  padding-bottom: ${theme.spacing[100]};
  padding-left: ${theme.spacing[150]};
  ${
    Platform.OS === 'web' &&
    css`
      display: flex;
      gap: ${theme.spacing[50]};
      width: fit-content;
    `
  }
`;
const InputContainer = styled.View`
  position: relative;
  border-radius: ${theme.radius[150]};
  background-color: ${theme.colors.surface.weak};
`;
// Absolute children without top/bottom are centered by justify-content on native and web.
const InputField = styled.View`
  position: relative;
  justify-content: center;
`;
const IconSlot = styled.View.attrs({ pointerEvents: 'none' })<{ $left?: boolean }>`
  position: absolute;
  z-index: ${theme.zIndex.raised};
  color: ${theme.colors.text.secondary};

  ${({ $left }) =>
    $left
      ? css`
          left: ${theme.spacing[300]};
        `
      : css`
          right: ${theme.spacing[300]};
        `}

  ${
    Platform.OS === 'web' &&
    css`
      & > svg {
        display: block;
      }
    `
  }
`;
const commonInputStyles = css<InputInfoProps>`
  ${theme.text.formPlaceholder}
  width: 100%;
  padding: 7px ${theme.spacing[300]};
  padding-right: ${({ $hasIcon }) => ($hasIcon ? `${theme.spacing[1200]}` : `${theme.spacing[300]}`)};
  padding-left: ${({ $hasIconLeft }) => ($hasIconLeft ? `${theme.spacing[1200]}` : `${theme.spacing[300]}`)};
  border-radius: ${theme.radius[150]};
  background-color: ${({ $disabled }) => ($disabled ? theme.colors.disabled : theme.colors.surface.weak)};
  border: 1px solid
    ${({ $isError, $disabled, $isActive }) =>
      $disabled
        ? theme.colors.text.disabled
        : $isActive
          ? theme.colors.neutral.active
          : $isError
            ? theme.colors.error.default
            : theme.colors.neutral.base};
  color: ${({ $disabled }) => ($disabled ? theme.colors.text.disabled : theme.colors.text.default)};
  cursor: pointer;
  ${({ $filled, $disabled, $isActive, $isError }) =>
    $filled &&
    css`
      background-color: ${$disabled ? theme.colors.disabled : theme.colors.surface.default};
      border-radius: ${theme.radius[300]};
      min-height: 44px;
      ${!$isActive && !$isError && 'border-color: transparent;'}
    `}
`;
const inputStateStyles = css`
  &:hover:not(:disabled) {
    border: 1px solid ${theme.colors.neutral.hover};
    box-shadow: 0 0 0 4px ${theme.colors.shadow.focus};
  }
  &:active:not(:disabled),
  &:focus:not(:disabled) {
    border: 1px solid ${theme.colors.neutral.active};
    outline: 1px solid ${theme.colors.neutral.active};
  }
  &:disabled {
    background-color: ${theme.colors.disabled};
    border: 1px solid ${theme.colors.text.disabled};
    color: ${theme.colors.text.disabled};
    cursor: not-allowed;
  }
`;
const StyledInput = styled.TextInput<InputInfoProps>`
  ${commonInputStyles}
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
            border: 1px solid ${theme.colors.neutral.hover};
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
  { info, error, disabled }: { info?: string; error?: string; disabled?: boolean }
) => {
  const hasInfo = !!info && !disabled;
  const hasError = !!error && !disabled;
  const infoId = `${id}-info`;
  const errorId = `${id}-error`;

  return {
    hasInfo,
    hasError,
    infoId,
    errorId,
    describedBy: [hasInfo && infoId, hasError && errorId].filter(Boolean).join(' ') || undefined,
    accessibilityHint: [hasInfo && info, hasError && error].filter(Boolean).join(' ') || undefined,
  };
};

/** Uses TextInput props and refs on native and React Native Web. */
export type InputProps = TextInputProps & {
  filled?: boolean;
  disabled?: boolean;
  required?: boolean;
  label?: string;
  hideLabel?: boolean;
  info?: string;
  error?: string;
  icon?: JSX.Element;
  iconComponent?: JSX.Element;
  leftIcon?: JSX.Element;
  leftIconComponent?: JSX.Element;
  customInput?: JSX.Element;
  wrapperStyle?: ViewProps['style'];
  wrapperOnPress?: PressableProps['onPress'];
};

export const Input = forwardRef<TextInputInstance, InputProps>(
  (
    {
      hideLabel,
      filled,
      info,
      error,
      icon,
      iconComponent,
      leftIcon,
      leftIconComponent,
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
      onFocus,
      onBlur,
      onPressIn,
      onPressOut,
      accessibilityState,
      ...props
    },
    ref
  ) => {
    const generatedId = useId();
    const colors = useThemeColors();
    const inputRef = useRef<TextInputInstance>(null);
    const { isActive, ...interactionHandlers } = useNativeInteraction({ onFocus, onBlur, onPressIn, onPressOut });
    const inputId = id || nativeID || `input-${generatedId.replace(/:/g, '')}`;
    const labelId = `${inputId}-label`;
    const isDisabled = !!disabled || editable === false;
    const { hasInfo, hasError, infoId, errorId, describedBy, accessibilityHint } = getFieldA11y(inputId, {
      info,
      error,
      disabled: isDisabled,
    });
    const isError = !!error;
    const hasIcon = !!icon || !!iconComponent;
    const hasLeftIcon = !!leftIcon || !!leftIconComponent;
    const handleWrapperPress = (event: GestureResponderEvent) => {
      if (!customInput && !isDisabled) inputRef.current?.focus();
      (wrapperOnPress ?? onPress)?.(event);
    };
    const wrapperProps =
      Platform.OS === 'web'
        ? { onClick: isDisabled ? undefined : handleWrapperPress }
        : { onPress: handleWrapperPress, disabled: isDisabled, accessible: false, focusable: false };

    const inputProps = {
      nativeID: inputId,
      ref: (node: TextInputInstance | null) => {
        inputRef.current = node;
        if (typeof ref === 'function') {
          return ref(node);
        }
        if (ref) {
          ref.current = node;
        }
      },
      editable: !isDisabled,
      focusable: !isDisabled,
      ...(Platform.OS === 'web' ? { disabled: isDisabled } : {}),
      accessibilityState: { ...accessibilityState, disabled: isDisabled },
      onPress,
      ...interactionHandlers,
      placeholder: placeholder || label,
      placeholderTextColor: isDisabled ? colors.text.disabled : colors.text.secondary,
      accessibilityLabel: label,
      accessibilityHint,
      'aria-labelledby': !hideLabel && label && !props.accessibilityLabel && !props['aria-label'] ? labelId : undefined,
      'aria-describedby': describedBy,
      'aria-invalid': isError || undefined,
      'aria-required': required || undefined,
      $filled: filled,
      $isError: isError,
      $hasIcon: hasIcon,
      $hasIconLeft: hasLeftIcon,
      $disabled: isDisabled,
      $isActive: isActive,
      ...props,
    };

    return (
      <InputWrapper style={wrapperStyle} {...wrapperProps}>
        {!hideLabel && !!label && (
          <InputLabel nativeID={labelId}>
            {label}
            {required && <Text.FormLabel color={theme.colors.text.error}>*</Text.FormLabel>}
          </InputLabel>
        )}
        <InputContainer>
          <InputField>
            {leftIconComponent ? leftIconComponent : leftIcon && <IconSlot $left>{leftIcon}</IconSlot>}
            {customInput ? (
              <CustomInputWrapper
                nativeID={inputId}
                // Expo widens TextStyle.cursor to string on web, though TextStyle extends ViewStyle.
                style={props.style as ViewProps['style']}
                $filled={filled}
                $isError={isError}
                $hasIcon={hasIcon}
                $hasIconLeft={hasLeftIcon}
                $disabled={isDisabled}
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
            {iconComponent ? iconComponent : icon && <IconSlot>{icon}</IconSlot>}
          </InputField>
          {hasInfo && <InputInfo id={infoId}>{info}</InputInfo>}
          {hasError && (
            <InputInfo id={errorId} error>
              {error}
            </InputInfo>
          )}
        </InputContainer>
      </InputWrapper>
    );
  }
);

Input.displayName = 'Input';

const InputIconButtonVisual = styled.Pressable<{ $isActive: boolean }>`
  position: absolute;
  z-index: ${theme.zIndex.raised};
  border-radius: ${theme.radius[100]};
  right: ${theme.spacing[400]};
  color: ${theme.colors.text.secondary};
  padding: 0;
  cursor: pointer;
  & > svg {
    display: block;
  }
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
  ${({ $isActive }) =>
    $isActive &&
    Platform.OS !== 'web' &&
    css`
      border: 2px solid ${theme.colors.neutral.active};
      border-radius: ${theme.radius[100]};
    `}
`;

export const InputIconButton = forwardRef<ViewInstance, PressableProps>(
  ({ accessibilityRole, accessibilityState, disabled, onBlur, onFocus, onPressIn, onPressOut, role, ...rest }, ref) => {
    const { isActive, ...interactionHandlers } = useNativeInteraction({ onBlur, onFocus, onPressIn, onPressOut });

    return (
      <InputIconButtonVisual
        {...rest}
        ref={ref}
        $isActive={isActive}
        accessibilityRole={accessibilityRole ?? 'button'}
        accessibilityState={{ ...accessibilityState, disabled: !!disabled }}
        disabled={disabled}
        {...pressableFocus(!disabled, rest)}
        role={role ?? 'button'}
        {...interactionHandlers}
        {...webSpaceActivation}
      />
    );
  }
);

InputIconButton.displayName = 'InputIconButton';
