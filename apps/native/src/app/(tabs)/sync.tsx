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
import {
  canEnableDeviceMediaSync,
  type DeviceMediaSyncMappingHealth,
  type DeviceMediaSyncRunStatus,
} from '@/utils/device-media-sync-state';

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
  const profile = sync.profile;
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
  const active = ['running', 'retrying', 'waiting', 'interrupted'].includes(sync.runtime.status);
  const due = profile.enabled && profile.nextRunAt !== null && profile.nextRunAt <= Date.now();
  const runStatus: DeviceMediaSyncRunStatus =
    due && !active && sync.runtime.status !== 'failed' ? 'delayed' : sync.runtime.status;
  const canEnable = canEnableDeviceMediaSync(profile) && server?.client.account?.id === profile.accountId;
  const album =
    sync.runtime.activity === 'placing' || sync.runtime.activity === 'scanning'
      ? profile.mappings[sync.runtime.mappingIndex - 1]?.sourceAlbumTitle
      : null;
  const configured = Boolean(profile.serverId && profile.accountId && profile.personalShelfId);
  const notificationNotice = notificationPermission?.status === 'denied' && (
    <PermissionNotice description={t('sync.notificationsOff')} />
  );
  const loadingTarget = configured && !personalShelf && isShelvesFetching;
  const formatTimestamp = (value: number | null, never: string) =>
    value ? new Date(value).toLocaleString(i18n.language, { dateStyle: 'medium', timeStyle: 'short' }) : never;

  const healthIcon = (health: DeviceMediaSyncMappingHealth) => {
    if (health === 'healthy') {
      return <Icon.Cloud color={colors.text.success} size={22} accessibilityLabel={t('sync.health.healthy')} />;
    }
    if (health === 'attention') {
      return <Icon.CloudAlert color={colors.error.default} size={22} accessibilityLabel={t('needsAttention')} />;
    }
    if (health === 'pending') {
      return <Icon.CloudUpload color={colors.text.warning} size={22} accessibilityLabel={t('sync.health.pending')} />;
    }
    return <Icon.CloudOff color={colors.text.secondary} size={22} accessibilityLabel={t('sync.health.disabled')} />;
  };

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
              <StatusCell>
                <SecondaryText>{t('sync.nextRun')}</SecondaryText>
                <Text.M>{formatTimestamp(profile.nextRunAt, t('sync.unscheduled'))}</Text.M>
              </StatusCell>
              <StatusCell>
                <SecondaryText>{t('sync.lastRun')}</SecondaryText>
                <Text.M>{formatTimestamp(profile.lastRunAt, t('never'))}</Text.M>
              </StatusCell>
              <StatusCell>
                <SecondaryText>{t('schedule')}</SecondaryText>
                <Text.M>{t(syncIntervals[profile.intervalMinutes] ?? 'schedule')}</Text.M>
              </StatusCell>
              <StatusCell>
                <SecondaryText>{t('sync.state')}</SecondaryText>
                <Text.M>{t(`sync.status.${runStatus}`)}</Text.M>
              </StatusCell>
            </WrappingGrid>

            {['running', 'retrying'].includes(sync.runtime.status) && sync.runtime.limitedExecution ? (
              <SecondaryText>{t('sync.limited')}</SecondaryText>
            ) : null}
            {sync.runtime.error ? (
              <Text.S color={colors.error.default}>{syncErrorText(t, sync.runtime.error)}</Text.S>
            ) : null}
            {active ? (
              <SecondaryText>
                {formatSyncProgress(t, sync.runtime)}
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

          {!active && <SyncSummary key={sync.runtime.runId} showBaseline={canEnable} />}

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
                const health: DeviceMediaSyncMappingHealth =
                  !profile.enabled || runStatus === 'delayed' ? 'disabled' : active ? 'pending' : mapping.status;
                return (
                  <MappingCard key={mapping.id}>
                    {healthIcon(health)}
                    <ItemDetails>
                      <Text.M weight={600} numberOfLines={1}>
                        {mapping.sourceAlbumTitle}
                      </Text.M>
                      <SecondaryText numberOfLines={2}>
                        {t('sync.album.destination', { album: mapping.targetAlbumName })}
                      </SecondaryText>
                      <SecondaryText>{t(`sync.health.${health}`)}</SecondaryText>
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
