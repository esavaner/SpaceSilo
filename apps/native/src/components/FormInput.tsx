import { Input, type InputProps } from '@repo/shared/native';
import {
  useController,
  type FieldValues,
  type Path,
  type UseControllerProps,
  type UseControllerReturn,
  type UseFormHandleSubmit,
} from 'react-hook-form';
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

type Field<T extends FieldValues, Name extends Path<T>> = Pick<
  UseControllerProps<T, Name>,
  'control' | 'name' | 'rules'
>;

export function formInputProps<T extends FieldValues, Name extends Path<T>>({
  field,
  fieldState,
}: UseControllerReturn<T, Name>) {
  return {
    ref: field.ref,
    value: field.value,
    onBlur: field.onBlur,
    onChangeText: field.onChange,
    error: fieldState.error?.message,
  };
}

export function FormInput<T extends FieldValues, Name extends Path<T>>({
  control,
  name,
  rules,
  ...props
}: Field<T, Name> & Omit<InputProps, 'value' | 'onBlur' | 'onChangeText' | 'error'>) {
  const input = useController({ control, name, rules });
  return <Input {...props} {...formInputProps(input)} />;
}
