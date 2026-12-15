import { ActionRow, TitleDetails, WrappingGrid, WrappingRow } from '@/components/layout';
import { FormInput, formInputActions, formSubmit } from '@/components/FormInput';
import { BaseLayout } from '@/components/base-layout';
import { ServerLogo } from '@/components/general/server-logo';
import { ServerName, SetDefaultServerButton } from '@/components/server-default';
import { ConfirmModal } from '@/components/modals/Confirm.modal';
import { EmailPasswordFields } from '@/components/onboarding/auth-form';
import { ConnectionStatus, getConnectionStatus, ServerType } from '@/api/_client';
import { useValidators } from '@/hooks/useValidators';
import { useServerContext } from '@/providers/ServerProvider';
import { toast } from '@repo/shared/native/toast';
import { yupResolver } from '@hookform/resolvers/yup';
import { router } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { tApiErr } from '@/i18n/translate';
import { useForm } from 'react-hook-form';
import styled from 'styled-components/native';
import { Badge, Button, Text, outlineOffset, theme, useModal } from '@repo/shared/native';
import { Platform } from 'react-native';
import * as yup from 'yup';

type CoreNasForm = {
  serverUrl: string;
  email: string;
  password: string;
};

const AddPanel = styled.View`
  padding: ${theme.spacing[400]};
  border: ${theme.borderWeight[50]} dashed ${theme.colors.neutral.base};
  border-radius: ${theme.radius[200]};
`;

const ProviderCard = styled.Pressable<{ $focused: boolean }>`
  margin-top: ${theme.spacing[400]};
  flex-direction: row;
  gap: ${theme.spacing[400]};
  padding: ${theme.spacing[400]};
  border: ${theme.borderWeight[25]} solid
    ${({ $focused }) => ($focused ? theme.colors.primary.default : theme.colors.neutral.base)};
  border-radius: ${theme.radius[300]};
  background-color: ${({ $focused }) => ($focused ? theme.colors.surface.medium : 'transparent')};
  cursor: pointer;
  &:hover {
    background-color: ${theme.colors.surface.medium};
  }
  &:focus-visible {
    outline: 2px solid ${theme.colors.neutral.active};
    ${outlineOffset('2px')}
  }
`;

const ProviderIcon = styled.View`
  margin-top: ${theme.spacing[100]};
`;

const ProviderConfig = styled.View`
  gap: ${theme.spacing[300]};
  margin-top: ${theme.spacing[400]};
`;

const FormActions = styled.View`
  flex-direction: row;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: ${theme.spacing[300]};
  margin-top: ${theme.spacing[200]};
`;

const ExistingHeading = styled(Text.H2)`
  margin-bottom: ${theme.spacing[300]};
`;

const ServerCard = styled.View`
  flex: 1;
  min-width: 240px;
  gap: ${theme.spacing[200]};
  padding: ${theme.spacing[400]};
  border: ${theme.borderWeight[25]} solid ${theme.colors.neutral.base};
  border-radius: ${theme.radius[200]};
`;

const ServerHeading = styled.View`
  flex-direction: row;
  align-items: flex-start;
  gap: ${theme.spacing[200]};
`;

export default function ConnectionsPage() {
  const { t } = useTranslation();
  const { openModal } = useModal();
  const validators = useValidators();
  const { allServers, loginAndSaveServer, removeServer } = useServerContext();
  const [adding, setAdding] = useState(false);
  const [isSavingCoreNas, setIsSavingCoreNas] = useState(false);
  const [busyServerId, setBusyServerId] = useState<string | null>(null);
  const [focused, setFocused] = useState(false);
  const isTv = Platform.isTV;

  const { control, handleSubmit, reset, setFocus } = useForm<CoreNasForm>({
    resolver: yupResolver(
      yup.object({
        serverUrl: validators.serverUrl,
        email: validators.email,
        password: validators.password,
      })
    ),
    defaultValues: {
      serverUrl: '',
      email: '',
      password: '',
    },
  });

  const onConnectCoreNas = async (values: CoreNasForm) => {
    setIsSavingCoreNas(true);
    try {
      const savedServer = await loginAndSaveServer({
        type: ServerType.CORE,
        baseUrl: values.serverUrl,
        email: values.email,
        password: values.password,
      });

      toast.success(
        t('connections.added', {
          provider: t('connections.nas'),
          name: savedServer.label,
        })
      );
      reset();
      setAdding(false);
      if (isTv) router.replace('/gallery');
    } catch (error) {
      toast.error(tApiErr(t, error, 'connections.failed'));
    } finally {
      setIsSavingCoreNas(false);
    }
  };

  const submit = formSubmit(handleSubmit, onConnectCoreNas, isSavingCoreNas);

  const onRemoveCoreServer = async (serverId: string) => {
    setBusyServerId(serverId);
    try {
      if (await removeServer(serverId)) toast.success(t('connections.removed'));
    } catch {
      toast.error(t('connections.removeFailed'));
    } finally {
      setBusyServerId(null);
    }
  };

  const confirmRemoveCoreServer = (serverId: string, serverLabel: string) => {
    openModal(
      <ConfirmModal
        title={t('connections.remove')}
        message={t('connections.removeHelp', { name: serverLabel })}
        confirmLabel={t('remove')}
        destructive
        onConfirm={() => onRemoveCoreServer(serverId)}
      />
    );
  };

  return (
    <BaseLayout refresh={{ page: 'connections' }} header={<Text.H1>{t('nav.connections')}</Text.H1>}>
      <AddPanel>
        <Text.H2>{t('connections.add')}</Text.H2>
        {adding ? (
          <ProviderConfig>
            <FormInput
              control={control}
              name="serverUrl"
              label={t('form.url')}
              placeholder={t('form.urlHint')}
              autoFocus={isTv}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
              {...formInputActions(submit, () => setFocus('email'))}
            />
            <EmailPasswordFields control={control} submit={submit} focusPassword={() => setFocus('password')} />
            <FormActions>
              <Button variant="secondary" onPress={() => setAdding(false)}>
                {t('cancel')}
              </Button>
              <Button onPress={submit} loading={isSavingCoreNas}>
                {t('connections.addNas')}
              </Button>
            </FormActions>
          </ProviderConfig>
        ) : (
          <ProviderCard
            onPress={() => setAdding(true)}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            $focused={focused}
            accessibilityRole="button"
            focusable
            hasTVPreferredFocus={isTv}
          >
            <ProviderIcon>
              <ServerLogo size={30} />
            </ProviderIcon>
            <TitleDetails>
              <Text.H3>{t('connections.nas')}</Text.H3>
              <Text.S color={theme.colors.text.secondary}>{t('connections.nasHelp')}</Text.S>
            </TitleDetails>
          </ProviderCard>
        )}
      </AddPanel>
      <ExistingHeading>{t('connections.existing')}</ExistingHeading>
      <WrappingGrid>
        {allServers.map((server) => {
          const connectionStatus = getConnectionStatus(server.client.status, server.client.serverDisabled);
          const signedOut = connectionStatus === ConnectionStatus.SIGNED_OUT;
          return (
            <ServerCard key={server.id}>
              <ServerHeading>
                <WrappingRow style={{ flex: 1, alignSelf: 'center' }}>
                  <ServerName server={server} />
                  <Badge
                    variant={
                      connectionStatus === ConnectionStatus.ONLINE
                        ? 'success'
                        : connectionStatus === ConnectionStatus.SIGNED_OUT
                          ? 'warning'
                          : 'error'
                    }
                  >
                    {t(`connections.status.${connectionStatus}`)}
                  </Badge>
                </WrappingRow>
                <SetDefaultServerButton server={server} />
              </ServerHeading>
              <Text.S color={theme.colors.text.secondary}>{server.baseUrl}</Text.S>
              <ActionRow>
                {!isTv || connectionStatus !== ConnectionStatus.ONLINE ? (
                  <Button
                    variant={signedOut ? undefined : 'secondary'}
                    onPress={() =>
                      router.push({ pathname: '/connections/[serverId]', params: { serverId: server.id } })
                    }
                  >
                    {t(signedOut ? 'connections.login' : 'details')}
                  </Button>
                ) : null}
                <Button
                  variant="destructive"
                  onPress={() => confirmRemoveCoreServer(server.id, server.label)}
                  loading={busyServerId === server.id}
                >
                  {t('remove')}
                </Button>
              </ActionRow>
            </ServerCard>
          );
        })}
      </WrappingGrid>
    </BaseLayout>
  );
}
