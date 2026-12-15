import { CompactStack, Panel, SecondaryText, WrappingGrid } from '@/components/layout';
import { type GalleryScanMode, type GalleryScanResponse, type GalleryStatsResponse } from '@repo/shared/common';
import { Badge, Button, LoadingState, Select, Tabs, Text, theme, useModal } from '@repo/shared/native';
import { ApiError, ClientStatus, ConnectionStatus, getConnectionStatus, isServerDisabledError } from '@/api/_client';
import { BaseLayout } from '@/components/base-layout';
import { ConfirmModal } from '@/components/modals/Confirm.modal';
import { EmailPasswordFields } from '@/components/onboarding/auth-form';
import { ServerProfile } from '@/components/server-profile';
import { ServerSessions } from '@/components/server-sessions';
import { ServerSettings } from '@/components/server-settings';
import { serverIcons } from '@/constants/server-icons';
import { useValidators } from '@/hooks/useValidators';
import { toast } from '@repo/shared/native/toast';
import { useServerContext } from '@/providers/ServerProvider';
import { fileSize } from '@/utils/common';
import { yupResolver } from '@hookform/resolvers/yup';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useIsFocused, useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useForm } from 'react-hook-form';
import styled from 'styled-components/native';
import { tApiErr, translateDescriptor } from '@/i18n/translate';
import * as yup from 'yup';
import { ServerUsers } from '@/components/server-users';

type LoginForm = { email: string; password: string };
type GalleryScanOption = 'index' | 'index-and-organize' | 'reset-index' | 'reset-index-and-organize';

const scanRequestByOption: Record<GalleryScanOption, { mode: GalleryScanMode; reset: boolean }> = {
  index: { mode: 'index', reset: false },
  'index-and-organize': { mode: 'index-and-organize', reset: false },
  'reset-index': { mode: 'index', reset: true },
  'reset-index-and-organize': { mode: 'index-and-organize', reset: true },
};

const scanOperationKeyByOption: Record<GalleryScanOption, string> = {
  index: 'scan.index',
  'index-and-organize': 'scan.organize',
  'reset-index': 'scan.reset',
  'reset-index-and-organize': 'scan.rebuild',
};

const ServerIcon = styled.View`
  margin-top: ${theme.spacing[100]};
`;

const ServerDetails = styled.View`
  flex: 1;
  flex-direction: row;
  align-items: center;
  gap: ${theme.spacing[400]};
  flex-wrap: wrap;
`;

const StatCardContainer = styled.View`
  flex: 1;
  min-width: 160px;
  gap: ${theme.spacing[100]};
  padding: ${theme.spacing[400]};
  border: ${theme.borderWeight[25]} solid ${theme.colors.neutral.base};
  border-radius: ${theme.radius[200]};
  background-color: ${theme.colors.surface.medium};
`;

const StatCard = ({ label, value }: { label: string; value: string }) => (
  <StatCardContainer>
    <Text.S color={theme.colors.text.secondary}>{label}</Text.S>
    <Text.H3>{value}</Text.H3>
  </StatCardContainer>
);

const ActionButtons = styled.View`
  align-items: flex-start;
  gap: ${theme.spacing[200]};
  margin-top: ${theme.spacing[200]};
`;

const ScanStatusPanel = styled.View`
  gap: ${theme.spacing[300]};
  padding: ${theme.spacing[400]};
  border: ${theme.borderWeight[25]} solid ${theme.colors.neutral.base};
  border-radius: ${theme.radius[200]};
  background-color: ${theme.colors.surface.medium};
`;

const ScanFailureItem = styled.View`
  gap: ${theme.spacing[100]};
  padding: ${theme.spacing[300]};
  border: ${theme.borderWeight[25]} solid ${theme.colors.neutral.base};
  border-radius: ${theme.radius[200]};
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
  const canManageScan = canQuery && server?.client.account?.role === 'owner';
  const canManageUsers = canQuery && ['admin', 'owner'].includes(server?.client.account?.role ?? '');
  const canManageServerSettings = canQuery && server?.client.account?.role === 'owner';
  const authErrorMessage = (error: unknown, fallback: string) =>
    error instanceof ApiError ? tApiErr(t, error, fallback) : t(fallback);

  const { control, handleSubmit, reset } = useForm<LoginForm>({
    resolver: yupResolver(yup.object({ email: validators.email, password: validators.password })),
    defaultValues: { email: server?.client.account?.email ?? '', password: '' },
  });

  const {
    data: stats,
    isPending: isStatsPending,
    isError: isStatsError,
  } = useQuery({
    queryKey: ['server-gallery-stats', serverId],
    queryFn: () => server!.client.gallery.getStats(),
    enabled: canQuery && isFocused,
  });

  const { data: serverState, isPending: isServerStatePending } = useQuery({
    queryKey: ['server-state', serverId],
    queryFn: () => server!.client.serverState.get(),
    enabled: canManageServerSettings && isFocused,
  });

  const availabilityDisabled = serverState?.disabled ?? server?.client.serverDisabled ?? false;

  const { mutate: updateServerState, isPending: isUpdatingServerState } = useMutation({
    mutationFn: (disabled: boolean) => server!.client.serverState.update({ disabled }),
    onSuccess: (state) => {
      queryClient.setQueryData(['server-state', serverId], state);
      toast.success(t(state.disabled ? 'availability.disabled' : 'availability.enabled'));
    },
    onError: (error) => toast.error(tApiErr(t, error, 'availability.saveFailed')),
  });

  const { data: scanStatus } = useQuery({
    queryKey: ['server-gallery-scan-status', serverId],
    queryFn: () => server!.client.gallery.getScanStatus(),
    enabled: canManageScan && isFocused,
    refetchInterval: (query) => (isFocused && query.state.data?.status === 'running' ? 2000 : false),
  });

  const scanStatusKind = scanStatus?.status ?? (scanStatus ? 'completed' : 'idle');
  const isScanRunning = scanStatusKind === 'running';

  useEffect(() => {
    if (scanStatus?.status !== 'completed') {
      return;
    }

    void queryClient.invalidateQueries({ queryKey: ['server-gallery-stats', serverId] });
    void queryClient.invalidateQueries({ queryKey: ['gallery'] });
  }, [queryClient, scanStatus?.status, serverId]);

  const { mutate: triggerScan, isPending: isScanning } = useMutation({
    mutationKey: ['server-gallery-scan', serverId],
    mutationFn: ({ mode, reset }: { mode: GalleryScanMode; reset: boolean }) =>
      server!.client.gallery.scan({ mode, reset }),
    onSuccess: (result: GalleryScanResponse, variables) => {
      queryClient.setQueryData<GalleryScanResponse>(['server-gallery-scan-status', serverId], result);

      if (result.status === 'running') {
        toast.info(t(variables.reset ? 'scan.resetStarted' : 'scan.started'));
      } else if (result.status === 'failed') {
        toast.error(translateDescriptor(t, result.errorKey, 'scan.error'));
      } else {
        toast.success(
          t(variables.reset ? 'scan.resetDone' : 'scan.done', {
            scanned: result.filesSeen,
            added: result.indexedFiles,
          })
        );

        const skippedCount = result.reservedRoots.length + result.unknownRoots.length || result.skippedFiles || 0;
        const failedCount = result.failures.length;

        if (skippedCount) {
          toast.info(t('scan.skipped', { pathCount: skippedCount }));
        }
        if (failedCount) {
          toast.error(t('scan.itemsFailed', { pathCount: failedCount }));
        }
      }

      queryClient.invalidateQueries({ queryKey: ['server-gallery-stats', serverId] });
      queryClient.invalidateQueries({ queryKey: ['server-gallery-scan-status', serverId] });
      queryClient.invalidateQueries({ queryKey: ['gallery'] });
    },
    onError: (error, variables) => {
      toast.error(tApiErr(t, error, variables.reset ? 'scan.resetFailed' : 'scan.failed'));
    },
  });

  const { mutate: logout, isPending: isLoggingOut } = useMutation({
    mutationFn: () => server!.client.logout(),
    onSuccess: () => toast.success(t('connections.loggedOut')),
    onError: (error) => toast.error(authErrorMessage(error, 'connections.logoutFailed')),
  });

  const { mutate: retryConnection, isPending: isReconnecting } = useMutation({
    mutationFn: async () => {
      if (!(await server!.client.reconnect())) {
        throw server!.client.loginError ?? new Error(t('connections.retryFailed'));
      }
    },
    onSuccess: () => {
      toast.success(t('connections.restored'));
    },
    onError: (error) => toast.error(authErrorMessage(error, 'connections.retryFailed')),
  });

  const { mutate: login, isPending: isLoggingIn } = useMutation({
    mutationFn: (values: LoginForm) =>
      loginAndSaveServer({
        type: server!.type,
        baseUrl: server!.baseUrl,
        email: values.email,
        password: values.password,
      }),
    onSuccess: (_, values) => {
      reset({ email: values.email, password: '' });
      toast.success(t('connections.restored'));
    },
    onError: (error) => {
      if (isServerDisabledError(error) && server) server.client.setServerDisabled(true);
      toast.error(authErrorMessage(error, 'connections.loginFailed'));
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

  if (!server) {
    return (
      <BaseLayout header={<Text.H1>{t('nav.connection')}</Text.H1>}>
        <SecondaryText>{t('connections.notFound')}</SecondaryText>
      </BaseLayout>
    );
  }

  const statValues: GalleryStatsResponse = stats ?? {
    totalFiles: 0,
    totalImages: 0,
    indexedImages: 0,
    storageSize: 0,
    groups: [],
  };

  const scanPhase = scanStatus?.phase ?? (scanStatusKind === 'running' ? 'idle' : scanStatusKind);
  const currentScanMode = scanStatus?.mode ?? selectedScanRequest.mode;
  const currentScanReset = scanStatus?.reset ?? selectedScanRequest.reset;
  const currentScanOption: GalleryScanOption = currentScanReset
    ? currentScanMode === 'index-and-organize'
      ? 'reset-index-and-organize'
      : 'reset-index'
    : currentScanMode === 'index-and-organize'
      ? 'index-and-organize'
      : 'index';
  const scanProgress = Math.max(0, Math.min(100, scanStatus?.progress ?? 100));
  const totalFiles = scanStatus?.totalFiles ?? 0;
  const processedFiles = scanStatus?.processedFiles ?? 0;
  const filesSeen = scanStatus?.filesSeen ?? 0;
  const imageFiles = scanStatus?.imageFiles ?? 0;
  const sidecarFiles = scanStatus?.sidecarFiles ?? 0;
  const otherFiles = scanStatus?.otherFiles ?? 0;
  const indexedFiles = scanStatus?.indexedFiles ?? 0;
  const movedFiles = scanStatus?.movedFiles ?? 0;
  const movedItems = scanStatus?.movedItems ?? 0;
  const collisionRenamedItems = scanStatus?.collisionRenamedItems ?? 0;
  const skippedFiles = scanStatus?.skippedFiles ?? 0;
  const skippedItems = scanStatus?.skippedItems ?? 0;
  const failedFiles = scanStatus?.failedFiles ?? 0;
  const failedItems = scanStatus?.failedItems ?? 0;
  const reservedRoots = scanStatus?.reservedRoots ?? [];
  const unknownRoots = scanStatus?.unknownRoots ?? [];
  const scanFailures = scanStatus?.failures ?? [];
  const finalCounters = [
    [t('scan.totalFiles'), totalFiles],
    [t('scan.processedFiles'), processedFiles],
    [t('scan.seen'), filesSeen],
    [t('files.images'), imageFiles],
    [t('scan.sidecars'), sidecarFiles],
    [t('scan.other'), otherFiles],
    [t('scan.indexed'), indexedFiles],
    [t('scan.movedFiles'), movedFiles],
    [t('scan.movedItems'), movedItems],
    [t('scan.renamed'), collisionRenamedItems],
    [t('scan.skippedFiles'), skippedFiles],
    [t('scan.skippedItems'), skippedItems],
    [t('scan.failedFiles'), failedFiles],
    [t('scan.failedItems'), failedItems],
    [t('scan.reserved'), reservedRoots.length],
    [t('scan.unknown'), unknownRoots.length],
  ];
  const loginForm = (
    <>
      <EmailPasswordFields control={control} />
      <ActionButtons>
        <Button onPress={() => handleSubmit((values) => login(values))()} loading={isLoggingIn}>
          {t('connections.login')}
        </Button>
      </ActionButtons>
    </>
  );
  const accountPanel = (
    <Panel>
      <Text.H3>{t('account')}</Text.H3>
      {server.client.status === ClientStatus.LOGGED_IN && (!isServerDisabled || isOwner) ? (
        <ActionButtons>
          <Button variant="destructive" onPress={() => logout()} loading={isLoggingOut}>
            {t('connections.logout')}
          </Button>
        </ActionButtons>
      ) : isServerDisabled ? (
        <>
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
        </>
      ) : connectionStatus === ConnectionStatus.SIGNED_OUT ? (
        <>
          <Text.S color={theme.colors.text.secondary}>{t('connections.signedOutHelp')}</Text.S>
          {loginForm}
        </>
      ) : (
        <>
          <Text.S color={theme.colors.text.secondary}>{t('connections.offlineHelp')}</Text.S>
          <ActionButtons>
            <Button variant="secondary" onPress={() => retryConnection()} loading={isReconnecting}>
              {t('connections.retry')}
            </Button>
          </ActionButtons>
        </>
      )}
    </Panel>
  );
  const tabItems = [
    { label: t('connections.overview'), value: 'overview' },
    ...(canManageUsers ? [{ label: t('users.title'), value: 'users' }] : []),
    { label: t('account'), value: 'account' },
    ...(canManageServerSettings ? [{ label: t('nav.settings'), value: 'settings' }] : []),
  ];
  const selectedTab = tabItems.some((item) => item.value === activeTab) ? activeTab : 'overview';
  const header = (
    <>
      <ServerIcon>{serverIcons[server.type]}</ServerIcon>
      <ServerDetails>
        <Text.H1>{server.label}</Text.H1>
        <Text.S color={theme.colors.text.secondary}>{server.baseUrl}</Text.S>
        <Badge>{t(`connections.status.${connectionStatus}`)}</Badge>
      </ServerDetails>
    </>
  );

  if (!canQuery) {
    return <BaseLayout header={header}>{accountPanel}</BaseLayout>;
  }

  return (
    <BaseLayout header={header} refresh={{ page: 'server', serverId }}>
      <Tabs
        accessibilityLabel={t('connections.tabs')}
        items={tabItems}
        value={selectedTab}
        onValueChange={setActiveTab}
      />

      {selectedTab === 'overview' && (
        <>
          {isStatsPending ? (
            <LoadingState label={t('loading')} />
          ) : isStatsError ? (
            <SecondaryText>{t('connections.statsFailed')}</SecondaryText>
          ) : (
            <WrappingGrid>
              <StatCard label={t('connections.files')} value={String(statValues.totalFiles)} />
              <StatCard label={t('files.images')} value={String(statValues.totalImages)} />
              <StatCard label={t('connections.images')} value={String(statValues.indexedImages)} />
              <StatCard label={t('connections.storage')} value={fileSize(statValues.storageSize)} />
            </WrappingGrid>
          )}

          {canManageScan && scanStatus && (
            <ScanStatusPanel>
              <Text.H3>{t('scan.title')}</Text.H3>
              <Text.S>{t(`scan.${scanStatusKind}`)}</Text.S>
              <Text.S>
                {t('scan.operation')}: {t(scanOperationKeyByOption[currentScanOption])}
              </Text.S>

              {scanStatusKind === 'running' ? (
                <>
                  <Text.S>
                    {t('scan.phase')}: {t(`scan.stage.${scanPhase}`)}
                  </Text.S>
                  <Text.S>
                    {t('scan.progress')}: {scanProgress}%
                  </Text.S>
                  <Text.S>
                    {t('scan.processed', {
                      processed: processedFiles,
                      total: totalFiles,
                    })}
                  </Text.S>
                </>
              ) : scanStatusKind === 'idle' ? null : (
                <>
                  {scanStatusKind === 'failed' && (
                    <Text.S color={theme.colors.text.secondary}>
                      {translateDescriptor(t, scanStatus.errorKey, 'scan.error')}
                    </Text.S>
                  )}
                  <Text.S>
                    {t('scan.phase')}: {t(`scan.stage.${scanPhase}`)}
                  </Text.S>
                  <Text.S>
                    {t('scan.progress')}: {scanProgress}%
                  </Text.S>
                  <Text.H3>{t('scan.totals')}</Text.H3>
                  <WrappingGrid>
                    {finalCounters.map(([label, value]) => (
                      <StatCard key={String(label)} label={String(label)} value={String(value)} />
                    ))}
                  </WrappingGrid>
                  {reservedRoots.length > 0 && (
                    <Text.S color={theme.colors.text.secondary}>
                      {t('scan.reserved')}: {reservedRoots.join(', ')}
                    </Text.S>
                  )}
                  {unknownRoots.length > 0 && (
                    <Text.S color={theme.colors.text.secondary}>
                      {t('scan.unknown')}: {unknownRoots.join(', ')}
                    </Text.S>
                  )}
                </>
              )}

              {scanFailures.length > 0 && (
                <CompactStack>
                  <Text.H3>{t('scan.failures')}</Text.H3>
                  {scanFailures.map((failure, index) => (
                    <ScanFailureItem key={`${failure.path}-${index}`}>
                      <Text.S>{failure.path}</Text.S>
                      <Text.S color={theme.colors.text.secondary}>
                        {translateDescriptor(t, failure.messageKey, 'scan.fileFailed')}
                      </Text.S>
                    </ScanFailureItem>
                  ))}
                </CompactStack>
              )}
            </ScanStatusPanel>
          )}

          {canManageScan && (
            <Panel>
              <Text.H3>{t('actions')}</Text.H3>
              <Text.S color={theme.colors.text.secondary}>{t('scan.help')}</Text.S>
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
              <ActionButtons>
                <Button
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
              </ActionButtons>
            </Panel>
          )}
        </>
      )}

      {selectedTab === 'users' && canManageUsers && <ServerUsers server={server} />}

      {selectedTab === 'account' && (
        <>
          {accountPanel}
          <ServerProfile server={server} />
          <ServerSessions server={server} />
        </>
      )}

      {selectedTab === 'settings' && canManageServerSettings && (
        <>
          <Panel>
            <Text.H3>{t('availability.title')}</Text.H3>
            <Text.S color={theme.colors.text.secondary}>{t('availability.help')}</Text.S>
            <Text.S>{t(availabilityDisabled ? 'availability.isDisabled' : 'availability.isEnabled')}</Text.S>
            <ActionButtons>
              <Button
                variant={availabilityDisabled ? undefined : 'destructive'}
                onPress={confirmAvailabilityChange}
                loading={isUpdatingServerState}
                disabled={isServerStatePending || isUpdatingServerState}
              >
                {t(availabilityDisabled ? 'availability.enable' : 'availability.disable')}
              </Button>
            </ActionButtons>
          </Panel>
          <ServerSettings server={server} />
        </>
      )}
    </BaseLayout>
  );
}
