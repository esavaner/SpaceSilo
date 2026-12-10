import { Button, Input, Text, theme } from '@repo/shared/native';
import { Controller, useForm, type Control, type FieldErrors, type FieldValues, type Path } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import styled from 'styled-components/native';
import { useValidators } from '@/hooks/useValidators';

type CredentialValues = FieldValues & {
  email: string;
  password: string;
};

export function EmailPasswordFields<T extends CredentialValues>({
  control,
  errors,
  passwordAutoComplete,
  emailRules,
  passwordRules,
}: {
  control: Control<T>;
  errors: FieldErrors<T>;
  passwordAutoComplete?: 'current-password' | 'new-password';
  emailRules?: React.ComponentProps<typeof Controller<T>>['rules'];
  passwordRules?: React.ComponentProps<typeof Controller<T>>['rules'];
}) {
  const { t } = useTranslation();
  return (
    <>
      <Controller
        control={control}
        name={'email' as Path<T>}
        rules={emailRules}
        render={({ field }) => (
          <Input
            label={t('inputs.email')}
            placeholder={t('placeholders.email')}
            keyboardType="email-address"
            autoCapitalize="none"
            autoCorrect={false}
            autoComplete="email"
            value={field.value}
            onBlur={field.onBlur}
            onChangeText={field.onChange}
            error={typeof errors.email?.message === 'string' ? errors.email.message : undefined}
          />
        )}
      />
      <Controller
        control={control}
        name={'password' as Path<T>}
        rules={passwordRules}
        render={({ field }) => (
          <Input
            label={t('inputs.password')}
            placeholder={t('placeholders.password')}
            secureTextEntry
            autoComplete={passwordAutoComplete}
            value={field.value}
            onBlur={field.onBlur}
            onChangeText={field.onChange}
            error={typeof errors.password?.message === 'string' ? errors.password.message : undefined}
          />
        )}
      />
    </>
  );
}

const Form = styled.View`
  width: 100%;
  max-width: 420px;
  gap: ${theme.spacing[300]};
`;

export type OnboardingFormValues = {
  name?: string;
  serverName: string;
  serverUrl?: string;
  email: string;
  password: string;
};

export function OnboardingAuthForm({
  includeName,
  includeServerName,
  includeServerUrl,
  title,
  submitLabel,
  submitting,
  onSubmit,
}: {
  includeName?: boolean;
  includeServerName?: boolean;
  includeServerUrl?: boolean;
  title: string;
  submitLabel: string;
  submitting: boolean;
  onSubmit: (values: OnboardingFormValues) => void | Promise<void>;
}) {
  const { t } = useTranslation();
  const validators = useValidators();
  const {
    control,
    handleSubmit,
    formState: { errors },
  } = useForm<OnboardingFormValues>({
    defaultValues: { name: '', serverName: '', serverUrl: '', email: '', password: '' },
  });

  return (
    <Form>
      <Text.H1>{title}</Text.H1>
      {includeServerUrl && (
        <Controller
          control={control}
          name="serverUrl"
          rules={{
            validate: async (value) => {
              try {
                await validators.serverUrl.validate(value);
                return true;
              } catch (error) {
                return error instanceof Error ? error.message : t('errors.serverUrlInvalid');
              }
            },
          }}
          render={({ field }) => (
            <Input
              label={t('inputs.serverUrl')}
              placeholder={t('placeholders.serverUrl')}
              keyboardType="url"
              autoCapitalize="none"
              autoCorrect={false}
              autoFocus
              value={field.value}
              onBlur={field.onBlur}
              onChangeText={field.onChange}
              error={errors.serverUrl?.message}
            />
          )}
        />
      )}
      {includeServerName && (
        <Controller
          control={control}
          name="serverName"
          rules={{
            required: t('errors.serverNameRequired'),
            validate: (value) => value.trim().length > 0 || t('errors.serverNameRequired'),
          }}
          render={({ field }) => (
            <Input
              label={t('inputs.serverName')}
              placeholder={t('placeholders.serverName')}
              autoFocus
              value={field.value}
              onBlur={field.onBlur}
              onChangeText={field.onChange}
              error={errors.serverName?.message}
            />
          )}
        />
      )}
      {includeName && (
        <Controller
          control={control}
          name="name"
          render={({ field }) => (
            <Input
              label={t('inputs.displayName')}
              placeholder={t('onboarding.setup.namePlaceholder')}
              value={field.value}
              onBlur={field.onBlur}
              onChangeText={field.onChange}
            />
          )}
        />
      )}
      <EmailPasswordFields
        control={control}
        errors={errors}
        passwordAutoComplete={includeName ? 'new-password' : 'current-password'}
        emailRules={{
          required: t('errors.emailRequired'),
          pattern: { value: /^[^\s@]+@[^\s@]+\.[^\s@]+$/, message: t('errors.emailInvalid') },
        }}
        passwordRules={{ required: t('errors.passwordRequired') }}
      />
      <Button onPress={handleSubmit(onSubmit)} loading={submitting}>
        {submitLabel}
      </Button>
    </Form>
  );
}
