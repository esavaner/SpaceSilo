import { SyncSummary } from '@/components/SyncSummary';
import backupIllustration from '@repo/shared/illustrations/backup.png';
import {
  ActionRow,
  CompactStack,
  ItemDetails,
  Row,
  SecondaryText,
  SectionHeader,
  WrappingRow,
} from '@/components/layout';
import { SettingsContent, SettingsHeading, SettingsPanel } from '@/components/settings-layout';
import { Platform } from 'react-native';
import { Redirect, useIsFocused } from 'expo-router';
import {
  Badge,
  Button,
  EmptyState,
  ErrorMessage,
  Icon,
  IconButton,
  LoadingState,
  Switch,
  Text,
  theme,
  useModal,
  useThemeColors,
} from '@repo/shared/native';
import { useTranslation } from 'react-i18next';
import styled from 'styled-components/native';
import { BaseLayout } from '@/components/base-layout';
import { PermissionNotice } from '@/components/PermissionNotice';
import { DeviceMediaSyncAlbumModal } from '@/components/modals/DeviceMediaSyncAlbum.modal';
import { DeviceMediaSyncQueueModal } from '@/components/modals/DeviceMediaSyncQueue.modal';
import { DeviceMediaSyncSettingsModal } from '@/components/modals/DeviceMediaSyncSettings.modal';
import { useShelfList } from '@/hooks/useShelfList';
import { useForegroundValue } from '@/hooks/useForegroundValue';
import { readSyncNotificationPermission } from '@/lib/device-media-sync-notifications';
import { useDeviceMediaSync } from '@/providers/DeviceMediaSyncProvider';
import { useServerContext } from '@/providers/ServerProvider';
import { formatSyncCounts, syncErrorText, syncIntervals } from '@/utils/device-media-sync-text';
import { canEnableDeviceMediaSync, syncDeadlineReached } from '@/utils/device-media-sync-state';

const statusVariants = {
  idle: 'neutral',
  running: 'info',
  retrying: 'warning',
  waiting: 'warning',
  interrupted: 'warning',
  delayed: 'warning',
  failed: 'error',
  canceled: 'neutral',
  complete: 'success',
} as const;

const DetailRow = styled(WrappingRow)`
  justify-content: space-between;
`;

const RunButton = styled(Button)`
  flex-grow: 1;
  flex-basis: 120px;
`;

const MappingRow = styled(Row)`
  background-color: ${theme.colors.surface.weak};
  border-radius: ${theme.radius[300]};
  padding: ${theme.spacing[200]} ${theme.spacing[300]};
`;

const SyncPage = () => {
  const { t, i18n } = useTranslation();
  const colors = useThemeColors();
  const { openModal } = useModal();
  const { servers } = useServerContext();
  const sync = useDeviceMediaSync();
  const { profile, runtime } = sync;
  const focused = useIsFocused();
  const notificationPermission = useForegroundValue(readSyncNotificationPermission, focused);
  const { shelves, isShelvesFetching } = useShelfList({
    enabled: focused && !!profile.serverId,
    serverScope: servers,
    serverId: profile.serverId,
  });
  const server = servers.find((candidate) => candidate.id === profile.serverId);
  const personalShelf = shelves.find(
    (shelf) => shelf.serverId === profile.serverId && shelf.id === profile.personalShelfId
  );
  const active = ['running', 'retrying', 'waiting', 'interrupted'].includes(runtime.status);
  const due = profile.enabled && syncDeadlineReached(profile);
  const runStatus = due && !active && runtime.status !== 'failed' ? 'delayed' : runtime.status;
  const configured = canEnableDeviceMediaSync(profile);
  const review = server?.client.account?.syncReviewId;
  const needsReview = review && (review !== profile.syncReviewId || server.client.account?.id !== profile.accountId);
  const canEnable = configured && !needsReview && server?.client.account?.id === profile.accountId;
  const album =
    runtime.activity === 'placing' || runtime.activity === 'scanning'
      ? profile.mappings[runtime.mappingIndex - 1]?.sourceAlbumTitle
      : null;
  const notificationNotice = notificationPermission?.status === 'denied' && (
    <PermissionNotice description={t('sync.notificationsOff')} />
  );
  const loadingTarget = configured && !personalShelf && isShelvesFetching;
  const formatTimestamp = (value: number | null, never: string) =>
    value ? new Date(value).toLocaleString(i18n.language, { dateStyle: 'medium', timeStyle: 'short' }) : never;

  const schedule = [
    t(syncIntervals[profile.intervalMinutes] ?? 'schedule'),
    profile.wifiOnly && t('sync.wifiOnly'),
    profile.chargingOnly && t('sync.chargingOnly'),
  ]
    .filter(Boolean)
    .join(' · ');
  const healthIcons = {
    healthy: [Icon.Cloud, colors.text.success],
    attention: [Icon.CloudAlert, colors.text.error],
    pending: [Icon.CloudUpload, colors.text.warning],
    disabled: [Icon.CloudOff, colors.text.secondary],
  } as const;

  return (
    <BaseLayout
      refresh={profile.serverId ? { page: 'sync', serverId: profile.serverId } : { page: 'connections' }}
      refreshing={isShelvesFetching && Boolean(personalShelf || profile.mappings.length)}
      title={t('nav.sync')}
    >
      {loadingTarget && profile.mappings.length === 0 ? (
        <LoadingState label={t('loading')} />
      ) : !configured ? (
        <EmptyState
          illustration={backupIllustration}
          title={t('sync.setup.title')}
          description={t('sync.setup.help')}
          action={<Button onPress={() => openModal(<DeviceMediaSyncSettingsModal />)}>{t('sync.setup.action')}</Button>}
        />
      ) : (
        <SettingsContent>
          <SettingsPanel>
            <DetailRow>
              <SettingsHeading icon={Icon.CloudUpload} title={t('sync.state')} />
              <Badge variant={statusVariants[runStatus]} accessibilityLiveRegion="polite">
                {t(`sync.status.${runStatus}`)}
              </Badge>
            </DetailRow>
            <CompactStack>
              <DetailRow accessible>
                <SecondaryText>{t(active && runtime.startedAt ? 'sync.started' : 'sync.lastRun')}</SecondaryText>
                <Text.S weight={600}>{formatTimestamp(profile.lastRunAt, t('never'))}</Text.S>
              </DetailRow>
              <DetailRow accessible>
                <SecondaryText>{t('sync.nextRun')}</SecondaryText>
                <Text.S weight={600}>{formatTimestamp(profile.nextRunAt, t('sync.unscheduled'))}</Text.S>
              </DetailRow>
            </CompactStack>

            {active ? (
              <CompactStack>
                {runStatus === 'running' && (
                  <Text.M weight={600}>
                    {t(`sync.activity.${runtime.activity}`)}
                    {album ? ` · ${album}` : ''}
                  </Text.M>
                )}
                <SecondaryText>{formatSyncCounts(t, runtime.summary)}</SecondaryText>
                {['running', 'retrying'].includes(runtime.status) && runtime.limitedExecution && (
                  <SecondaryText>{t('sync.limited')}</SecondaryText>
                )}
              </CompactStack>
            ) : (
              <SyncSummary key={runtime.runId} showBaseline={canEnable} />
            )}
            {runtime.error ? <ErrorMessage>{syncErrorText(t, runtime.error)}</ErrorMessage> : null}

            <ActionRow>
              <RunButton variant="secondary" onPress={() => openModal(<DeviceMediaSyncQueueModal />)}>
                {t('sync.viewQueue')}
              </RunButton>
              {active ? (
                <RunButton variant="secondary" onPress={sync.cancelRun}>
                  {t('sync.cancel')}
                </RunButton>
              ) : (
                <RunButton onPress={() => void sync.syncNow()} disabled={!profile.enabled}>
                  {t('sync.now')}
                </RunButton>
              )}
            </ActionRow>
          </SettingsPanel>

          <SettingsPanel>
            <Switch
              reverse
              accessibilityLabel={t('sync.title')}
              checked={profile.enabled}
              disabled={!profile.enabled && !canEnable}
              onValueChange={(enabled) => void sync.setEnabled(enabled)}
            >
              <SettingsHeading icon={Icon.RefreshCw} title={t('sync.title')} />
            </Switch>
            <Row>
              <ItemDetails>
                <SecondaryText>{t('sync.target')}</SecondaryText>
                <Text.M weight={600}>
                  {server?.label && personalShelf
                    ? t('sync.targetValue', { server: server.label, shelf: personalShelf.name })
                    : loadingTarget
                      ? t('loading')
                      : t('sync.chooseTarget')}
                </Text.M>
                <Row>
                  <Icon.CalendarDays size={16} color={colors.text.secondary} aria-hidden />
                  <SecondaryText style={{ flexShrink: 1 }}>{schedule}</SecondaryText>
                </Row>
              </ItemDetails>
              <IconButton
                icon={Icon.Pencil}
                accessibilityLabel={t('sync.editSettings')}
                disabled={profile.enabled}
                onPress={() => openModal(<DeviceMediaSyncSettingsModal />)}
              />
            </Row>
            {profile.enabled && <SecondaryText>{t('sync.disableToEdit')}</SecondaryText>}
            {needsReview && runtime.error !== 'sync.recoveryReview' && (
              <SecondaryText>{t('sync.recoveryReview')}</SecondaryText>
            )}
          </SettingsPanel>

          {notificationNotice}

          <SettingsPanel>
            <SectionHeader>
              <SettingsHeading icon={Icon.Image} title={t('sync.albums')} count={profile.mappings.length} />
              <IconButton
                icon={Icon.Plus}
                accessibilityLabel={t('sync.addAlbum')}
                disabled={profile.enabled || !profile.personalShelfId}
                onPress={() => openModal(<DeviceMediaSyncAlbumModal />)}
              />
            </SectionHeader>
            {profile.mappings.length === 0 ? (
              <EmptyState compact description={t('sync.emptyHelp')} style={{ padding: 0 }} />
            ) : (
              <CompactStack>
                <SecondaryText>{t('sync.albumHelp')}</SecondaryText>
                {profile.mappings.map((mapping) => {
                  const health =
                    !profile.enabled || runStatus === 'delayed' ? 'disabled' : active ? 'pending' : mapping.status;
                  const [HealthIcon, color] = healthIcons[health];
                  return (
                    <MappingRow key={mapping.id}>
                      <ItemDetails>
                        <WrappingRow
                          accessible
                          accessibilityLabel={t('sync.album.destination', {
                            source: mapping.sourceAlbumTitle,
                            target: mapping.targetAlbumName,
                          })}
                          style={{ rowGap: 0 }}
                        >
                          <Text.M weight={600} numberOfLines={2} style={{ maxWidth: '100%' }}>
                            {mapping.sourceAlbumTitle}
                          </Text.M>
                          <Row style={{ maxWidth: '100%' }}>
                            <Icon.ArrowRight
                              size={16}
                              color={colors.text.secondary}
                              style={{ flexShrink: 0 }}
                              aria-hidden
                            />
                            <Text.M numberOfLines={2} style={{ flexShrink: 1 }}>
                              {mapping.targetAlbumName}
                            </Text.M>
                          </Row>
                        </WrappingRow>
                        <Row>
                          <HealthIcon color={color} size={16} aria-hidden />
                          <Text.S color={color} style={{ flexShrink: 1 }}>
                            {t(`sync.health.${health}`)}
                          </Text.S>
                        </Row>
                        {mapping.lastError ? <ErrorMessage>{syncErrorText(t, mapping.lastError)}</ErrorMessage> : null}
                      </ItemDetails>
                      <IconButton
                        icon={Icon.Trash}
                        tone="secondary"
                        disabled={profile.enabled && mapping.status !== 'attention'}
                        accessibilityLabel={t('sync.album.remove', { album: mapping.sourceAlbumTitle })}
                        onPress={() => void sync.removeMapping(mapping.id)}
                      />
                    </MappingRow>
                  );
                })}
              </CompactStack>
            )}
          </SettingsPanel>
        </SettingsContent>
      )}
      {!configured && notificationNotice}
    </BaseLayout>
  );
};

export default function DeviceMediaSyncRoute() {
  return Platform.OS === 'web' || Platform.isTV ? <Redirect href="/gallery" /> : <SyncPage />;
}
