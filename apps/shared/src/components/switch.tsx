import { forwardRef, isValidElement } from 'react';
import { View, type ViewInstance } from 'react-native';
import styled, { css } from 'styled-components/native';
import { outlineOffset, theme } from '../config/theme';
import { type ToggleProps, useToggleField } from './use-toggle-field';

type StyledProps = {
  $active: boolean;
  $checked: boolean;
  $disabled?: boolean;
  $error?: boolean;
};

const Wrapper = styled.View`
  flex-direction: column;
`;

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

const Track = styled.View<StyledProps>`
  position: relative;
  width: 44px;
  height: 24px;
  justify-content: center;
  border-width: ${theme.borderWeight[25]};
  border-radius: ${theme.radius.full};
  border-color: ${({ $checked, $disabled, $error }) =>
    $disabled
      ? theme.colors.text.disabled
      : $error
        ? theme.colors.error.default
        : $checked
          ? theme.colors.primary.inverted
          : theme.colors.neutral.active};
  background-color: ${({ $checked, $disabled, $error }) =>
    $disabled
      ? theme.colors.disabled
      : $checked
        ? theme.colors.primary.default
        : $error
          ? theme.colors.error.default
          : theme.colors.surface.stronger};
  ${({ $active, $disabled }) =>
    $active && !$disabled
      ? css`
          box-shadow: 0 0 0 4px ${theme.colors.shadow.focus};
        `
      : ''}
`;

const Thumb = styled.View<Pick<StyledProps, '$checked' | '$disabled'>>`
  position: absolute;
  left: ${({ $checked }) => ($checked ? '21px' : '2px')};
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
  const { disabled, error, hideLabel } = props;
  const { controlProps, isActive, isChecked, labelId, style, label, messages } = useToggleField('switch', props);
  return (
    <Wrapper style={style}>
      <Control {...controlProps} ref={ref} $reverse={reverse}>
        <Track $active={isActive} $checked={isChecked} $disabled={disabled} $error={!!error}>
          <Thumb $checked={isChecked} $disabled={disabled} />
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
    </Wrapper>
  );
});

Switch.displayName = 'Switch';
