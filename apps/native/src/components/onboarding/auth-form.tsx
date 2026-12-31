import { passwordLabels } from '@/i18n/control-labels';
import { FormActions, Panel } from '@/components/layout';
import { FormEmailInput, FormInput, formInputActions, formSubmit } from '@/components/FormInput';
import type { LoginRequest, SetupRequest } from '@repo/shared/common';
import { BrandMark, Button, PasswordInput, SetPasswordInput, Text, theme } from '@repo/shared/native';
import { useForm, type Control, type Path } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { useSyncExternalStore } from 'react';
import { Keyboard, Platform, useWindowDimensions, View } from 'react-native';
import { isTV } from '@/tv';
import styled from 'styled-components/native';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useValidators } from '@/hooks/useValidators';
import { usePasswordRequirements } from '@/hooks/usePasswordRequirements';

type CredentialValues = LoginRequest & { serverUrl?: string };

export function CredentialFields<T extends CredentialValues>({
  control,
  submit,
  setFocus,
  includeServerUrl,
  disabled,
  newPasswordProps,
}: {
  control: Control<T>;
  submit: () => void;
  setFocus: (field: 'email' | 'password') => void;
  includeServerUrl?: boolean;
  disabled: boolean;
  newPasswordProps?: ReturnType<typeof usePasswordRequirements>['passwordProps'];
}) {
  const { t } = useTranslation();
  return (
    <>
      {includeServerUrl && (
        <FormInput
          control={control}
          name={'serverUrl' as Path<T>}
          required
          disabled={disabled}
          label={t('form.url')}
          placeholder={t('form.urlHint')}
          keyboardType="url"
          autoCapitalize="none"
          autoCorrect={false}
          autoFocus
          {...formInputActions(submit, () => setFocus('email'))}
        />
      )}
      <FormEmailInput
        control={control}
        autoFocus={!includeServerUrl && !newPasswordProps && Platform.OS === 'web' && isTV()}
        name={'email' as Path<T>}
        disabled={disabled}
        {...formInputActions(submit, () => setFocus('password'))}
      />
      <FormInput
        as={newPasswordProps ? SetPasswordInput : PasswordInput}
        control={control}
        name={'password' as Path<T>}
        required
        disabled={disabled}
        label={t('form.password')}
        {...(newPasswordProps ?? passwordLabels(t))}
        {...formInputActions(submit)}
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
    <View style={{ alignItems: 'center' }}>
      <BrandMark size={Math.min(144, width * 0.3, available * 0.18)} />
    </View>
  );
}

export type OnboardingFormValues = SetupRequest & { serverUrl?: string };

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
  const { passwordSchema, passwordProps } = usePasswordRequirements();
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
            required
            disabled={submitting}
            label={t('form.server')}
            placeholder={t('form.serverHint')}
            autoFocus
            {...formInputActions(submit, () => setFocus('name'))}
          />
          <FormInput
            control={control}
            name="name"
            disabled={submitting}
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
        disabled={submitting}
        newPasswordProps={setup ? passwordProps : undefined}
      />
      <FormActions>
        <Button onPress={submit} loading={submitting}>
          {submitLabel}
        </Button>
      </FormActions>
    </Form>
  );
}
