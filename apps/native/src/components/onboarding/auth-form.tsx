import { FormActions, Panel } from '@/components/layout';
import { FormInput, formInputActions, formSubmit } from '@/components/FormInput';
import { Button, PasswordInput, Text, theme } from '@repo/shared/native';
import { useController, useForm, type Control, type FieldValues, type Path } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import styled from 'styled-components/native';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useValidators } from '@/hooks/useValidators';
import { usePasswordRequirements } from '@/hooks/usePasswordRequirements';

type CredentialValues = FieldValues & {
  email: string;
  password: string;
};

export function EmailPasswordFields<T extends CredentialValues>({
  control,
  submit,
  focusPassword,
  passwordAutoComplete,
}: {
  control: Control<T>;
  submit: () => void;
  focusPassword: () => void;
  passwordAutoComplete?: 'current-password' | 'new-password';
}) {
  const { t } = useTranslation();
  const { field, fieldState } = useController({ control, name: 'password' as Path<T> });
  return (
    <>
      <FormInput
        control={control}
        name={'email' as Path<T>}
        label={t('form.email')}
        placeholder={t('form.emailHint')}
        keyboardType="email-address"
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="email"
        {...formInputActions(submit, focusPassword)}
      />
      <PasswordInput
        ref={field.ref}
        value={field.value}
        onChangeText={field.onChange}
        onBlur={field.onBlur}
        error={fieldState.error?.message}
        label={t('form.password')}
        showPasswordLabel={t('password.show')}
        hidePasswordLabel={t('password.hide')}
        autoComplete={passwordAutoComplete}
        {...formInputActions(submit)}
      />
    </>
  );
}

const Form = styled(Panel)`
  background-color: ${theme.colors.surface.weak};
  width: 100%;
  max-width: 480px;
  align-self: center;
  gap: ${theme.spacing[400]};
`;

export type OnboardingFormValues = {
  name?: string;
  serverName: string;
  serverUrl?: string;
  email: string;
  password: string;
};

export function OnboardingAuthForm({
  setup,
  includeServerUrl,
  title,
  submitLabel,
  submitting,
  onSubmit,
}: {
  setup?: boolean;
  includeServerUrl?: boolean;
  title: string;
  submitLabel: string;
  submitting: boolean;
  onSubmit: (values: OnboardingFormValues) => void | Promise<void>;
}) {
  const { t } = useTranslation();
  const validators = useValidators(/^[^\s@]+@[^\s@]+\.[^\s@]+$/);
  const { passwordSchema } = usePasswordRequirements();
  const schema = validators.credentials.extend({
    name: z.string().optional(),
    password: setup ? passwordSchema : validators.credentials.shape.password,
    serverName: setup ? validators.serverName : z.string(),
    serverUrl: includeServerUrl ? validators.serverUrl : z.string().optional(),
  });
  const { control, handleSubmit, setFocus } = useForm({
    resolver: zodResolver(schema),
    defaultValues: { name: '', serverName: '', serverUrl: '', email: '', password: '' },
  });
  const submit = formSubmit(handleSubmit, onSubmit, submitting);

  return (
    <Form>
      <Text.H1>{title}</Text.H1>
      {includeServerUrl && (
        <FormInput
          control={control}
          name="serverUrl"
          label={t('form.url')}
          placeholder={t('form.urlHint')}
          keyboardType="url"
          autoCapitalize="none"
          autoCorrect={false}
          autoFocus
          {...formInputActions(submit, () => setFocus('email'))}
        />
      )}
      {setup && (
        <>
          <FormInput
            control={control}
            name="serverName"
            label={t('form.server')}
            placeholder={t('form.serverHint')}
            autoFocus
            {...formInputActions(submit, () => setFocus('name'))}
          />
          <FormInput
            control={control}
            name="name"
            label={t('form.name')}
            placeholder={t('auth.name')}
            {...formInputActions(submit, () => setFocus('email'))}
          />
        </>
      )}
      <EmailPasswordFields
        control={control}
        submit={submit}
        focusPassword={() => setFocus('password')}
        passwordAutoComplete={setup ? 'new-password' : 'current-password'}
      />
      <FormActions>
        <Button onPress={submit} loading={submitting}>
          {submitLabel}
        </Button>
      </FormActions>
    </Form>
  );
}
