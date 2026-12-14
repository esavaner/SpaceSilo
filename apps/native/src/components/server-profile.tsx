import { CompactStack, Panel } from './layout';
import { usePasswordRequirements } from '@/hooks/usePasswordRequirements';
import { tApiErr } from '@/i18n/translate';
import { type ServerConnectionWithClient } from '@/providers/ServerProvider';
import {
  Avatar,
  Button,
  ColorPicker,
  Input,
  LoadingState,
  PasswordInput,
  SetPasswordInput,
  Text,
  theme,
  useThemeColors,
} from '@repo/shared/native';
import { toast } from '@repo/shared/native/toast';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import styled from 'styled-components/native';

const ProfilePreview = styled.View`
  flex-direction: row;
  flex-wrap: wrap;
  align-items: center;
  gap: ${theme.spacing[300]};
`;

const PasswordSection = styled(CompactStack)`
  margin-top: ${theme.spacing[200]};
  padding-top: ${theme.spacing[300]};
  border-top-width: ${theme.borderWeight[25]};
  border-top-color: ${theme.colors.neutral.base};
`;

const Actions = styled.View`
  align-items: flex-start;
  margin-top: ${theme.spacing[200]};
`;

export function ServerProfile({ server }: { server: ServerConnectionWithClient }) {
  const { t } = useTranslation();
  const colors = useThemeColors();
  const queryClient = useQueryClient();
  const userId = server.client.account?.id;
  const queryKey = ['profile', server.id, userId];
  const defaultColor = colors.primary.default;
  const [name, setName] = useState('');
  const [color, setColor] = useState(defaultColor);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');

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
      toast.success(t('connections.details.profile.saved'));
    },
    onError: (mutationError) => toast.error(tApiErr(t, mutationError, 'connections.details.profile.saveFailed')),
  });

  const { mutate: changePassword, isPending: isChangingPassword } = useMutation({
    mutationFn: () => server.client.users.changePassword({ currentPassword, newPassword }),
    onSuccess: () => {
      setCurrentPassword('');
      setNewPassword('');
      toast.success(t('connections.details.profile.password.changed'));
    },
    onError: (mutationError) =>
      toast.error(tApiErr(t, mutationError, 'connections.details.profile.password.changeFailed')),
  });

  const { passwordError, passwordProps } = usePasswordRequirements(newPassword);
  const trimmedName = name.trim();

  return (
    <Panel>
      <Text.H3>{t('connections.details.profile.title')}</Text.H3>
      <Text.S color={theme.colors.text.secondary}>{t('connections.details.profile.description')}</Text.S>
      {!userId || isPending ? (
        <LoadingState label={t('common.status.loading')} />
      ) : isError ? (
        <Text.S>{tApiErr(t, error, 'connections.details.profile.loadFailed')}</Text.S>
      ) : profile ? (
        <>
          <CompactStack>
            <Input label={t('inputs.email')} value={profile.email} editable={false} />
            <Input
              label={t('name')}
              placeholder={t('connections.details.profile.namePlaceholder')}
              value={name}
              onChangeText={setName}
              onSubmitEditing={() => {
                if (trimmedName !== (profile.name ?? '') || color !== (profile.color ?? defaultColor)) save();
              }}
            />
            <ProfilePreview>
              <Avatar alt={trimmedName || profile.email} size="lg" color={color} />
              <ColorPicker
                label={t('connections.details.profile.color')}
                closeLabel={t('close')}
                value={color}
                onValueChange={setColor}
              />
            </ProfilePreview>
            <Actions>
              <Button
                onPress={() => save()}
                loading={isSaving}
                disabled={
                  isSaving || (trimmedName === (profile.name ?? '') && color === (profile.color ?? defaultColor))
                }
              >
                {t('save')}
              </Button>
            </Actions>
          </CompactStack>

          <PasswordSection>
            <Text.H3>{t('changePassword')}</Text.H3>
            <Text.S color={theme.colors.text.secondary}>{t('connections.details.profile.password.description')}</Text.S>
            <PasswordInput
              label={t('connections.details.profile.password.current')}
              value={currentPassword}
              onChangeText={setCurrentPassword}
              autoComplete="current-password"
              showPasswordLabel={t('connections.details.profile.password.show')}
              hidePasswordLabel={t('connections.details.profile.password.hide')}
            />
            <SetPasswordInput
              label={t('connections.details.profile.password.new')}
              value={newPassword}
              onChangeText={setNewPassword}
              {...passwordProps}
              error={newPassword ? passwordError : undefined}
            />
            <Actions>
              <Button
                onPress={() => changePassword()}
                loading={isChangingPassword}
                disabled={isChangingPassword || !currentPassword || !newPassword || !!passwordError}
              >
                {t('changePassword')}
              </Button>
            </Actions>
          </PasswordSection>
        </>
      ) : (
        <Text.S>{t('connections.details.profile.loadFailed')}</Text.S>
      )}
    </Panel>
  );
}
