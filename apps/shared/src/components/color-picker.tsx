import { useId } from 'react';
import Picker, { HueSlider, Panel1, Preview } from 'reanimated-color-picker';
import styled from 'styled-components/native';
import { Icon } from '../assets/icons';
import { contrastTextColor } from '../config/colors';
import { theme } from '../config/theme';
import { Button } from './button';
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

const Preset = styled(ColorSwatch)`
  width: ${theme.spacing[800]};
  height: ${theme.spacing[800]};
  align-items: center;
  justify-content: center;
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
  value: string;
  onValueChange: (hex: string) => void;
  presets?: readonly string[];
  disabled?: boolean;
  error?: string;
};

export const ColorPicker = ({
  label,
  closeLabel,
  value,
  onValueChange,
  presets,
  disabled,
  error,
}: ColorPickerProps) => {
  const { hasError, messages, describedBy, accessibilityHint } = getFieldA11y(useId(), { error, disabled });
  const hex = value.toUpperCase();

  return (
    <Field>
      <Text.FormLabel>{label}</Text.FormLabel>
      <Controls>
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
              <ColorSwatch style={{ backgroundColor: value, width: 16, height: 16 }} aria-hidden />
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
        {presets?.map((color) => {
          const selected = hex === color.toUpperCase();
          return (
            <Button
              key={color}
              isIcon
              center
              variant="tertiary"
              accessibilityLabel={`${label} ${color}`}
              accessibilityState={{ selected }}
              disabled={disabled}
              onPress={() => onValueChange(color)}
            >
              <Preset style={{ backgroundColor: color, opacity: disabled ? 0.5 : 1 }} aria-hidden>
                {selected && <Icon.Check color={contrastTextColor(color)} size={18} aria-hidden />}
              </Preset>
            </Button>
          );
        })}
      </Controls>
      {messages}
    </Field>
  );
};
