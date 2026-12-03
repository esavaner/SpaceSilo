import { type GalleryScanMode, type GalleryScanResponse, type GalleryStatsResponse } from '@repo/shared/common';
import { Button, Input, Select, Text, theme } from '@repo/shared/native';
import { ApiError } from '@/api/_client';
import { BaseLayout } from '@/components/base-layout';
import { ServerProfile } from '@/components/server-profile';
import { ServerSessions } from '@/components/server-sessions';
import { serverIcons } from '@/constants/server-icons';
import { useValidators } from '@/hooks/useValidators';
import { toast } from '@repo/shared/native/toast';
import { useServerContext } from '@/providers/ServerProvider';
import { fileSize } from '@/utils/common';
import { yupResolver } from '@hookform/resolvers/yup';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { router, useIsFocused, useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Controller, useForm } from 'react-hook-form';
import { Alert, Platform } from 'react-native';
import styled from 'styled-components/native';
import { tApiErr } from '@/i18n/translate';
import * as yup from 'yup';

type LoginForm = { email: string; password: string };
type GalleryScanOption = 'index' | 'index-and-organize' | 'reset-index' | 'reset-index-and-organize';

const scanRequestByOption: Record<GalleryScanOption, { mode: GalleryScanMode; reset: boolean }> = {
  index: { mode: 'index', reset: false },
  'index-and-organize': { mode: 'index-and-organize', reset: false },
  'reset-index': { mode: 'index', reset: true },
  'reset-index-and-organize': { mode: 'index-and-organize', reset: true },
};

const scanOperationKeyByOption: Record<GalleryScanOption, string> = {
  index: 'connections.details.scanStatus.operationIndex',
  'index-and-organize': 'connections.details.scanStatus.operationIndexAndOrganize',
  'reset-index': 'connections.details.scanStatus.operationResetIndex',
  'reset-index-and-organize': 'connections.details.scanStatus.operationResetIndexAndOrganize',
};

const scanPhaseKeys: Record<GalleryScanResponse['phase'], string> = {
  idle: 'phaseIdle',
  resetting: 'phaseResetting',
  discovering: 'phaseDiscovering',
  hashing: 'phaseHashing',
  reconciling: 'phaseReconciling',
  organizing: 'phaseOrganizing',
  completed: 'phaseCompleted',
  failed: 'phaseFailed',
};

const Header = styled.View`
  flex-direction: row;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: ${theme.spacing[400]};
`;

const ServerInfo = styled.View`
  flex: 1;
  min-width: 160px;
  flex-direction: row;
  align-items: center;
  gap: ${theme.spacing[400]};
`;

const ServerIcon = styled.View`
  margin-top: ${theme.spacing[100]};
`;

const ServerDetails = styled.View`
  flex: 1;
  gap: ${theme.spacing[100]};
`;

const NotFoundMessage = styled(Text.S)`
  color: ${theme.colors.text.secondary};
`;

const UnavailableMessage = styled(Text.S)`
  color: ${theme.colors.text.secondary};
`;

const StatsGrid = styled.View`
  flex-direction: row;
  flex-wrap: wrap;
  gap: ${theme.spacing[300]};
`;

const StatCardContainer = styled.View`
  flex: 1;
  min-width: 160px;
  gap: ${theme.spacing[100]};
  padding: ${theme.spacing[400]};
  border: ${theme.borderWeight[25]} solid ${theme.colors.border.default};
  border-radius: ${theme.radius[200]};
  background-color: ${theme.colors.surface.medium};
`;

const StatCard = ({ label, value }: { label: string; value: string }) => (
  <StatCardContainer>
    <Text.S color={theme.colors.text.secondary}>{label}</Text.S>
    <Text.H3>{value}</Text.H3>
  </StatCardContainer>
);

const ActionsPanel = styled.View`
  gap: ${theme.spacing[200]};
  padding: ${theme.spacing[400]};
  border: ${theme.borderWeight[25]} solid ${theme.colors.border.default};
  border-radius: ${theme.radius[200]};
`;

const ActionButtons = styled.View`
  align-items: flex-start;
  gap: ${theme.spacing[200]};
  margin-top: ${theme.spacing[200]};
`;

const ScanStatusPanel = styled.View`
  gap: ${theme.spacing[300]};
  padding: ${theme.spacing[400]};
  border: ${theme.borderWeight[25]} solid ${theme.colors.border.default};
  border-radius: ${theme.radius[200]};
  background-color: ${theme.colors.surface.medium};
`;

const ScanFailureList = styled.View`
  gap: ${theme.spacing[200]};
`;

const ScanFailureItem = styled.View`
  gap: ${theme.spacing[100]};
  padding: ${theme.spacing[300]};
  border: ${theme.borderWeight[25]} solid ${theme.colors.border.default};
  border-radius: ${theme.radius[200]};
`;

export default function ConnectionDetailsPage() {
  const { t } = useTranslation();
  const validators = useValidators();
  const queryClient = useQueryClient();
  const isFocused = useIsFocused();
  const { serverId } = useLocalSearchParams<{ serverId: string }>();
  const { allServers, loginAndSaveServer } = useServerContext();
  const [selectedScanOption, setSelectedScanOption] = useState<GalleryScanOption>('index');
  const selectedScanRequest = scanRequestByOption[selectedScanOption];

  const server = allServers.find((item) => item.id === serverId);
  const canQuery = !!server && !server.disabled && server.client.status === 'logged_in';
  const canManageGallery = canQuery && ['admin', 'owner'].includes(server?.client.account?.role ?? '');
  const canManageUsers = canQuery && ['admin', 'owner'].includes(server?.client.account?.role ?? '');
  const authErrorMessage = (error: unknown, fallback: string) =>
    error instanceof ApiError ? tApiErr(t, error, fallback) : t(fallback);

  const {
    control,
    handleSubmit,
    reset,
    formState: { errors },
  } = useForm<LoginForm>({
    resolver: yupResolver(yup.object({ email: validators.email, password: validators.password })),
    defaultValues: { email: server?.client.account?.email ?? '', password: '' },
  });

  const { data: stats, isPending } = useQuery({
    queryKey: ['server-gallery-stats', serverId],
    queryFn: () => server!.client.gallery.getStats(),
    enabled: canQuery,
  });

  const { data: scanStatus } = useQuery({
    queryKey: ['server-gallery-scan-status', serverId],
    queryFn: () => server!.client.gallery.getScanStatus(),
    enabled: canManageGallery && isFocused,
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
        toast.info(
          t(
            variables.reset
              ? 'connections.details.scanStatus.resetStarted'
              : 'connections.details.scanStatus.scanStarted'
          )
        );
      } else if (result.status === 'failed') {
        toast.error(
          t(result.errorKey ?? 'connections.details.scanStatus.errorFallback', {
            defaultValue: t('connections.details.scanStatus.errorFallback'),
          })
        );
      } else {
        toast.success(
          t(
            variables.reset
              ? 'connections.details.messages.resetAndScanSuccess'
              : 'connections.details.messages.scanSuccess',
            {
              scanned: result.scannedImages ?? result.imageFiles ?? result.filesSeen ?? 0,
              added: result.addedImages ?? result.indexedFiles ?? 0,
            }
          )
        );

        const skippedCount =
          (result.reservedRoots?.length ?? 0) + (result.unknownRoots?.length ?? 0) ||
          result.skippedPaths?.length ||
          result.skippedFiles ||
          0;
        const failedCount = result.failures?.length ?? result.failedPaths?.length ?? result.failedFiles ?? 0;

        if (skippedCount) {
          toast.info(t('connections.details.messages.scanSkipped', { pathCount: skippedCount }));
        }
        if (failedCount) {
          toast.error(t('connections.details.messages.scanItemsFailed', { pathCount: failedCount }));
        }
      }

      queryClient.invalidateQueries({ queryKey: ['server-gallery-stats', serverId] });
      queryClient.invalidateQueries({ queryKey: ['server-gallery-scan-status', serverId] });
      queryClient.invalidateQueries({ queryKey: ['gallery'] });
    },
    onError: (error, variables) => {
      toast.error(
        tApiErr(
          t,
          error,
          variables.reset
            ? 'connections.details.messages.resetAndScanFailed'
            : 'connections.details.messages.scanFailed'
        )
      );
    },
  });

  const { mutate: logout, isPending: isLoggingOut } = useMutation({
    mutationFn: () => server!.client.logout(),
    onSuccess: () => toast.success(t('connections.details.session.loggedOut')),
    onError: (error) => toast.error(authErrorMessage(error, 'connections.details.session.logoutFailed')),
  });

  const { mutate: retryConnection, isPending: isReconnecting } = useMutation({
    mutationFn: async () => {
      if (!(await server!.client.reconnect())) {
        throw server!.client.loginError ?? new Error(t('connections.details.session.reconnectFailed'));
      }
    },
    onSuccess: () => toast.success(t('connections.details.session.reconnected')),
    onError: (error) => toast.error(authErrorMessage(error, 'connections.details.session.reconnectFailed')),
  });

  const { mutate: login, isPending: isLoggingIn } = useMutation({
    mutationFn: (values: LoginForm) =>
      loginAndSaveServer({
        type: server!.type,
        baseUrl: server!.baseUrl,
        label: server!.label,
        email: values.email,
        password: values.password,
      }),
    onSuccess: (_, values) => {
      reset({ email: values.email, password: '' });
      toast.success(t('connections.details.session.reconnected'));
    },
    onError: (error) => toast.error(authErrorMessage(error, 'connections.details.session.loginFailed')),
  });

  const confirmSelectedScan = () => {
    const { mode, reset } = selectedScanRequest;

    if (!reset && mode === 'index') {
      triggerScan({ mode, reset });
      return;
    }

    const title = t(
      reset
        ? mode === 'index-and-organize'
          ? 'connections.details.messages.resetAndOrganizeScanTitle'
          : 'connections.details.messages.resetAndScanTitle'
        : 'connections.details.messages.organizeScanTitle'
    );
    const message = t(
      reset
        ? mode === 'index-and-organize'
          ? 'connections.details.messages.resetAndOrganizeScanDescription'
          : 'connections.details.messages.resetAndScanDescription'
        : 'connections.details.messages.organizeScanDescription'
    );

    if (Platform.OS === 'web') {
      if (typeof window === 'undefined' || window.confirm(message)) {
        triggerScan({ mode, reset });
      }
      return;
    }

    Alert.alert(title, message, [
      { text: t('common.actions.cancel'), style: 'cancel' },
      {
        text: t('common.actions.continue'),
        style: 'destructive',
        onPress: () => triggerScan({ mode, reset }),
      },
    ]);
  };

  if (!server) {
    return (
      <BaseLayout header={<Text.H1>{t('navigation.connection')}</Text.H1>}>
        <NotFoundMessage>{t('connections.details.messages.Err.NotFound')}</NotFoundMessage>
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

  const scanPhaseKey =
    (scanStatus?.phase && scanPhaseKeys[scanStatus.phase]) ??
    (scanStatusKind === 'completed'
      ? scanPhaseKeys.completed
      : scanStatusKind === 'failed'
        ? scanPhaseKeys.failed
        : scanPhaseKeys.idle);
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
  const totalFiles = scanStatus?.totalFiles ?? scanStatus?.scannedImages ?? 0;
  const processedFiles = scanStatus?.processedFiles ?? scanStatus?.scannedImages ?? 0;
  const filesSeen = scanStatus?.filesSeen ?? scanStatus?.scannedImages ?? 0;
  const imageFiles = scanStatus?.imageFiles ?? scanStatus?.scannedImages ?? 0;
  const sidecarFiles = scanStatus?.sidecarFiles ?? 0;
  const otherFiles = scanStatus?.otherFiles ?? 0;
  const indexedFiles = scanStatus?.indexedFiles ?? scanStatus?.addedImages ?? 0;
  const movedFiles = scanStatus?.movedFiles ?? 0;
  const movedItems = scanStatus?.movedItems ?? movedFiles;
  const collisionRenamedItems = scanStatus?.collisionRenamedItems ?? 0;
  const skippedFiles = scanStatus?.skippedFiles ?? scanStatus?.skippedPaths?.length ?? 0;
  const skippedItems = scanStatus?.skippedItems ?? skippedFiles;
  const failedFiles = scanStatus?.failedFiles ?? scanStatus?.failures?.length ?? scanStatus?.failedPaths?.length ?? 0;
  const failedItems = scanStatus?.failedItems ?? failedFiles;
  const reservedRoots = scanStatus?.reservedRoots ?? scanStatus?.skippedPaths ?? [];
  const unknownRoots = scanStatus?.unknownRoots ?? [];
  const scanFailures = scanStatus?.failures?.length
    ? scanStatus.failures
    : (scanStatus?.failedPaths ?? []).map((path) => ({
        path,
        messageKey: 'connections.details.scanStatus.fileFailure',
      }));
  const finalCounters = [
    [t('connections.details.scanStatus.totalFiles'), totalFiles],
    [t('connections.details.scanStatus.processedFiles'), processedFiles],
    [t('connections.details.scanStatus.filesSeen'), filesSeen],
    [t('connections.details.scanStatus.imageFiles'), imageFiles],
    [t('connections.details.scanStatus.sidecarFiles'), sidecarFiles],
    [t('connections.details.scanStatus.otherFiles'), otherFiles],
    [t('connections.details.scanStatus.indexedFiles'), indexedFiles],
    [t('connections.details.scanStatus.movedFiles'), movedFiles],
    [t('connections.details.scanStatus.movedItems'), movedItems],
    [t('connections.details.scanStatus.collisionRenamedItems'), collisionRenamedItems],
    [t('connections.details.scanStatus.skippedFiles'), skippedFiles],
    [t('connections.details.scanStatus.skippedItems'), skippedItems],
    [t('connections.details.scanStatus.failedFiles'), failedFiles],
    [t('connections.details.scanStatus.failedItems'), failedItems],
    [t('connections.details.scanStatus.reservedRoots'), reservedRoots.length],
    [t('connections.details.scanStatus.unknownRoots'), unknownRoots.length],
  ];

  return (
    <BaseLayout
      header={
        <Header>
          <ServerInfo>
            <ServerIcon>{serverIcons[server.type]}</ServerIcon>
            <ServerDetails>
              <Text.H1>{server.label}</Text.H1>
              <Text.S color={theme.colors.text.secondary}>{server.baseUrl}</Text.S>
              <Text.S>
                {server.disabled
                  ? t('connections.details.state.disabled')
                  : server.client.status === 'logged_in'
                    ? t('connections.details.state.connected')
                    : t('connections.details.state.disconnected')}
              </Text.S>
              {server.client.account?.email && (
                <Text.S color={theme.colors.text.secondary}>{server.client.account.email}</Text.S>
              )}
            </ServerDetails>
          </ServerInfo>
        </Header>
      }
    >
      {!canQuery && <UnavailableMessage>{t('connections.details.messages.statsUnavailable')}</UnavailableMessage>}

      <StatsGrid>
        <StatCard
          label={t('connections.details.stats.storedFiles')}
          value={isPending ? '...' : String(statValues.totalFiles)}
        />
        <StatCard
          label={t('connections.details.stats.imageFiles')}
          value={isPending ? '...' : String(statValues.totalImages)}
        />
        <StatCard
          label={t('connections.details.stats.indexedImages')}
          value={isPending ? '...' : String(statValues.indexedImages)}
        />
        <StatCard
          label={t('connections.details.stats.storageSize')}
          value={isPending ? '...' : fileSize(statValues.storageSize)}
        />
      </StatsGrid>

      {canManageUsers && (
        <ActionsPanel>
          <Text.H3>{t('connections.details.users.title')}</Text.H3>
          <Text.S color={theme.colors.text.secondary}>{t('connections.details.users.description')}</Text.S>
          <ActionButtons>
            <Button
              variant="secondary"
              onPress={() =>
                router.push({ pathname: '/connections/[serverId]/users', params: { serverId: server.id } })
              }
            >
              {t('connections.details.users.manage')}
            </Button>
          </ActionButtons>
        </ActionsPanel>
      )}

      {canManageGallery && scanStatus && (
        <ScanStatusPanel>
          <Text.H3>{t('connections.details.scanStatus.title')}</Text.H3>
          <Text.S>{t(`connections.details.scanStatus.${scanStatusKind}`)}</Text.S>
          <Text.S>
            {t('connections.details.scanStatus.operation')}: {t(scanOperationKeyByOption[currentScanOption])}
          </Text.S>

          {scanStatusKind === 'running' ? (
            <>
              <Text.S>
                {t('connections.details.scanStatus.phase')}: {t(`connections.details.scanStatus.${scanPhaseKey}`)}
              </Text.S>
              <Text.S>
                {t('connections.details.scanStatus.progress')}: {scanProgress}%
              </Text.S>
              <Text.S>
                {t('connections.details.scanStatus.processedProgress', {
                  processed: processedFiles,
                  total: totalFiles,
                })}
              </Text.S>
            </>
          ) : scanStatusKind === 'idle' ? null : (
            <>
              {scanStatusKind === 'failed' && (
                <Text.S color={theme.colors.text.secondary}>
                  {scanStatus.errorKey
                    ? t(scanStatus.errorKey, {
                        defaultValue: t('connections.details.scanStatus.errorFallback'),
                      })
                    : t('connections.details.scanStatus.errorFallback')}
                </Text.S>
              )}
              <Text.S>
                {t('connections.details.scanStatus.phase')}: {t(`connections.details.scanStatus.${scanPhaseKey}`)}
              </Text.S>
              <Text.S>
                {t('connections.details.scanStatus.progress')}: {scanProgress}%
              </Text.S>
              <Text.H3>{t('connections.details.scanStatus.finalCounters')}</Text.H3>
              <StatsGrid>
                {finalCounters.map(([label, value]) => (
                  <StatCard key={String(label)} label={String(label)} value={String(value)} />
                ))}
              </StatsGrid>
              {reservedRoots.length > 0 && (
                <Text.S color={theme.colors.text.secondary}>
                  {t('connections.details.scanStatus.reservedRoots')}: {reservedRoots.join(', ')}
                </Text.S>
              )}
              {unknownRoots.length > 0 && (
                <Text.S color={theme.colors.text.secondary}>
                  {t('connections.details.scanStatus.unknownRoots')}: {unknownRoots.join(', ')}
                </Text.S>
              )}
            </>
          )}

          {scanFailures.length > 0 && (
            <ScanFailureList>
              <Text.H3>{t('connections.details.scanStatus.failures')}</Text.H3>
              {scanFailures.map((failure, index) => (
                <ScanFailureItem key={`${failure.path}-${index}`}>
                  <Text.S>{failure.path}</Text.S>
                  <Text.S color={theme.colors.text.secondary}>
                    {t(failure.messageKey, {
                      defaultValue: t('connections.details.scanStatus.fileFailure'),
                    })}
                  </Text.S>
                </ScanFailureItem>
              ))}
            </ScanFailureList>
          )}
        </ScanStatusPanel>
      )}

      <ActionsPanel>
        <Text.H3>{t('common.labels.actions')}</Text.H3>
        <Text.S color={theme.colors.text.secondary}>{t('connections.details.actionDescription')}</Text.S>
        <Select
          label={t('connections.details.scanMode.label')}
          options={[
            { label: t('connections.details.scanMode.index'), value: 'index' },
            {
              label: t('connections.details.scanMode.indexAndOrganize'),
              value: 'index-and-organize',
            },
            { label: t('connections.details.scanMode.resetIndex'), value: 'reset-index' },
            {
              label: t('connections.details.scanMode.resetIndexAndOrganize'),
              value: 'reset-index-and-organize',
            },
          ]}
          value={selectedScanOption}
          onValueChange={(value) => setSelectedScanOption(value as GalleryScanOption)}
          closeLabel={t('common.actions.close')}
        />
        <ActionButtons>
          <Button
            onPress={confirmSelectedScan}
            loading={isScanning}
            disabled={!canManageGallery || isScanRunning}
            variant={
              selectedScanRequest.reset || selectedScanRequest.mode === 'index-and-organize' ? 'destructive' : undefined
            }
          >
            {t('common.actions.scan')}
          </Button>
        </ActionButtons>
      </ActionsPanel>

      <ActionsPanel>
        <Text.H3>{t('connections.details.session.title')}</Text.H3>
        {server.client.status === 'logged_in' ? (
          <ActionButtons>
            <Button variant="destructive" onPress={() => logout()} loading={isLoggingOut}>
              {t('connections.details.session.logout')}
            </Button>
          </ActionButtons>
        ) : (
          <>
            <Text.S color={theme.colors.text.secondary}>{t('connections.details.session.signInDescription')}</Text.S>
            {server.client.status === 'error' && (
              <ActionButtons>
                <Button variant="secondary" onPress={() => retryConnection()} loading={isReconnecting}>
                  {t('connections.details.session.retry')}
                </Button>
                <Button variant="destructive" onPress={() => logout()} loading={isLoggingOut}>
                  {t('connections.details.session.logout')}
                </Button>
              </ActionButtons>
            )}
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
            <ActionButtons>
              <Button onPress={handleSubmit((values) => login(values))} loading={isLoggingIn}>
                {t('connections.details.session.signIn')}
              </Button>
            </ActionButtons>
          </>
        )}
      </ActionsPanel>

      {server.client.status === 'logged_in' && (
        <>
          <ServerProfile server={server} />
          <ServerSessions server={server} />
        </>
      )}
    </BaseLayout>
  );
}
