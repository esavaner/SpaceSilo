import { Input, type InputProps } from '@repo/shared/native';
import { useController, type FieldValues, type Path, type UseControllerProps } from 'react-hook-form';

type Props<T extends FieldValues, Name extends Path<T>> = Pick<
  UseControllerProps<T, Name>,
  'control' | 'name' | 'rules'
> &
  Omit<InputProps, 'value' | 'onBlur' | 'onChangeText' | 'error'>;

export function FormInput<T extends FieldValues, Name extends Path<T>>({
  control,
  name,
  rules,
  ...props
}: Props<T, Name>) {
  const { field, fieldState } = useController({ control, name, rules });
  return (
    <Input
      {...props}
      value={field.value}
      onBlur={field.onBlur}
      onChangeText={field.onChange}
      error={fieldState.error?.message}
    />
  );
}
