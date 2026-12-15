import { forwardRef, useState } from 'react';
import styled from 'styled-components/native';
import { theme, useThemeColors } from '../config/theme';
import { Icon } from '../assets/icons';
import { defaultPasswordRequirements, type PasswordRequirement } from '../config/validators';
import { PasswordInput, type PasswordInputProps } from './password-input';
import { Text } from './text';
import { type TextInputInstance, View, type ViewProps } from 'react-native';

const RequirementList = styled.View`
  gap: ${theme.spacing[100]};
  padding: ${theme.spacing[150]};
`;
const Item = styled.View`
  flex-direction: row;
  align-items: center;
  gap: ${theme.spacing[100]};
`;

type Props = Omit<PasswordInputProps, 'style'> & {
  style?: ViewProps['style'];
  requirements?: PasswordRequirement[];
  requirementsLabel?: string;
  requirementStatusLabel?: (label: string, met: boolean) => string;
};

export const SetPasswordInput = forwardRef<TextInputInstance, Props>(
  (
    {
      requirements = defaultPasswordRequirements,
      requirementsLabel = 'Password requirements',
      requirementStatusLabel,
      value,
      defaultValue,
      onChangeText,
      error,
      style,
      ...inputProps
    },
    ref
  ) => {
    const [internalValue, setInternalValue] = useState(defaultValue ?? '');
    const colors = useThemeColors();
    const passwordValue = value ?? internalValue;

    return (
      <View style={style}>
        <PasswordInput
          ref={ref}
          autoComplete="new-password"
          value={value}
          defaultValue={defaultValue}
          error={error}
          onChangeText={(text) => {
            if (value === undefined) setInternalValue(text);
            onChangeText?.(text);
          }}
          {...inputProps}
        />
        <RequirementList role="list" accessibilityLabel={requirementsLabel}>
          {requirements.map((requirement) => {
            const met = requirement.validate(passwordValue);
            const color = met ? colors.text.success : error ? colors.text.error : colors.text.secondary;

            return (
              <Item
                key={requirement.id}
                role="listitem"
                accessible
                accessibilityLabel={requirementStatusLabel?.(requirement.label, met)}
              >
                {met ? <Icon.Check size={16} color={color} aria-hidden /> : <Icon.Dot color={color} aria-hidden />}
                <Text.Caption color={color} style={{ flexShrink: 1 }}>
                  {requirement.label}
                </Text.Caption>
              </Item>
            );
          })}
        </RequirementList>
      </View>
    );
  }
);

SetPasswordInput.displayName = 'SetPasswordInput';
