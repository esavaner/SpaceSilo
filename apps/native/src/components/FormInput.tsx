import { Input, type InputProps, type PasswordInput, type SetPasswordInput } from '@repo/shared/native';
import { useController, type FieldValues, type Path, type Control, type UseFormHandleSubmit } from 'react-hook-form';
import { Platform } from 'react-native';

// Both keyboard and button events should validate once and pass only the form values to the mutation.
export function formSubmit<T extends FieldValues>(
  handleSubmit: UseFormHandleSubmit<T>,
  onValid: (values: T) => void | Promise<void>,
  pending: boolean
) {
  const submit = handleSubmit((values) => onValid(values));
  return () => {
    if (!pending) return submit();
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

type Props<T extends FieldValues> = Omit<InputProps, 'value' | 'onBlur' | 'onChangeText' | 'error'> & {
  control: Control<T>;
  name: Path<T>;
  as?: typeof Input | typeof PasswordInput | typeof SetPasswordInput;
};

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
