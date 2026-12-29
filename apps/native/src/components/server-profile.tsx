import { passwordLabels } from '@/i18n/control-labels';
import { FormActions, ItemDetails, Row, SecondaryText, WrappingGrid } from './layout';
import { SettingsHeading, SettingsPanel } from './settings-layout';
import { FormInput, formInputActions, formSubmit } from './FormInput';
import { requiredString, type ChangePasswordRequest } from '@repo/shared/common';
import { ApiError } from '@/api/_client';
import { zodResolver } from '@hookform/resolvers/zod';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { usePasswordRequirements } from '@/hooks/usePasswordRequirements';
import { tApiErr } from '@/i18n/translate';
import { type ServerConnectionWithClient } from '@/providers/ServerProvider';
import {
  Avatar,
  Button,
  ColorPicker,
  Icon,
  ErrorMessage,
  Input,
  InputInfo,
  LoadingState,
  PasswordInput,
  SetPasswordInput,
  Text,
  randomHexColor,
} from '@repo/shared/native';
import { toast } from '@/lib/toast';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

export function ServerProfile({ server }: { server: ServerConnectionWithClient }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const userId = server.client.account?.id;
  const queryKey = ['profile', server.id, userId];
  const [defaultColor] = useState(randomHexColor);
  const [noChanges, setNoChanges] = useState(false);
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
    setNoChanges(!changed);
    if (changed && !isSaving) save();
  };

  return (
    <>
      <SettingsPanel>
        <SettingsHeading icon={Icon.User} title={t('profile.title')} />
        {!userId || isPending ? (
          <LoadingState label={t('loading')} />
        ) : isError ? (
          <ErrorMessage>{tApiErr(t, error, 'profile.loadFailed')}</ErrorMessage>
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
                disabled={isSaving}
                placeholder={t('profile.name')}
                value={name}
                onChangeText={setName}
                {...formInputActions(submitProfile)}
              />
              <ColorPicker
                label={t('profile.color')}
                closeLabel={t('close')}
                randomizeLabel={t('randomizeColor')}
                value={color}
                onValueChange={setColor}
                disabled={isSaving}
              />
            </WrappingGrid>
            {noChanges && !changed && <InputInfo error>{t('form.noChanges')}</InputInfo>}
            <FormActions>
              <Button onPress={submitProfile} loading={isSaving}>
                {t('save')}
              </Button>
            </FormActions>
          </>
        ) : (
          <ErrorMessage>{t('profile.loadFailed')}</ErrorMessage>
        )}
      </SettingsPanel>
      {userId && !isPending && !isError && profile && (
        <SettingsPanel>
          <SettingsHeading icon={Icon.EyeOff} title={t('password.change')} />
          <SecondaryText>{t('password.help')}</SecondaryText>
          <FormInput
            required
            disabled={isChangingPassword}
            as={PasswordInput}
            control={control}
            name="currentPassword"
            label={t('password.current')}
            {...formInputActions(submitPassword, () => setFocus('newPassword'))}
            autoComplete="current-password"
            {...passwordLabels(t)}
          />
          <FormInput
            required
            disabled={isChangingPassword}
            as={SetPasswordInput}
            control={control}
            name="newPassword"
            label={t('password.new')}
            {...passwordProps}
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
