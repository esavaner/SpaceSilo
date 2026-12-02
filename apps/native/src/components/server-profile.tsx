import { tApiErr } from '@/i18n/translate';
import { type ServerConnectionWithClient } from '@/providers/ServerProvider';
import {
  Avatar,
  Button,
  Input,
  PasswordInput,
  SetPasswordInput,
  Text,
  defaultPasswordRequirements,
  theme,
  useThemeColors,
} from '@repo/shared/native';
import { toast } from '@repo/shared/native/toast';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import ColorPicker, { HueSlider, Panel1, Preview } from 'reanimated-color-picker';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import styled from 'styled-components/native';

const Panel = styled.View`
  gap: ${theme.spacing[200]};
  padding: ${theme.spacing[400]};
  border: ${theme.borderWeight[25]} solid ${theme.colors.border.default};
  border-radius: ${theme.radius[200]};
`;

const ProfilePreview = styled.View`
  align-items: center;
`;

const PickerContainer = styled.View`
  width: 100%;
  max-width: 300px;
  align-self: center;
  gap: ${theme.spacing[100]};
`;

const PickerRow = styled.View`
  flex-direction: row;
  gap: ${theme.spacing[200]};
`;

const Section = styled.View`
  gap: ${theme.spacing[200]};
`;

const PasswordSection = styled(Section)`
  margin-top: ${theme.spacing[200]};
  padding-top: ${theme.spacing[300]};
  border-top-width: ${theme.borderWeight[25]};
  border-top-color: ${theme.colors.border.default};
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
    refetch,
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

  const passwordRequirements = useMemo(
    () =>
      defaultPasswordRequirements.map((requirement) => {
        const label = t(`connections.details.profile.password.requirements.${requirement.id}`);
        return { ...requirement, label, errorMessage: label };
      }),
    [t]
  );
  const passwordError = passwordRequirements.find((requirement) => !requirement.validate(newPassword))?.errorMessage;
  const trimmedName = name.trim();

  return (
    <Panel>
      <Text.H3>{t('connections.details.profile.title')}</Text.H3>
      <Text.S color={theme.colors.text.secondary}>{t('connections.details.profile.description')}</Text.S>
      {!userId || isPending ? (
        <Text.S>{t('common.status.loading')}</Text.S>
      ) : isError ? (
        <>
          <Text.S>{tApiErr(t, error, 'connections.details.profile.loadFailed')}</Text.S>
          <Actions>
            <Button variant="secondary" onPress={() => void refetch()}>
              {t('connections.details.profile.retry')}
            </Button>
          </Actions>
        </>
      ) : profile ? (
        <>
          <Section>
            <Input label={t('inputs.email')} value={profile.email} editable={false} />
            <Input
              label={t('connections.details.profile.name')}
              placeholder={t('connections.details.profile.namePlaceholder')}
              value={name}
              onChangeText={setName}
              onSubmitEditing={() => {
                if (trimmedName !== (profile.name ?? '') || color !== (profile.color ?? defaultColor)) save();
              }}
            />
            <ProfilePreview>
              <Avatar alt={trimmedName || profile.email} size="lg" color={color} />
            </ProfilePreview>
            <PickerContainer>
              <Text.FormLabel>{t('connections.details.profile.color')}</Text.FormLabel>
              <ColorPicker value={color} style={{ width: '100%', gap: 10 }} onComplete={(value) => setColor(value.hex)}>
                <Preview />
                <PickerRow>
                  <Panel1 style={{ flex: 1 }} />
                  <HueSlider vertical />
                </PickerRow>
              </ColorPicker>
            </PickerContainer>
            <Actions>
              <Button
                onPress={() => save()}
                loading={isSaving}
                disabled={
                  isSaving || (trimmedName === (profile.name ?? '') && color === (profile.color ?? defaultColor))
                }
              >
                {t('common.actions.save')}
              </Button>
            </Actions>
          </Section>

          <PasswordSection>
            <Text.H3>{t('connections.details.profile.password.title')}</Text.H3>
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
              requirements={passwordRequirements}
              requirementsLabel={t('connections.details.profile.password.requirementsLabel')}
              error={newPassword ? passwordError : undefined}
              showPasswordLabel={t('connections.details.profile.password.show')}
              hidePasswordLabel={t('connections.details.profile.password.hide')}
            />
            <Actions>
              <Button
                onPress={() => changePassword()}
                loading={isChangingPassword}
                disabled={isChangingPassword || !currentPassword || !newPassword || !!passwordError}
              >
                {t('connections.details.profile.password.action')}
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
