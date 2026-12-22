import { GalleryScanSummary } from '@/components/gallery/GalleryScanSummary';
import { ServerStorage } from '@/components/server-storage';
import { useFileStorage } from '@/hooks/useFileStorage';
import { CompactStack, ItemDetails, SecondaryText, Section, WrappingRow } from '@/components/layout';
import { SettingsContent, SettingsHeading, SettingsSections } from '@/components/settings-layout';
import type { GalleryScanMode, GalleryScanResponse } from '@repo/shared/common';
import { Button, Icon, Select, Switch, Tabs, Text, theme, useModal } from '@repo/shared/native';
import { ClientStatus, ConnectionStatus, getConnectionStatus, isServerDisabledError } from '@/api/_client';
import { BaseLayout } from '@/components/base-layout';
import { formSubmit } from '@/components/FormInput';
import { ConfirmModal } from '@/components/modals/Confirm.modal';
import { GalleryTrashRetentionModal } from '@/components/modals/GalleryTrashRetention.modal';
import { EmailPasswordFields } from '@/components/onboarding/auth-form';
import { ServerProfile } from '@/components/server-profile';
import { ServerSessions } from '@/components/server-sessions';
import { ServerSettings } from '@/components/server-settings';
import { ServerSummary } from '@/components/server-default';
import { useValidators } from '@/hooks/useValidators';
import { toast } from '@/lib/toast';
import { useServerContext } from '@/providers/ServerProvider';
import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { router, useIsFocused, useLocalSearchParams } from 'expo-router';
import { Platform } from 'react-native';
import { Fragment, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useForm } from 'react-hook-form';
import styled from 'styled-components/native';
import { useReconnectServer } from '@/hooks/useReconnectServer';
import { tApiErr, translateDescriptor } from '@/i18n/translate';
import { ServerUsers } from '@/components/server-users';

type LoginForm = { email: string; password: string };
type GalleryScanOption = 'index' | 'index-and-organize' | 'reset-index' | 'reset-index-and-organize';

const scanRequestByOption: Record<GalleryScanOption, { mode: GalleryScanMode; reset: boolean }> = {
  index: { mode: 'index', reset: false },
  'index-and-organize': { mode: 'index-and-organize', reset: false },
  'reset-index': { mode: 'index', reset: true },
  'reset-index-and-organize': { mode: 'index-and-organize', reset: true },
};

const ActionButtons = styled.View`
  align-items: flex-start;
  gap: ${theme.spacing[200]};
  margin-top: ${theme.spacing[200]};
`;

export default function ConnectionDetailsPage() {
  const { t } = useTranslation();
  const { openModal } = useModal();
  const validators = useValidators();
  const queryClient = useQueryClient();
  const isFocused = useIsFocused();
  const { serverId } = useLocalSearchParams<{ serverId: string }>();
  const { allServers, loginAndSaveServer } = useServerContext();
  const [selectedScanOption, setSelectedScanOption] = useState<GalleryScanOption>('index');
  const [activeTab, setActiveTab] = useState('overview');
  const selectedScanRequest = scanRequestByOption[selectedScanOption];

  const server = allServers.find((item) => item.id === serverId);
  const connectionStatus = server
    ? getConnectionStatus(server.client.status, server.client.serverDisabled)
    : ConnectionStatus.OFFLINE;
  const isOwner = server?.client.account?.role === 'owner';
  const isServerDisabled = !!server?.client.serverDisabled;
  const canQuery = !!server && server.client.status === ClientStatus.LOGGED_IN && (!isServerDisabled || isOwner);
  const canManageUsers = !Platform.isTV && canQuery && ['admin', 'owner'].includes(server?.client.account?.role ?? '');
  const canManageServerSettings = !Platform.isTV && canQuery && isOwner;
  const tabItems = [
    { label: t('connections.overview'), value: 'overview' },
    ...(canManageUsers ? [{ label: t('users.title'), value: 'users' }] : []),
    { label: t('account'), value: 'account' },
    ...(canManageServerSettings ? [{ label: t('nav.settings'), value: 'settings' }] : []),
  ];
  const selectedTab = tabItems.some((item) => item.value === activeTab) ? activeTab : 'overview';
  const overview = canQuery && isFocused && selectedTab === 'overview';
  const files = useFileStorage(server, overview);

  const { control, handleSubmit, reset, setFocus } = useForm<LoginForm>({
    resolver: zodResolver(validators.credentials),
    defaultValues: { email: server?.client.account?.email ?? '', password: '' },
  });

  const { data: serverState, isPending: isServerStatePending } = useQuery({
    queryKey: ['server-state', serverId],
    queryFn: () => server!.client.serverState.get(),
    enabled: canManageServerSettings && isFocused && activeTab === 'settings',
  });

  const availabilityDisabled = serverState?.disabled ?? server?.client.serverDisabled ?? false;
  const { data: retention, isError: retentionFailed } = useQuery({
    queryKey: ['trash-retention', serverId],
    queryFn: () => server!.client.trash.retention(),
    enabled: canQuery && isFocused && (selectedTab === 'overview' || selectedTab === 'settings'),
  });

  const { mutate: updateServerState, isPending: isUpdatingServerState } = useMutation({
    mutationFn: (disabled: boolean) => server!.client.serverState.update({ disabled }),
    onSuccess: (state) => {
      queryClient.setQueryData(['server-state', serverId], state);
      toast.success('availabilityChanged', t(state.disabled ? 'availability.disabled' : 'availability.enabled'));
    },
    onError: (error) => toast.error('availabilitySaveFailed', tApiErr(t, error, 'availability.saveFailed')),
  });

  const { data: scanStatus, isFetchedAfterMount: checkedScan } = useQuery({
    queryKey: ['server-gallery-scan-status', serverId],
    queryFn: () => server!.client.gallery.getScanStatus(),
    enabled: (query) =>
      canManageServerSettings && isFocused && (activeTab === 'settings' || query.state.data?.status === 'running'),
    refetchInterval: (query) => (isFocused && query.state.data?.status === 'running' ? 2000 : false),
  });

  const isScanRunning = scanStatus?.status === 'running';

  useEffect(() => {
    if (checkedScan && (scanStatus?.status === 'completed' || scanStatus?.status === 'failed')) {
      void queryClient.invalidateQueries({ queryKey: ['notifications', serverId] });
    }
    if (!checkedScan || scanStatus?.status !== 'completed') {
      return;
    }

    void queryClient.invalidateQueries({ queryKey: ['server-gallery-stats', serverId] });
    void queryClient.invalidateQueries({ queryKey: ['server-has-previews', serverId] });
    void queryClient.invalidateQueries({ queryKey: ['gallery'] });
  }, [checkedScan, queryClient, scanStatus?.status, serverId]);

  const { mutate: triggerScan, isPending: isScanning } = useMutation({
    mutationKey: ['server-gallery-scan', serverId],
    mutationFn: ({ mode, reset }: { mode: GalleryScanMode; reset: boolean }) =>
      server!.client.gallery.scan({ mode, reset }),
    onSuccess: (result: GalleryScanResponse, variables) => {
      queryClient.setQueryData<GalleryScanResponse>(['server-gallery-scan-status', serverId], result);

      if (result.status === 'running') {
        toast.info('scanStarted', t(variables.reset ? 'scan.resetStarted' : 'scan.started'));
      } else if (result.status === 'failed') {
        toast.error('serverScan', translateDescriptor(t, result.errorKey, 'scan.error'));
      }

      queryClient.invalidateQueries({ queryKey: ['server-gallery-stats', serverId] });
      queryClient.invalidateQueries({ queryKey: ['server-gallery-scan-status', serverId] });
      queryClient.invalidateQueries({ queryKey: ['gallery'] });
    },
    onError: (error, variables) => {
      toast.error('scanStartFailed', tApiErr(t, error, variables.reset ? 'scan.resetFailed' : 'scan.failed'));
    },
  });

  const { mutate: logout, isPending: isLoggingOut } = useMutation({
    mutationFn: () => server!.client.logout(),
    onSuccess: () => toast.success('signedOut', t('connections.loggedOut')),
    onError: (error) => toast.error('signOutFailed', tApiErr(t, error, 'connections.logoutFailed')),
  });

  const { mutate: retryConnection, isPending: isReconnecting } = useReconnectServer(server);

  const { mutate: login, isPending: isLoggingIn } = useMutation({
    mutationFn: (values: LoginForm) =>
      loginAndSaveServer({
        baseUrl: server!.baseUrl,
        email: values.email,
        password: values.password,
      }),
    onSuccess: (_, values) => {
      reset({ email: values.email, password: '' });
      toast.success('connectionRestored', t('connections.restored'));
    },
    onError: (error) => {
      if (isServerDisabledError(error) && server) server.client.setServerDisabled(true);
      toast.error('signInFailed', tApiErr(t, error, 'connections.loginFailed'));
    },
  });

  const confirmSelectedScan = () => {
    const { mode, reset } = selectedScanRequest;

    if (!reset && mode === 'index') {
      triggerScan({ mode, reset });
      return;
    }

    const title = t(
      reset ? (mode === 'index-and-organize' ? 'scan.confirmRebuild' : 'scan.confirmReset') : 'scan.confirmOrganize'
    );
    const message = t(
      reset ? (mode === 'index-and-organize' ? 'scan.rebuildHelp' : 'scan.resetHelp') : 'scan.organizeHelp'
    );

    openModal(
      <ConfirmModal
        title={title}
        message={message}
        confirmLabel={t('continue')}
        destructive
        onConfirm={() => triggerScan({ mode, reset })}
      />
    );
  };

  const confirmAvailabilityChange = () => {
    const disabled = !availabilityDisabled;
    openModal(
      <ConfirmModal
        title={t(disabled ? 'availability.confirmDisable' : 'availability.confirmEnable')}
        message={t(disabled ? 'availability.disableHelp' : 'availability.enableHelp')}
        confirmLabel={t(disabled ? 'availability.disable' : 'availability.enable')}
        destructive={disabled}
        onConfirm={() => updateServerState(disabled)}
      />
    );
  };

  const back = { label: t('nav.backToConnections'), onPress: () => router.replace('/connections') };
  if (!server) {
    return (
      <BaseLayout title={t('nav.connection')} back={back}>
        <SecondaryText>{t('connections.notFound')}</SecondaryText>
      </BaseLayout>
    );
  }

  const submitLogin = formSubmit(handleSubmit, login, isLoggingIn);
  const loginForm = (
    <Fragment key="login">
      <EmailPasswordFields control={control} submit={submitLogin} focusPassword={() => setFocus('password')} />
      <ActionButtons>
        <Button onPress={submitLogin} loading={isLoggingIn}>
          {t('connections.login')}
        </Button>
      </ActionButtons>
    </Fragment>
  );
  const accountPanel = (
    <Section key="account">
      <SettingsHeading icon={Icon.User} title={t('account')} />
      {server.client.status === ClientStatus.LOGGED_IN && (!isServerDisabled || isOwner) ? (
        <ActionButtons>
          <Button variant="destructive" onPress={() => logout()} loading={isLoggingOut}>
            {t('connections.logout')}
          </Button>
        </ActionButtons>
      ) : isServerDisabled ? (
        <Fragment key="disabled">
          <Text.S color={theme.colors.text.secondary}>{t('connections.disabledHelp')}</Text.S>
          {isOwner ? (
            <ActionButtons>
              <Button variant="secondary" onPress={() => retryConnection()} loading={isReconnecting}>
                {t('connections.retry')}
              </Button>
            </ActionButtons>
          ) : (
            loginForm
          )}
        </Fragment>
      ) : connectionStatus === ConnectionStatus.SIGNED_OUT ? (
        <Fragment key="signed-out">
          <Text.S color={theme.colors.text.secondary}>{t('connections.signedOutHelp')}</Text.S>
          {loginForm}
        </Fragment>
      ) : (
        <Fragment key="offline">
          <Text.S color={theme.colors.text.secondary}>{t('connections.offlineHelp')}</Text.S>
          <ActionButtons>
            <Button variant="secondary" onPress={() => retryConnection()} loading={isReconnecting}>
              {t('connections.retry')}
            </Button>
          </ActionButtons>
        </Fragment>
      )}
    </Section>
  );
  const summary = (
    <WrappingRow key="summary">
      <ServerSummary server={server} status={connectionStatus} heading />
    </WrappingRow>
  );

  if (!canQuery) {
    return (
      <BaseLayout title={t('nav.connection')} back={back}>
        <SettingsContent>
          {summary}
          {accountPanel}
        </SettingsContent>
      </BaseLayout>
    );
  }

  return (
    <BaseLayout
      title={t('nav.connection')}
      back={back}
      refresh={{ page: 'server', serverId, refreshFileStorage: overview ? files.calculate : undefined }}
      refreshing={overview && files.measuring}
    >
      <SettingsContent>
        {summary}
        <Tabs
          style={{ borderWidth: 0 }}
          accessibilityLabel={t('connections.tabs')}
          items={tabItems}
          value={selectedTab}
          onValueChange={setActiveTab}
        />

        {selectedTab === 'overview' && <ServerStorage server={server} focused={isFocused} files={files} />}

        {selectedTab === 'users' && canManageUsers && <ServerUsers server={server} />}

        {selectedTab === 'account' && (
          <SettingsSections>
            {!Platform.isTV && <ServerProfile server={server} />}
            {!Platform.isTV && <ServerSessions server={server} />}
            {accountPanel}
          </SettingsSections>
        )}

        {canManageServerSettings && (
          <ServerSettings key={server.id} server={server} visible={selectedTab === 'settings'}>
            <WrappingRow>
              <ItemDetails>
                <Select
                  label={t('scan.mode')}
                  options={[
                    { label: t('scan.index'), value: 'index' },
                    {
                      label: t('scan.organize'),
                      value: 'index-and-organize',
                    },
                    { label: t('scan.reset'), value: 'reset-index' },
                    {
                      label: t('scan.rebuild'),
                      value: 'reset-index-and-organize',
                    },
                  ]}
                  value={selectedScanOption}
                  onValueChange={(value) => setSelectedScanOption(value as GalleryScanOption)}
                  closeLabel={t('close')}
                />
              </ItemDetails>
              <Button
                style={{ alignSelf: 'flex-end' }}
                onPress={confirmSelectedScan}
                loading={isScanning}
                disabled={isScanRunning}
                variant={
                  selectedScanRequest.reset || selectedScanRequest.mode === 'index-and-organize'
                    ? 'destructive'
                    : undefined
                }
              >
                {t('scan.start')}
              </Button>
            </WrappingRow>
            {scanStatus && <GalleryScanSummary key={String(scanStatus.startedAt)} scan={scanStatus} />}
          </ServerSettings>
        )}
        {(selectedTab === 'overview' || selectedTab === 'settings') && (
          <Section>
            <SettingsHeading icon={Icon.Trash} title={t('trashExpiry.title')} />
            <WrappingRow>
              <ItemDetails>
                <SecondaryText>
                  {retentionFailed
                    ? t('limits.loadFailed')
                    : !retention
                      ? t('loading')
                      : retention.days
                        ? t('trashExpiry.summary', { count: retention.days })
                        : t('trashExpiry.off')}
                </SecondaryText>
              </ItemDetails>
              {canManageServerSettings && selectedTab === 'settings' && retention && !retentionFailed && (
                <Button
                  variant="secondary"
                  onPress={() => openModal(<GalleryTrashRetentionModal current={retention.days} server={server} />)}
                >
                  {t('edit')}
                </Button>
              )}
            </WrappingRow>
          </Section>
        )}
        {selectedTab === 'settings' && canManageServerSettings && (
          <Section>
            <SettingsHeading icon={Icon.Users} title={t('availability.title')} />
            <CompactStack>
              <Switch
                reverse
                label={t('availability.access')}
                checked={!availabilityDisabled}
                disabled={isServerStatePending || isUpdatingServerState}
                onValueChange={confirmAvailabilityChange}
              />
              <SecondaryText>{t(availabilityDisabled ? 'availability.isDisabled' : 'availability.help')}</SecondaryText>
            </CompactStack>
          </Section>
        )}
      </SettingsContent>
    </BaseLayout>
  );
}
