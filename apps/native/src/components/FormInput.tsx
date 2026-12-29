import { Input, type InputProps, type PasswordInput, type SetPasswordInput } from '@repo/shared/native';
import { useController, type FieldValues, type Path, type Control, type UseFormHandleSubmit } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { useRef } from 'react';
import { Platform, type TextInputInstance } from 'react-native';

// Both keyboard and button events should validate once and pass only the form values to the mutation.
export function formSubmit<T extends FieldValues>(
  handleSubmit: UseFormHandleSubmit<T>,
  onValid: (values: T) => void | Promise<void>,
  disabled: boolean
) {
  const submit = handleSubmit((values) => onValid(values));
  return () => {
    if (!disabled) return submit();
  };
}

// Keep native editing active until the next input has focus, especially with a TV remote.
export function formInputActions(
  submit: () => void,
  focusNext?: () => void
): Pick<InputProps, 'onSubmitEditing' | 'returnKeyType' | 'submitBehavior' | 'blurOnSubmit'> {
  if (Platform.OS === 'web') return { onSubmitEditing: submit, blurOnSubmit: false };
  if (focusNext) return { onSubmitEditing: focusNext, returnKeyType: 'next', submitBehavior: 'submit' };
  return { onSubmitEditing: submit, returnKeyType: 'done' };
}

// For groups of plain inputs without react-hook-form's setFocus.
export function useInputSequence(submit: () => void, count: number) {
  const inputs = useRef<(TextInputInstance | null)[]>([]);
  return (index: number) => ({
    ref: (input: TextInputInstance | null) => {
      inputs.current[index] = input;
    },
    ...formInputActions(submit, index + 1 < count ? () => inputs.current[index + 1]?.focus() : undefined),
  });
}

type Props<T extends FieldValues> = Omit<InputProps, 'value' | 'onBlur' | 'onChangeText' | 'error'> & {
  control: Control<T>;
  name: Path<T>;
  as?: typeof Input | typeof PasswordInput | typeof SetPasswordInput;
};

export function FormEmailInput<T extends FieldValues>(props: Props<T>) {
  const { t } = useTranslation();
  return (
    <FormInput
      required
      label={t('form.email')}
      placeholder={t('form.emailHint')}
      keyboardType="email-address"
      autoCapitalize="none"
      autoCorrect={false}
      autoComplete="email"
      {...props}
    />
  );
}

export function FormInput<T extends FieldValues>({ control, name, as: Field = Input, ...props }: Props<T>) {
  const { field, fieldState } = useController({ control, name });
  return (
    <Field
      {...props}
      ref={field.ref}
      value={field.value}
      onBlur={field.onBlur}
      onChangeText={field.onChange}
      error={fieldState.error?.message}
    />
  );
}
