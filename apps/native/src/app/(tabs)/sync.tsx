import { SyncSummary } from '@/components/SyncSummary';
import backupIllustration from '@/assets/images/backup.png';
import { FormActions, InsetPanel, ItemDetails, SecondaryText, WrappingGrid, WrappingRow } from '@/components/layout';
import { SettingsContent, SettingsPanel } from '@/components/settings-layout';
import { Platform } from 'react-native';
import { Redirect, useIsFocused } from 'expo-router';
import {
  Button,
  EmptyState,
  Icon,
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
import { formatSyncProgress, syncErrorText, syncIntervals } from '@/utils/device-media-sync-text';
import { canEnableDeviceMediaSync, syncDeadlineReached } from '@/utils/device-media-sync-state';

const StatusCell = styled.View`
  flex-grow: 1;
  flex-basis: 45%;
  min-width: 120px;
  max-width: 100%;
  gap: ${theme.spacing[50]};
`;

const MappingCard = styled.View`
  flex-direction: row;
  align-items: center;
  gap: ${theme.spacing[300]};
  padding: ${theme.spacing[300]};
  border-radius: ${theme.radius[300]};
  background-color: ${theme.colors.surface.default};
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
  const canEnable = configured && server?.client.account?.id === profile.accountId;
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

  const healthIcons = {
    healthy: [Icon.Cloud, colors.text.success],
    attention: [Icon.CloudAlert, colors.error.default],
    pending: [Icon.CloudUpload, colors.text.warning],
    disabled: [Icon.CloudOff, colors.text.secondary],
  } as const;

  return (
    <BaseLayout
      refresh={profile.serverId ? { page: 'sync', serverId: profile.serverId } : { page: 'connections' }}
      refreshing={isShelvesFetching && Boolean(personalShelf || profile.mappings.length)}
      title={t('nav.sync')}
    >
      {configured && notificationNotice}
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
            <Switch
              reverse
              accessibilityLabel={t('sync.enabled')}
              checked={profile.enabled}
              disabled={!profile.enabled && !canEnable}
              onValueChange={(enabled) => void sync.setEnabled(enabled)}
            >
              <Text.H3>{t('sync.title')}</Text.H3>
            </Switch>
            <SecondaryText>{t('sync.help')}</SecondaryText>

            <WrappingGrid>
              <StatusCell style={{ flexBasis: '100%' }}>
                <SecondaryText>{t('sync.target')}</SecondaryText>
                <Text.M numberOfLines={2}>
                  {server?.label && personalShelf
                    ? t('sync.targetValue', {
                        server: server.label,
                        shelf: personalShelf.name,
                      })
                    : loadingTarget
                      ? t('loading')
                      : t('sync.chooseTarget')}
                </Text.M>
              </StatusCell>
              {[
                ['sync.nextRun', formatTimestamp(profile.nextRunAt, t('sync.unscheduled'))],
                ['sync.lastRun', formatTimestamp(profile.lastRunAt, t('never'))],
                ['schedule', t(syncIntervals[profile.intervalMinutes] ?? 'schedule')],
                ['sync.state', t(`sync.status.${runStatus}`)],
              ].map(([label, value]) => (
                <StatusCell key={label}>
                  <SecondaryText>{t(label)}</SecondaryText>
                  <Text.M>{value}</Text.M>
                </StatusCell>
              ))}
            </WrappingGrid>

            {['running', 'retrying'].includes(runtime.status) && runtime.limitedExecution ? (
              <SecondaryText>{t('sync.limited')}</SecondaryText>
            ) : null}
            {runtime.error ? <Text.S color={colors.error.default}>{syncErrorText(t, runtime.error)}</Text.S> : null}
            {active ? (
              <SecondaryText>
                {formatSyncProgress(t, runtime)}
                {album && runStatus === 'running' ? ` · ${album}` : ''}
              </SecondaryText>
            ) : null}

            <FormActions>
              <Button
                variant="secondary"
                disabled={profile.enabled}
                onPress={() => openModal(<DeviceMediaSyncSettingsModal />)}
              >
                {t('nav.settings')}
              </Button>
              <Button variant="secondary" onPress={() => openModal(<DeviceMediaSyncQueueModal />)}>
                {t('sync.viewQueue')}
              </Button>
              {active ? (
                <Button variant="secondary" onPress={sync.cancelRun}>
                  {t('sync.cancel')}
                </Button>
              ) : null}
              <Button onPress={() => void sync.syncNow()} disabled={!profile.enabled || active}>
                {t('sync.now')}
              </Button>
            </FormActions>
            {profile.enabled ? <SecondaryText>{t('sync.disableToEdit')}</SecondaryText> : null}
          </SettingsPanel>

          {!active && <SyncSummary key={runtime.runId} showBaseline={canEnable} />}

          <SettingsPanel>
            <WrappingRow style={{ justifyContent: 'space-between' }}>
              <Text.H3>{t('sync.albums')}</Text.H3>
              <Button
                variant="secondary"
                disabled={profile.enabled || !profile.personalShelfId}
                onPress={() => openModal(<DeviceMediaSyncAlbumModal />)}
              >
                {t('sync.addAlbum')}
              </Button>
            </WrappingRow>
            {profile.mappings.length > 0 && <SecondaryText>{t('sync.albumHelp')}</SecondaryText>}

            {profile.mappings.length === 0 ? (
              <InsetPanel>
                <Text.M weight={600}>{t('sync.empty')}</Text.M>
                <SecondaryText>{t('sync.emptyHelp')}</SecondaryText>
              </InsetPanel>
            ) : (
              profile.mappings.map((mapping) => {
                const health =
                  !profile.enabled || runStatus === 'delayed' ? 'disabled' : active ? 'pending' : mapping.status;
                const [HealthIcon, color] = healthIcons[health];
                const label = t(`sync.health.${health}`);
                return (
                  <MappingCard key={mapping.id}>
                    <HealthIcon color={color} size={22} accessibilityLabel={label} />
                    <ItemDetails>
                      <Text.M weight={600} numberOfLines={1}>
                        {mapping.sourceAlbumTitle}
                      </Text.M>
                      <SecondaryText numberOfLines={2}>
                        {t('sync.album.destination', { album: mapping.targetAlbumName })}
                      </SecondaryText>
                      <SecondaryText>{label}</SecondaryText>
                      {mapping.lastError ? (
                        <Text.S color={colors.error.default}>{syncErrorText(t, mapping.lastError)}</Text.S>
                      ) : null}
                    </ItemDetails>
                    <Button
                      isIcon
                      variant="tertiary"
                      disabled={profile.enabled && mapping.status !== 'attention'}
                      accessibilityLabel={t('sync.album.remove', {
                        album: mapping.sourceAlbumTitle,
                      })}
                      onPress={() => void sync.removeMapping(mapping.id)}
                    >
                      <Icon.Trash color={colors.text.secondary} aria-hidden />
                    </Button>
                  </MappingCard>
                );
              })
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
