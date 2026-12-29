import { useId } from 'react';
import Picker, { HueSlider, Panel1, Preview } from 'reanimated-color-picker';
import styled from 'styled-components/native';
import { Icon } from '../assets/icons';
import { contrastTextColor, randomHexColor } from '../config/colors';
import { theme } from '../config/theme';
import { Button, IconButton } from './button';
import { DropdownMenu } from './dropdown';
import { getFieldA11y } from './input';
import { Text } from './text';

const Field = styled.View`
  gap: ${theme.spacing[100]};
`;

export const ColorSwatch = styled.View`
  width: ${theme.spacing[300]};
  height: ${theme.spacing[300]};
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

const Controls = styled(PickerRow)`
  flex-wrap: wrap;
  align-items: center;
`;

export type ColorPickerProps = {
  label: string;
  closeLabel: string;
  randomizeLabel: string;
  value: string;
  onValueChange: (hex: string) => void;
  disabled?: boolean;
  error?: string;
};

export const ColorPicker = ({
  label,
  closeLabel,
  randomizeLabel,
  value,
  onValueChange,
  disabled,
  error,
}: ColorPickerProps) => {
  const { hasError, messages, describedBy, accessibilityHint } = getFieldA11y(useId(), { error, disabled });
  const hex = value.toUpperCase();

  return (
    <Field>
      <Text.FormLabel>{label}</Text.FormLabel>
      <Controls>
        <IconButton
          icon={Icon.RefreshCw}
          iconColor={contrastTextColor(value)}
          accessibilityLabel={randomizeLabel}
          disabled={disabled}
          style={{ backgroundColor: value, opacity: disabled ? 0.5 : 1 }}
          onPress={() => onValueChange(randomHexColor())}
        />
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
      </Controls>
      {messages}
    </Field>
  );
};
