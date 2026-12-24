import { GalleryScanSummary } from '@/components/gallery/GalleryScanSummary';
import { ServerStorage } from '@/components/server-storage';
import { useFileStorage } from '@/hooks/useFileStorage';
import { CompactStack, FormActions, ItemDetails, SecondaryText, WrappingRow } from '@/components/layout';
import { SettingsContent, SettingsHeading, SettingsPanel } from '@/components/settings-layout';
import { hasServerWideAccess, type GalleryScanRequest } from '@repo/shared/common';
import { Button, Icon, Select, Switch, Tabs, useModal } from '@repo/shared/native';
import { ClientStatus, ConnectionStatus, getConnectionStatus, isServerDisabledError } from '@/api/_client';
import { BaseLayout } from '@/components/base-layout';
import { formSubmit } from '@/components/FormInput';
import { ConfirmModal } from '@/components/modals/Confirm.modal';
import { GalleryTrashRetentionModal } from '@/components/modals/GalleryTrashRetention.modal';
import { CredentialFields } from '@/components/onboarding/auth-form';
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
import { useReconnectServer } from '@/hooks/useReconnectServer';
import { tApiErr, translateDescriptor } from '@/i18n/translate';
import { ServerUsers } from '@/components/server-users';

type LoginForm = { email: string; password: string };
const scanOptions = [
  { value: 'index', label: 'scan.index', request: { mode: 'index', reset: false } },
  {
    value: 'index-and-organize',
    label: 'scan.organize',
    request: { mode: 'index-and-organize', reset: false },
    confirm: 'scan.confirmOrganize',
    help: 'scan.organizeHelp',
  },
  {
    value: 'reset-index',
    label: 'scan.reset',
    request: { mode: 'index', reset: true },
    confirm: 'scan.confirmReset',
    help: 'scan.resetHelp',
  },
  {
    value: 'reset-index-and-organize',
    label: 'scan.rebuild',
    request: { mode: 'index-and-organize', reset: true },
    confirm: 'scan.confirmRebuild',
    help: 'scan.rebuildHelp',
  },
] as const;

export default function ConnectionDetailsPage() {
  const { t } = useTranslation();
  const { openModal } = useModal();
  const validators = useValidators();
  const queryClient = useQueryClient();
  const isFocused = useIsFocused();
  const { serverId } = useLocalSearchParams<{ serverId: string }>();
  const { allServers, loginAndSaveServer } = useServerContext();
  const [selectedScanOption, setSelectedScanOption] = useState('index');
  const [activeTab, setActiveTab] = useState('overview');
  const scan = scanOptions.find(({ value }) => value === selectedScanOption) ?? scanOptions[0];

  const server = allServers.find((item) => item.id === serverId);
  const connectionStatus = server
    ? getConnectionStatus(server.client.status, server.client.serverDisabled)
    : ConnectionStatus.OFFLINE;
  const isOwner = server?.client.account?.role === 'owner';
  const isServerDisabled = !!server?.client.serverDisabled;
  const canQuery = !!server && server.client.status === ClientStatus.LOGGED_IN && (!isServerDisabled || isOwner);
  const canManageUsers = !Platform.isTV && canQuery && hasServerWideAccess(server.client.account?.role);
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
    mutationFn: (request: GalleryScanRequest) => server!.client.gallery.scan(request),
    onSuccess: (result, variables) => {
      queryClient.setQueryData(['server-gallery-scan-status', serverId], result);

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
    if (!('confirm' in scan)) return triggerScan(scan.request);
    openModal(
      <ConfirmModal
        title={t(scan.confirm)}
        message={t(scan.help)}
        confirmLabel={t('continue')}
        destructive
        onConfirm={() => triggerScan(scan.request)}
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
  const signedOut = connectionStatus === ConnectionStatus.SIGNED_OUT;
  const needsLogin = isServerDisabled ? !isOwner : signedOut;
  const help = isServerDisabled
    ? 'connections.disabledHelp'
    : signedOut
      ? 'connections.signedOutHelp'
      : 'connections.offlineHelp';
  const accountPanel = (
    <SettingsPanel key="account">
      <SettingsHeading icon={Icon.User} title={t('account')} />
      {canQuery ? (
        <>
          <SecondaryText>{server.client.account?.email}</SecondaryText>
          <FormActions>
            <Button variant="destructive" onPress={() => logout()} loading={isLoggingOut}>
              {t('connections.logout')}
            </Button>
          </FormActions>
        </>
      ) : (
        <Fragment key={help}>
          <SecondaryText>{t(help)}</SecondaryText>
          {needsLogin && <CredentialFields control={control} submit={submitLogin} setFocus={setFocus} />}
          <FormActions>
            {needsLogin ? (
              <Button onPress={submitLogin} loading={isLoggingIn}>
                {t('connections.login')}
              </Button>
            ) : (
              <Button variant="secondary" onPress={() => retryConnection()} loading={isReconnecting}>
                {t('connections.retry')}
              </Button>
            )}
          </FormActions>
        </Fragment>
      )}
    </SettingsPanel>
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
          accessibilityLabel={t('connections.tabs')}
          items={tabItems}
          value={selectedTab}
          onValueChange={setActiveTab}
        />

        {selectedTab === 'overview' && <ServerStorage server={server} focused={isFocused} files={files} />}

        {selectedTab === 'users' && canManageUsers && <ServerUsers server={server} />}

        {selectedTab === 'account' && (
          <>
            {!Platform.isTV && <ServerProfile server={server} />}
            {!Platform.isTV && <ServerSessions server={server} />}
            {accountPanel}
          </>
        )}

        {canManageServerSettings && (
          <ServerSettings key={server.id} server={server} visible={selectedTab === 'settings'}>
            <FormActions style={{ alignItems: 'flex-end' }}>
              <Select
                containerStyle={{ flexGrow: 1, flexBasis: 240, minWidth: 0 }}
                label={t('scan.mode')}
                options={scanOptions.map(({ value, label }) => ({ value, label: t(label) }))}
                value={scan.value}
                onValueChange={setSelectedScanOption}
                closeLabel={t('close')}
              />
              <Button
                style={{ alignSelf: 'flex-end' }}
                onPress={confirmSelectedScan}
                loading={isScanning}
                disabled={isScanRunning}
                variant={'confirm' in scan ? 'destructive' : undefined}
              >
                {t('scan.start')}
              </Button>
            </FormActions>
            {scanStatus && <GalleryScanSummary key={String(scanStatus.startedAt)} scan={scanStatus} />}
          </ServerSettings>
        )}
        {(selectedTab === 'overview' || selectedTab === 'settings') && (
          <SettingsPanel>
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
          </SettingsPanel>
        )}
        {selectedTab === 'settings' && canManageServerSettings && (
          <SettingsPanel>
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
          </SettingsPanel>
        )}
      </SettingsContent>
    </BaseLayout>
  );
}
