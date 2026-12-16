import { forwardRef, useId, useImperativeHandle, useRef, useState, type ReactElement } from 'react';
import { Platform, StyleSheet, View, type ViewInstance, type PressableProps, type ViewProps } from 'react-native';
import styled, { css } from 'styled-components/native';
import { outlineOffset, theme, useThemeColors } from '../config/theme';
import { Text } from './text';
import { getFieldA11y, Input, type InputProps } from './input';
import { Icon } from '../assets/icons';
import { OverflowFade } from './overflow-fade';
import { DropdownMenu, DropdownOption } from './dropdown';
import { pressableFocus, useNativeInteraction, webSpaceActivation } from './component-utils';

const TriggerContent = styled.View`
  min-height: 38px;
  justify-content: center;
`;
const OptionContent = styled.View.attrs({ pointerEvents: 'none', 'aria-hidden': true })<{ $disabled?: boolean }>`
  align-items: flex-start;
  flex-shrink: 1;
  opacity: ${({ $disabled }) => ($disabled ? 0.6 : 1)};
`;
const Trigger = styled.Pressable<{ $active: boolean }>`
  border-radius: ${theme.radius[150]};
  ${({ $active }) =>
    $active &&
    css`
      background-color: ${theme.colors.surface.medium};
    `}
  &:focus-visible {
    outline: 2px solid ${theme.colors.neutral.active};
    ${outlineOffset('1px')}
  }
`;
const SelectedValues = styled.View`
  flex-direction: row;
  flex-wrap: wrap;
  align-items: center;
  gap: ${theme.spacing[100]};
`;
const SelectedValueChip = styled.View`
  flex-direction: row;
  align-items: center;
  gap: ${theme.spacing[200]};
  padding: ${theme.spacing[50]} ${theme.spacing[100]};
  border-radius: ${theme.radius[150]};
  background-color: ${theme.colors.surface.stronger};
`;
const ChipRemoveVisual = styled.Pressable<{ $active: boolean }>`
  padding: ${theme.spacing[50]};
  border-radius: ${theme.radius[150]};
  cursor: pointer;
  &:hover {
    background-color: ${theme.colors.surface.darker};
  }
  &:focus-visible {
    outline: 2px solid ${theme.colors.neutral.active};
    ${outlineOffset('1px')}
  }
  &:active {
    opacity: 0.7;
  }
  ${({ $active }) =>
    $active &&
    css`
      background-color: ${theme.colors.surface.darker};
    `}
`;

const ChipRemove = (props: PressableProps) => {
  const { isActive, ...interactionHandlers } = useNativeInteraction({});
  return <ChipRemoveVisual {...props} $active={isActive} role="button" {...interactionHandlers} />;
};

type SelectValue = string | number | readonly string[];

const parseValue = (rawValue: SelectValue | undefined, multiple?: boolean): string[] => {
  if (rawValue === undefined || rawValue === '') return [];
  if (typeof rawValue === 'string') {
    return multiple
      ? rawValue
          .split(',')
          .map((entry) => entry.trim())
          .filter(Boolean)
      : [rawValue];
  }
  if (typeof rawValue === 'number') return [String(rawValue)];
  return [...rawValue];
};

export type SelectOption = {
  label: string;
  value: string;
  /** Optional visual for the menu and selected value. The label still drives search and accessibility. */
  content?: ReactElement;
};

export type SelectProps = Omit<InputProps, 'onChange' | 'onBlur' | 'value' | 'defaultValue'> & {
  name?: string;
  value?: SelectValue;
  defaultValue?: SelectValue;
  options: SelectOption[];
  multiple?: boolean;
  searchable?: boolean;
  searchPlaceholder?: string;
  noOptionsLabel?: string;
  closeLabel?: string;
  removeLabel?: (label: string) => string;
  onBlur?: () => void;
  onValueChange?: (value: string) => void;
  onValuesChange?: (values: string[]) => void;
  onOptionChange?: (option: SelectOption) => void;
  onSearchChange?: (query: string) => void;
  containerStyle?: ViewProps['style'];
};

/** The ref targets the pressable trigger; use value callbacks rather than DOM form events. */
export const Select = forwardRef<ViewInstance, SelectProps>(
  (
    {
      id,
      name,
      label,
      options,
      value,
      defaultValue,
      multiple,
      placeholder,
      error,
      searchable,
      searchPlaceholder = 'Search options',
      noOptionsLabel = 'No matches found',
      closeLabel,
      removeLabel = (label) => `Remove ${label}`,
      disabled: disabledProp,
      editable,
      onBlur,
      onChangeText,
      onValueChange,
      onValuesChange,
      onOptionChange,
      onSearchChange,
      containerStyle,
      ...rest
    },
    ref
  ) => {
    const disabled = disabledProp || editable === false;
    const generatedId = useId();
    const triggerRef = useRef<ViewInstance>(null);
    useImperativeHandle(ref, () => triggerRef.current!, []);
    const colors = useThemeColors();
    const selectId = id || rest.nativeID || name || `select-${generatedId.replace(/:/g, '')}`;
    const { describedBy, accessibilityHint } = getFieldA11y(selectId, { info: rest.info, error, disabled });
    const [search, setSearch] = useState('');
    const [internalValues, setInternalValues] = useState(() => parseValue(defaultValue, multiple));
    const { isActive: isTriggerActive, ...triggerInteractionHandlers } = useNativeInteraction({
      onFocus: rest.onFocus,
      onPressIn: rest.onPressIn,
      onPressOut: rest.onPressOut,
    });
    const selectedValues = value === undefined ? internalValues : parseValue(value, multiple);
    const selectedOptions = selectedValues
      .map((entry) => options.find((option) => option.value === entry))
      .filter((entry) => entry !== undefined);
    const selection = selectedOptions.map((option) => option.label).join(', ') || placeholder;
    const triggerLabel = rest['aria-label'] ?? rest.accessibilityLabel ?? label;
    const filteredOptions =
      !searchable || !search.trim()
        ? options
        : options.filter((option) => option.label.toLowerCase().includes(search.trim().toLowerCase()));

    const selectOption = (option: SelectOption) => {
      const nextValues = multiple
        ? selectedValues.includes(option.value)
          ? selectedValues.filter((entry) => entry !== option.value)
          : [...selectedValues, option.value]
        : [option.value];
      if (value === undefined) setInternalValues(nextValues);
      const nextValue = nextValues.join(',');
      onChangeText?.(nextValue);
      onValueChange?.(nextValue);
      onValuesChange?.(nextValues);
      onOptionChange?.(option);
    };

    return (
      <DropdownMenu
        matchTriggerWidth
        label={label}
        closeLabel={closeLabel}
        style={containerStyle}
        onClose={() => {
          setSearch('');
          onSearchChange?.('');
          onBlur?.();
        }}
        trigger={({ isOpen, toggle, menuId }) => (
          <Input
            {...rest}
            id={selectId}
            label={label}
            error={error}
            disabled={disabled}
            icon={
              <Icon.ChevronDown
                color={disabled ? colors.text.disabled : colors.text.secondary}
                style={{ transform: [{ rotate: isOpen ? '180deg' : '0deg' }] }}
                aria-hidden
              />
            }
            wrapperOnPress={toggle}
            customInput={
              <TriggerContent>
                <Trigger
                  style={StyleSheet.absoluteFill}
                  ref={triggerRef}
                  $active={isTriggerActive}
                  role="combobox"
                  accessibilityLabel={
                    Platform.OS === 'web' ? [triggerLabel, selection].filter(Boolean).join(', ') : triggerLabel
                  }
                  accessibilityValue={{ text: selection }}
                  aria-labelledby={rest['aria-labelledby']}
                  hasTVPreferredFocus={rest.hasTVPreferredFocus}
                  accessibilityHint={rest.accessibilityHint ?? accessibilityHint}
                  aria-haspopup="listbox"
                  aria-expanded={isOpen}
                  aria-controls={isOpen ? menuId : undefined}
                  aria-invalid={!!error || undefined}
                  aria-required={rest.required || undefined}
                  aria-describedby={describedBy}
                  disabled={disabled}
                  {...pressableFocus(!disabled, rest)}
                  {...triggerInteractionHandlers}
                  {...webSpaceActivation}
                  onPress={(event) => {
                    event.stopPropagation();
                    toggle();
                  }}
                />
                {multiple && selectedOptions.length ? (
                  <SelectedValues pointerEvents="box-none">
                    {selectedOptions.map((option) => (
                      <SelectedValueChip key={option.value} pointerEvents="box-none">
                        {option.content ? (
                          <OptionContent $disabled={disabled}>{option.content}</OptionContent>
                        ) : (
                          <Text.Label
                            pointerEvents="none"
                            aria-hidden
                            color={disabled ? theme.colors.text.disabled : theme.colors.text.default}
                          >
                            {option.label}
                          </Text.Label>
                        )}
                        {!disabled && (
                          <ChipRemove
                            accessibilityLabel={removeLabel(option.label)}
                            hitSlop={8}
                            onPress={(event) => {
                              event.stopPropagation();
                              triggerRef.current?.focus();
                              selectOption(option);
                            }}
                          >
                            <Icon.X size={16} color={colors.text.secondary} aria-hidden />
                          </ChipRemove>
                        )}
                      </SelectedValueChip>
                    ))}
                  </SelectedValues>
                ) : selectedOptions[0]?.content ? (
                  <OptionContent $disabled={disabled}>{selectedOptions[0].content}</OptionContent>
                ) : (
                  <Text.FormPlaceholder
                    pointerEvents="none"
                    aria-hidden
                    color={
                      disabled
                        ? theme.colors.text.disabled
                        : selectedOptions.length
                          ? theme.colors.text.default
                          : theme.colors.text.secondary
                    }
                  >
                    {selectedOptions[0]?.label || placeholder || label}
                  </Text.FormPlaceholder>
                )}
              </TriggerContent>
            }
          />
        )}
      >
        {({ close, isMobile, menuId }) => {
          // React Native Web supports listbox, but React Native's Role type omits it.
          const listProps = {
            nativeID: menuId,
            role: (Platform.OS === 'web' ? 'listbox' : 'list') as ViewProps['role'],
            accessibilityLabel: label,
            'aria-multiselectable': multiple || undefined,
          };
          const preferred =
            filteredOptions.find((option) => selectedValues.includes(option.value)) ?? filteredOptions[0];
          const optionList = (
            <View {...listProps}>
              {filteredOptions.map((option) => {
                const isSelected = selectedValues.includes(option.value);
                return (
                  <DropdownOption
                    key={option.value}
                    role="option"
                    accessibilityLabel={option.label}
                    selected={isSelected}
                    tabIndex={isMobile ? undefined : -1}
                    hasTVPreferredFocus={Platform.isTV && option === preferred}
                    onPress={() => {
                      selectOption(option);
                      if (!multiple) close();
                    }}
                  >
                    {option.content ? (
                      <OptionContent style={{ flex: 1 }}>{option.content}</OptionContent>
                    ) : (
                      <Text.S style={{ flex: 1 }}>{option.label}</Text.S>
                    )}
                    {isSelected && <Icon.Check size={20} aria-hidden />}
                  </DropdownOption>
                );
              })}
            </View>
          );
          return (
            <View style={{ gap: 8 }}>
              {searchable && (
                <Input
                  hideLabel
                  label={searchPlaceholder}
                  placeholder={searchPlaceholder}
                  value={search}
                  onChangeText={(query) => {
                    setSearch(query);
                    onSearchChange?.(query);
                  }}
                  inputMode="search"
                />
              )}
              {filteredOptions.length === 0 && (
                <Text.FormMessage role="status" aria-live="polite">
                  {noOptionsLabel}
                </Text.FormMessage>
              )}
              {isMobile ? optionList : <OverflowFade maxHeight={260}>{optionList}</OverflowFade>}
            </View>
          );
        }}
      </DropdownMenu>
    );
  }
);

Select.displayName = 'Select';
