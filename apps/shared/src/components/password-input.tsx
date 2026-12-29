import { forwardRef, useState } from 'react';
import { Input, InputIconButton, type InputProps } from './input';
import { Icon } from '../assets/icons';
import { type TextInputInstance } from 'react-native';
import { useThemeColors } from '../config/theme';

export type PasswordInputProps = Omit<InputProps, 'secureTextEntry' | 'icon' | 'iconComponent'> & {
  hidePasswordLabel?: string;
  showPasswordLabel?: string;
};

export const PasswordInput = forwardRef<TextInputInstance, PasswordInputProps>(
  (
    {
      disabled: disabledProp,
      editable,
      autoComplete = 'current-password',
      hidePasswordLabel = 'Hide password',
      showPasswordLabel = 'Show password',
      ...inputProps
    },
    ref
  ) => {
    const disabled = disabledProp || editable === false;
    const [isVisible, setIsVisible] = useState(false);
    const colors = useThemeColors();
    const VisibilityIcon = isVisible ? Icon.Eye : Icon.EyeOff;
    const iconColor = disabled ? colors.text.disabled : colors.text.secondary;

    return (
      <Input
        ref={ref}
        autoComplete={autoComplete}
        autoCorrect={false}
        autoCapitalize="none"
        {...inputProps}
        disabled={disabled}
        secureTextEntry={!isVisible}
        iconComponent={
          <InputIconButton
            onPress={(event) => {
              event.stopPropagation();
              setIsVisible((prev) => !prev);
            }}
            accessibilityLabel={isVisible ? hidePasswordLabel : showPasswordLabel}
            aria-pressed={isVisible}
            disabled={disabled}
          >
            <VisibilityIcon color={iconColor} aria-hidden />
          </InputIconButton>
        }
      />
    );
  }
);

PasswordInput.displayName = 'PasswordInput';
