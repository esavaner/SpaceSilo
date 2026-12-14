import { useId } from 'react';
import Picker, { HueSlider, Panel1, Preview } from 'reanimated-color-picker';
import styled from 'styled-components/native';
import { Icon } from '../assets/icons';
import { theme } from '../config/theme';
import { Button } from './button';
import { DropdownMenu } from './dropdown';
import { getFieldA11y, InputInfo } from './input';
import { Text } from './text';

const Field = styled.View`
  gap: ${theme.spacing[100]};
`;

const Dot = styled.View`
  width: 16px;
  height: 16px;
  border-radius: ${theme.radius.full};
  border: ${theme.borderWeight[25]} solid ${theme.colors.neutral.base};
`;

const Panel = styled.View`
  width: 300px;
  max-width: 100%;
  align-self: center;
  padding: ${theme.spacing[300]};
`;

const PickerRow = styled.View`
  flex-direction: row;
  gap: ${theme.spacing[200]};
`;

export type ColorPickerProps = {
  label: string;
  closeLabel: string;
  value: string;
  onValueChange: (hex: string) => void;
  disabled?: boolean;
  error?: string;
};

export const ColorPicker = ({ label, closeLabel, value, onValueChange, disabled, error }: ColorPickerProps) => {
  const { hasError, errorId, describedBy, accessibilityHint } = getFieldA11y(useId(), { error, disabled });
  const hex = value.toUpperCase();

  return (
    <Field>
      <Text.FormLabel>{label}</Text.FormLabel>
      <DropdownMenu
        label={label}
        closeLabel={closeLabel}
        style={{ alignSelf: 'flex-start' }}
        trigger={({ isOpen, toggle, menuId }) => (
          <Button
            variant="secondary"
            disabled={disabled}
            accessibilityLabel={`${label} ${hex}`}
            accessibilityHint={accessibilityHint}
            aria-haspopup="dialog"
            aria-expanded={isOpen}
            aria-controls={isOpen ? menuId : undefined}
            aria-invalid={hasError}
            aria-describedby={describedBy}
            onPress={toggle}
          >
            <Dot style={{ backgroundColor: value }} aria-hidden />
            {hex}
            <Icon.ChevronDown size={16} aria-hidden />
          </Button>
        )}
      >
        {({ menuId, isMobile }) => (
          <Panel nativeID={menuId} role={isMobile ? undefined : 'dialog'} accessibilityLabel={label}>
            <Picker value={value} style={{ gap: 10 }} onCompleteJS={({ hex }) => onValueChange(hex)}>
              <Preview />
              <PickerRow>
                <Panel1 style={{ flex: 1 }} />
                <HueSlider vertical />
              </PickerRow>
            </Picker>
          </Panel>
        )}
      </DropdownMenu>
      {hasError && (
        <InputInfo id={errorId} error>
          {error}
        </InputInfo>
      )}
    </Field>
  );
};
