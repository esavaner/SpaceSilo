import { BaseLayout } from '@/components/base-layout';
import { ServerLogo } from '@/components/general/server-logo';
import { ConnectionStatus, getConnectionStatus, ServerType } from '@/api/_client';
import { useValidators } from '@/hooks/useValidators';
import { useServerContext } from '@/providers/ServerProvider';
import { toast } from '@repo/shared/native/toast';
import { yupResolver } from '@hookform/resolvers/yup';
import { router } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { tApiErr } from '@/i18n/translate';
import { Controller, useForm } from 'react-hook-form';
import styled from 'styled-components/native';
import { Button, EmptyState, Input, Text, outlineOffset, theme } from '@repo/shared/native';
import { Platform } from 'react-native';
import * as yup from 'yup';

const providerMeta = {
  coreNas: {
    titleKey: 'connections.providers.coreNas.title',
    descriptionKey: 'connections.providers.coreNas.desc',
    icon: <ServerLogo.Core size={30} />,
  },
  googleDrive: {
    titleKey: 'connections.providers.googleDrive.title',
    descriptionKey: 'connections.providers.googleDrive.desc',
    icon: <ServerLogo.GoogleDrive size={30} />,
  },
  dropbox: {
    titleKey: 'connections.providers.dropbox.title',
    descriptionKey: 'connections.providers.dropbox.desc',
    icon: <ServerLogo.Dropbox size={30} />,
  },
} as const;

type Provider = keyof typeof providerMeta;
type CoreNasForm = {
  displayName: string;
  serverUrl: string;
  email: string;
  password: string;
};

const AddPanel = styled.View`
  padding: ${theme.spacing[400]};
  border: ${theme.borderWeight[50]} dashed ${theme.colors.border.default};
  border-radius: ${theme.radius[200]};
`;

const PanelContent = styled.View`
  gap: ${theme.spacing[100]};
`;

const ProvidersGrid = styled.View`
  flex-direction: row;
  flex-wrap: wrap;
  gap: ${theme.spacing[300]};
  margin-top: ${theme.spacing[400]};
`;

const ProviderCard = styled.Pressable<{ $focused: boolean }>`
  flex: 1;
  min-width: 240px;
  flex-direction: row;
  gap: ${theme.spacing[400]};
  padding: ${theme.spacing[400]};
  border: ${theme.borderWeight[25]} solid
    ${({ $focused }) => ($focused ? theme.colors.border.primary.default : theme.colors.border.default)};
  border-radius: ${theme.radius[300]};
  background-color: ${({ $focused }) => ($focused ? theme.colors.surface.medium : 'transparent')};
  cursor: pointer;
  &:hover {
    background-color: ${theme.colors.surface.medium};
  }
  &:focus-visible {
    outline: 2px solid ${theme.colors.border.input.active};
    ${outlineOffset('2px')}
  }
`;

const ProviderIcon = styled.View`
  margin-top: ${theme.spacing[100]};
`;

const ProviderDetails = styled.View`
  flex: 1;
  gap: ${theme.spacing[50]};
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

const ExistingGrid = styled.View`
  flex-direction: row;
  flex-wrap: wrap;
  gap: ${theme.spacing[300]};
`;

const NoConnections = styled(EmptyState)`
  margin-top: ${theme.spacing[800]};
`;

const ServerCard = styled.View`
  flex: 1;
  min-width: 240px;
  gap: ${theme.spacing[200]};
  padding: ${theme.spacing[400]};
  border: ${theme.borderWeight[25]} solid ${theme.colors.border.default};
  border-radius: ${theme.radius[200]};
`;

const ServerHeading = styled.View`
  flex-direction: row;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: ${theme.spacing[200]};
`;

const ServerTitle = styled(Text.H3)`
  flex: 1;
`;

const StatusBadge = styled.View<{ $status: ConnectionStatus }>`
  padding: ${theme.spacing[50]} ${theme.spacing[300]};
  border-radius: ${theme.radius.full};
  background-color: ${({ $status }) =>
    $status === ConnectionStatus.ONLINE
      ? theme.colors.success.default
      : $status === ConnectionStatus.SIGNED_OUT
        ? theme.colors.warning.default
        : theme.colors.error.default};
`;

const StatusLabel = styled(Text.Caption)<{ $status: ConnectionStatus }>`
  color: ${({ $status }) =>
    $status === ConnectionStatus.ONLINE
      ? theme.colors.text.successDarker
      : $status === ConnectionStatus.SIGNED_OUT
        ? theme.colors.text.warningDarker
        : theme.colors.text.dangerDarker};
`;

const ServerActions = styled.View`
  flex-direction: row;
  flex-wrap: wrap;
  gap: ${theme.spacing[200]};
`;

export default function ConnectionsPage() {
  const { t } = useTranslation();
  const validators = useValidators();
  const { allServers, loginAndSaveServer, removeServer } = useServerContext();
  const [selectedProvider, setSelectedProvider] = useState<Provider | null>(null);
  const [isSavingCoreNas, setIsSavingCoreNas] = useState(false);
  const [busyServerId, setBusyServerId] = useState<string | null>(null);
  const [focusedProvider, setFocusedProvider] = useState<Provider | null>(null);
  const isTv = Platform.isTV;
  const providerEntries: Provider[] = isTv ? ['coreNas'] : ['coreNas', 'googleDrive', 'dropbox'];

  const {
    control,
    handleSubmit,
    reset,
    formState: { errors },
  } = useForm<CoreNasForm>({
    resolver: yupResolver(
      yup.object({
        displayName: validators.displayName,
        serverUrl: validators.serverUrl,
        email: validators.email,
        password: validators.password,
      })
    ),
    defaultValues: {
      displayName: '',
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
        label: values.displayName,
      });

      toast.success(
        t('connections.messages.connected', {
          provider: t('connections.providers.coreNas.title'),
          name: savedServer.label,
        })
      );
      reset();
      setSelectedProvider(null);
      if (isTv) router.replace('/gallery');
    } catch (error) {
      toast.error(tApiErr(t, error, 'connections.messages.failed'));
    } finally {
      setIsSavingCoreNas(false);
    }
  };

  const onRemoveCoreServer = async (serverId: string) => {
    setBusyServerId(serverId);
    try {
      if (await removeServer(serverId)) toast.info(t('connections.messages.removed'));
    } catch {
      toast.error(t('connections.messages.removeFailed'));
    } finally {
      setBusyServerId(null);
    }
  };

  const providerConfig = selectedProvider ? (
    selectedProvider === 'coreNas' ? (
      <ProviderConfig>
        <Controller
          control={control}
          name="displayName"
          render={({ field }) => (
            <Input
              label={t('inputs.displayName')}
              placeholder={t('placeholders.displayName')}
              autoFocus={isTv}
              value={field.value}
              onBlur={field.onBlur}
              onChangeText={field.onChange}
              error={errors.displayName?.message}
            />
          )}
        />
        <Controller
          control={control}
          name="serverUrl"
          render={({ field }) => (
            <Input
              label={t('inputs.serverUrl')}
              placeholder={t('placeholders.serverUrl')}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
              value={field.value}
              onBlur={field.onBlur}
              onChangeText={field.onChange}
              error={errors.serverUrl?.message}
            />
          )}
        />
        <Controller
          control={control}
          name="email"
          render={({ field }) => (
            <Input
              label={t('inputs.email')}
              placeholder={t('placeholders.email')}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="email-address"
              value={field.value}
              onBlur={field.onBlur}
              onChangeText={field.onChange}
              error={errors.email?.message}
            />
          )}
        />
        <Controller
          control={control}
          name="password"
          render={({ field }) => (
            <Input
              label={t('inputs.password')}
              placeholder={t('placeholders.password')}
              secureTextEntry
              value={field.value}
              onBlur={field.onBlur}
              onChangeText={field.onChange}
              error={errors.password?.message}
            />
          )}
        />
        <FormActions>
          <Button variant="secondary" onPress={() => setSelectedProvider(null)}>
            {t('connections.actions.chooseOther')}
          </Button>
          <Button onPress={handleSubmit(onConnectCoreNas)} loading={isSavingCoreNas}>
            {t('connections.actions.addCoreNas')}
          </Button>
        </FormActions>
      </ProviderConfig>
    ) : (
      <ProviderConfig>
        <Text.S color={theme.colors.text.secondary}>
          {t('connections.oauth', {
            provider: t(providerMeta[selectedProvider].titleKey),
          })}
        </Text.S>
        <Button onPress={() => null}>
          {t('connections.actions.connectWith', {
            provider: t(providerMeta[selectedProvider].titleKey),
          })}
        </Button>
      </ProviderConfig>
    )
  ) : null;

  return (
    <BaseLayout header={<Text.H1>{t('connections.title')}</Text.H1>}>
      <AddPanel>
        <PanelContent>
          <Text.H2>{t('connections.add')}</Text.H2>
          <Text.S color={theme.colors.text.secondary}>
            {selectedProvider
              ? t('connections.setup', {
                  provider: t(providerMeta[selectedProvider].titleKey),
                })
              : t('connections.select')}
          </Text.S>
        </PanelContent>

        {!selectedProvider ? (
          <ProvidersGrid>
            {providerEntries.map((provider) => (
              <ProviderCard
                key={provider}
                onPress={() => setSelectedProvider(provider)}
                onFocus={() => setFocusedProvider(provider)}
                onBlur={() => setFocusedProvider(null)}
                $focused={focusedProvider === provider}
                accessibilityRole="button"
                focusable
                hasTVPreferredFocus={isTv && provider === 'coreNas'}
              >
                <ProviderIcon>{providerMeta[provider].icon}</ProviderIcon>
                <ProviderDetails>
                  <Text.H3>{t(providerMeta[provider].titleKey)}</Text.H3>
                  <Text.S color={theme.colors.text.secondary}>{t(providerMeta[provider].descriptionKey)}</Text.S>
                </ProviderDetails>
              </ProviderCard>
            ))}
          </ProvidersGrid>
        ) : (
          providerConfig
        )}
      </AddPanel>
      <ExistingHeading>{t('connections.existing')}</ExistingHeading>
      {allServers.length === 0 ? (
        <NoConnections
          bordered={false}
          description={
            <Text.S center color={theme.colors.text.secondary}>
              {t('connections.messages.none')}
            </Text.S>
          }
        />
      ) : (
        <ExistingGrid>
          {allServers.map((server) => {
            const connectionStatus = getConnectionStatus(server.client.status, server.client.serverDisabled);
            const signedOut = connectionStatus === ConnectionStatus.SIGNED_OUT;
            return (
              <ServerCard key={server.id}>
                <ServerHeading>
                  <ServerTitle>{server.label}</ServerTitle>
                  <StatusBadge $status={connectionStatus}>
                    <StatusLabel $status={connectionStatus}>{t(`connections.status.${connectionStatus}`)}</StatusLabel>
                  </StatusBadge>
                </ServerHeading>
                <Text.S color={theme.colors.text.secondary}>{server.baseUrl}</Text.S>
                <ServerActions>
                  {!isTv || connectionStatus !== ConnectionStatus.ONLINE ? (
                    <Button
                      variant={signedOut ? undefined : 'secondary'}
                      onPress={() =>
                        router.push({ pathname: '/connections/[serverId]', params: { serverId: server.id } })
                      }
                    >
                      {t(signedOut ? 'connections.actions.relogin' : 'common.actions.details')}
                    </Button>
                  ) : null}
                  <Button
                    variant="destructive"
                    onPress={() => onRemoveCoreServer(server.id)}
                    loading={busyServerId === server.id}
                  >
                    {t('connections.actions.remove')}
                  </Button>
                </ServerActions>
              </ServerCard>
            );
          })}
        </ExistingGrid>
      )}
    </BaseLayout>
  );
}
