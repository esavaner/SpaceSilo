import { FormActions, Panel } from '@/components/layout';
import welcome from '@/assets/images/welcome.png';
import { FormInput, formInputActions, formInputProps, formSubmit } from '@/components/FormInput';
import { Button, PasswordInput, Text, theme } from '@repo/shared/native';
import { Controller, useForm, type Control, type FieldValues, type Path } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { useSyncExternalStore } from 'react';
import { Image, Keyboard, useWindowDimensions } from 'react-native';
import styled from 'styled-components/native';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useValidators } from '@/hooks/useValidators';
import { usePasswordRequirements } from '@/hooks/usePasswordRequirements';

type CredentialValues = FieldValues & {
  serverUrl?: string;
  email: string;
  password: string;
};

export function CredentialFields<T extends CredentialValues>({
  control,
  submit,
  setFocus,
  includeServerUrl,
  passwordAutoComplete,
}: {
  control: Control<T>;
  submit: () => void;
  setFocus: (field: 'email' | 'password') => void;
  includeServerUrl?: boolean;
  passwordAutoComplete?: 'current-password' | 'new-password';
}) {
  const { t } = useTranslation();
  return (
    <>
      {includeServerUrl && (
        <FormInput
          control={control}
          name={'serverUrl' as Path<T>}
          label={t('form.url')}
          placeholder={t('form.urlHint')}
          keyboardType="url"
          autoCapitalize="none"
          autoCorrect={false}
          autoFocus
          {...formInputActions(submit, () => setFocus('email'))}
        />
      )}
      <FormInput
        control={control}
        name={'email' as Path<T>}
        label={t('form.email')}
        placeholder={t('form.emailHint')}
        keyboardType="email-address"
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="email"
        {...formInputActions(submit, () => setFocus('password'))}
      />
      <Controller
        control={control}
        name={'password' as Path<T>}
        render={(password) => (
          <PasswordInput
            {...formInputProps(password)}
            label={t('form.password')}
            showPasswordLabel={t('password.show')}
            hidePasswordLabel={t('password.hide')}
            autoComplete={passwordAutoComplete}
            {...formInputActions(submit)}
          />
        )}
      />
    </>
  );
}

const Form = styled(Panel)`
  background-color: ${theme.colors.surface.weak};
  border-radius: ${theme.radius[400]};
  width: 100%;
  max-width: 480px;
  align-self: center;
  gap: ${theme.spacing[400]};
`;

function subscribeKeyboard(change: () => void) {
  const show = Keyboard.addListener('keyboardDidShow', change);
  const hide = Keyboard.addListener('keyboardDidHide', change);
  return () => {
    show.remove();
    hide.remove();
  };
}

// Native windows can keep their full height behind the keyboard. Web has no Keyboard.metrics.
const keyboardTop = () => Keyboard.metrics?.()?.screenY;

function WelcomeImage({ setup }: { setup?: boolean }) {
  const { height, width } = useWindowDimensions();
  const top = useSyncExternalStore(subscribeKeyboard, keyboardTop, keyboardTop);
  const available = Math.min(height, top ?? height);
  if (available < (setup ? 660 : 520)) return null;
  return (
    <Image
      source={welcome}
      alt=""
      accessible={false}
      resizeMode="contain"
      style={{ width: '100%', height: Math.min(144, width * 0.3, available * 0.18) }}
    />
  );
}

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
      <WelcomeImage setup={setup} />
      <Text.H1 center>{title}</Text.H1>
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
      <CredentialFields
        control={control}
        submit={submit}
        setFocus={setFocus}
        includeServerUrl={includeServerUrl}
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
