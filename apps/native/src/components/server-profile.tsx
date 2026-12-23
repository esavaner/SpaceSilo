import { FormActions, ItemDetails, Row, WrappingGrid } from './layout';
import { SettingsHeading, SettingsPanel } from './settings-layout';
import { formInputActions, formSubmit } from './FormInput';
import { requiredString, type ChangePasswordRequest } from '@repo/shared/common';
import { ApiError } from '@/api/_client';
import { zodResolver } from '@hookform/resolvers/zod';
import { useController, useForm } from 'react-hook-form';
import { z } from 'zod';
import { usePasswordRequirements } from '@/hooks/usePasswordRequirements';
import { tApiErr } from '@/i18n/translate';
import { type ServerConnectionWithClient } from '@/providers/ServerProvider';
import {
  Avatar,
  Button,
  ColorPicker,
  Icon,
  Input,
  LoadingState,
  PasswordInput,
  SetPasswordInput,
  Text,
  theme,
  useThemeColors,
} from '@repo/shared/native';
import { toast } from '@/lib/toast';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

export function ServerProfile({ server }: { server: ServerConnectionWithClient }) {
  const { t } = useTranslation();
  const colors = useThemeColors();
  const queryClient = useQueryClient();
  const userId = server.client.account?.id;
  const queryKey = ['profile', server.id, userId];
  const defaultColor = colors.primary.default;
  const [name, setName] = useState('');
  const [color, setColor] = useState(defaultColor);
  const { passwordSchema, passwordProps } = usePasswordRequirements();
  const { control, handleSubmit, reset, setFocus, setError } = useForm({
    defaultValues: { currentPassword: '', newPassword: '' },
    resolver: zodResolver(
      z.object({
        currentPassword: requiredString(t('form.passwordRequired')),
        newPassword: passwordSchema,
      })
    ),
  });
  const currentPassword = useController({ control, name: 'currentPassword' });
  const newPassword = useController({ control, name: 'newPassword' });

  const {
    data: profile,
    isPending,
    isError,
    error,
  } = useQuery({
    queryKey,
    queryFn: () => server.client.users.getMe(),
    enabled: !!userId,
  });

  useEffect(() => {
    setName(profile?.name ?? '');
    setColor(profile?.color ?? defaultColor);
  }, [profile?.name, profile?.color, defaultColor]);

  const { mutate: save, isPending: isSaving } = useMutation({
    mutationFn: () => server.client.users.updateMe({ name: name.trim(), color }),
    onSuccess: (updated) => {
      queryClient.setQueryData(queryKey, updated);
      if (server.client.account) server.client.account = { ...server.client.account, ...updated };
      toast.success('profileSaved', t('profile.saved'));
    },
    onError: (mutationError) => toast.error('profileSaveFailed', tApiErr(t, mutationError, 'profile.saveFailed')),
  });

  const { mutate: changePassword, isPending: isChangingPassword } = useMutation({
    mutationFn: (values: ChangePasswordRequest) => server.client.users.changePassword(values),
    onSuccess: () => {
      reset();
      toast.success('passwordChanged', t('password.changed'));
    },
    onError: (mutationError) => {
      if (
        mutationError instanceof ApiError &&
        mutationError.responseBody?.message === 'api.usersCurrentPasswordInvalid'
      ) {
        setError('currentPassword', { message: t('api.user.password') }, { shouldFocus: true });
        return;
      }
      toast.error('passwordChangeFailed', tApiErr(t, mutationError, 'password.changeFailed'));
    },
  });

  const submitPassword = formSubmit(handleSubmit, changePassword, isChangingPassword);
  const trimmedName = name.trim();
  const changed = trimmedName !== (profile?.name ?? '') || color !== (profile?.color ?? defaultColor);
  const submitProfile = () => {
    if (changed && !isSaving) save();
  };

  return (
    <>
      <SettingsPanel>
        <SettingsHeading icon={Icon.User} title={t('profile.title')} />
        {!userId || isPending ? (
          <LoadingState label={t('loading')} />
        ) : isError ? (
          <Text.S>{tApiErr(t, error, 'profile.loadFailed')}</Text.S>
        ) : profile ? (
          <>
            <Row>
              <Avatar alt={trimmedName || profile.email} size="md" color={color} />
              <ItemDetails>
                <Text.FormLabel>{t('form.email')}</Text.FormLabel>
                <Text.M selectable>{profile.email}</Text.M>
              </ItemDetails>
            </Row>
            <WrappingGrid>
              <Input
                wrapperStyle={{ flexGrow: 1, flexBasis: 210, minWidth: 0 }}
                label={t('name')}
                placeholder={t('profile.name')}
                value={name}
                onChangeText={setName}
                {...formInputActions(submitProfile)}
              />
              <ColorPicker label={t('profile.color')} closeLabel={t('close')} value={color} onValueChange={setColor} />
            </WrappingGrid>
            <FormActions>
              <Button onPress={submitProfile} disabled={!changed} loading={isSaving}>
                {t('save')}
              </Button>
            </FormActions>
          </>
        ) : (
          <Text.S>{t('profile.loadFailed')}</Text.S>
        )}
      </SettingsPanel>
      {userId && !isPending && !isError && profile && (
        <SettingsPanel>
          <SettingsHeading icon={Icon.EyeOff} title={t('password.change')} />
          <Text.S color={theme.colors.text.secondary}>{t('password.help')}</Text.S>
          <PasswordInput
            label={t('password.current')}
            ref={currentPassword.field.ref}
            value={currentPassword.field.value}
            onChangeText={currentPassword.field.onChange}
            onBlur={currentPassword.field.onBlur}
            error={currentPassword.fieldState.error?.message}
            {...formInputActions(submitPassword, () => setFocus('newPassword'))}
            autoComplete="current-password"
            showPasswordLabel={t('password.show')}
            hidePasswordLabel={t('password.hide')}
          />
          <SetPasswordInput
            label={t('password.new')}
            ref={newPassword.field.ref}
            value={newPassword.field.value}
            onChangeText={newPassword.field.onChange}
            onBlur={newPassword.field.onBlur}
            {...passwordProps}
            error={newPassword.fieldState.error?.message}
            {...formInputActions(submitPassword)}
          />
          <FormActions>
            <Button onPress={submitPassword} loading={isChangingPassword}>
              {t('password.change')}
            </Button>
          </FormActions>
        </SettingsPanel>
      )}
    </>
  );
}
