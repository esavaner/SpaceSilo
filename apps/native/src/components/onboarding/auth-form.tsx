import { FormInput } from '@/components/FormInput';
import { Button, Text, theme } from '@repo/shared/native';
import { type UseControllerProps, useForm, type Control, type FieldValues, type Path } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import styled from 'styled-components/native';
import { useValidators } from '@/hooks/useValidators';

type CredentialValues = FieldValues & {
  email: string;
  password: string;
};

export function EmailPasswordFields<T extends CredentialValues>({
  control,
  passwordAutoComplete,
  emailRules,
  passwordRules,
}: {
  control: Control<T>;
  passwordAutoComplete?: 'current-password' | 'new-password';
  emailRules?: UseControllerProps<T>['rules'];
  passwordRules?: UseControllerProps<T>['rules'];
}) {
  const { t } = useTranslation();
  return (
    <>
      <FormInput
        control={control}
        name={'email' as Path<T>}
        rules={emailRules}
        label={t('form.email')}
        placeholder={t('form.emailHint')}
        keyboardType="email-address"
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="email"
      />
      <FormInput
        control={control}
        name={'password' as Path<T>}
        rules={passwordRules}
        label={t('form.password')}
        placeholder={t('form.passwordHint')}
        secureTextEntry
        autoComplete={passwordAutoComplete}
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
  const { control, handleSubmit } = useForm<OnboardingFormValues>({
    defaultValues: { name: '', serverName: '', serverUrl: '', email: '', password: '' },
  });

  return (
    <Form>
      <Text.H1>{title}</Text.H1>
      {includeServerUrl && (
        <FormInput
          control={control}
          name="serverUrl"
          rules={{
            validate: async (value) => {
              try {
                await validators.serverUrl.validate(value);
                return true;
              } catch (error) {
                return error instanceof Error ? error.message : t('form.urlInvalid');
              }
            },
          }}
          label={t('form.url')}
          placeholder={t('form.urlHint')}
          keyboardType="url"
          autoCapitalize="none"
          autoCorrect={false}
          autoFocus
        />
      )}
      {includeServerName && (
        <FormInput
          control={control}
          name="serverName"
          rules={{
            required: t('api.server.name'),
            validate: (value) => value.trim().length > 0 || t('api.server.name'),
          }}
          label={t('form.server')}
          placeholder={t('form.serverHint')}
          autoFocus
        />
      )}
      {includeName && <FormInput control={control} name="name" label={t('form.name')} placeholder={t('auth.name')} />}
      <EmailPasswordFields
        control={control}
        passwordAutoComplete={includeName ? 'new-password' : 'current-password'}
        emailRules={{
          required: t('form.emailRequired'),
          pattern: { value: /^[^\s@]+@[^\s@]+\.[^\s@]+$/, message: t('form.emailInvalid') },
        }}
        passwordRules={{ required: t('form.passwordRequired') }}
      />
      <Button onPress={() => handleSubmit(onSubmit)()} loading={submitting}>
        {submitLabel}
      </Button>
    </Form>
  );
}
