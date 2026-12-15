import { ActionRow, ItemDetails, SecondaryText, Section, SectionHeader, WrappingGrid } from '@/components/layout';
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
import { useGroupList } from '@/hooks/useGroupList';
import { useForegroundValue } from '@/hooks/useForegroundValue';
import { readSyncNotificationPermission } from '@/lib/device-media-sync-notifications';
import { useDeviceMediaSync } from '@/providers/DeviceMediaSyncProvider';
import { useServerContext } from '@/providers/ServerProvider';
import { formatSyncProgress, syncErrorText } from '@/utils/device-media-sync-text';
import { type DeviceMediaSyncMappingHealth, type DeviceMediaSyncRunStatus } from '@/utils/device-media-sync-state';
import { canEnableDeviceMediaSync, canRemoveDeviceMediaSyncMapping } from '@/utils/device-media-sync-state';

const intervalLabelKeyByMinutes: Record<number, 'sync.sixHours' | 'sync.twelveHours' | 'sync.daily' | 'sync.weekly'> = {
  360: 'sync.sixHours',
  720: 'sync.twelveHours',
  1440: 'sync.daily',
  10080: 'sync.weekly',
};

const Page = styled.View`
  gap: ${theme.spacing[400]};
`;

const Hero = styled.View`
  gap: ${theme.spacing[300]};
  padding: ${theme.spacing[400]};
  border: ${theme.borderWeight[25]} solid ${theme.colors.neutral.base};
  border-radius: ${theme.radius[400]};
  background-color: ${theme.colors.surface.medium};
`;

const HeaderRow = styled.View`
  flex-direction: row;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: ${theme.spacing[300]};
`;

const TitleBlock = styled.View`
  flex: 1;
  min-width: 220px;
  gap: ${theme.spacing[100]};
`;

const Muted = styled(Text.M)`
  color: ${theme.colors.text.secondary};
`;

const StatusCell = styled.View`
  flex: 1;
  min-width: 150px;
  gap: ${theme.spacing[50]};
`;

const MappingCard = styled.View`
  flex-direction: row;
  align-items: center;
  gap: ${theme.spacing[300]};
  padding: ${theme.spacing[300]};
  border: ${theme.borderWeight[25]} solid ${theme.colors.neutral.base};
  border-radius: ${theme.radius[300]};
  background-color: ${theme.colors.surface.weak};
`;

const EmptyPanel = styled.View`
  gap: ${theme.spacing[200]};
  padding: ${theme.spacing[400]};
  border: ${theme.borderWeight[25]} dashed ${theme.colors.neutral.base};
  border-radius: ${theme.radius[300]};
`;

const formatTimestamp = (value: number | null, never: string) => (value ? new Date(value).toLocaleString() : never);

const SyncPage = () => {
  const { t } = useTranslation();
  const colors = useThemeColors();
  const { openModal } = useModal();
  const { servers } = useServerContext();
  const sync = useDeviceMediaSync();
  const profile = sync.profile;
  const focused = useIsFocused();
  const notificationPermission = useForegroundValue(readSyncNotificationPermission, focused);
  const { groups, isGroupsFetching } = useGroupList({
    enabled: focused && !!profile.serverId,
    includeAllServers: true,
    serverId: profile.serverId,
  });
  const server = servers.find((candidate) => candidate.id === profile.serverId);
  const personalGroup = groups.find(
    (group) => group.serverId === profile.serverId && group.id === profile.personalGroupId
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
  const configured = Boolean(profile.serverId && profile.accountId && profile.personalGroupId);
  const loadingTarget = configured && !personalGroup && isGroupsFetching;

  const healthIcon = (health: DeviceMediaSyncMappingHealth) => {
    if (health === 'healthy') {
      return <Icon.Cloud color={colors.success.default} size={22} accessibilityLabel={t('sync.health.healthy')} />;
    }
    if (health === 'attention') {
      return <Icon.CloudAlert color={colors.error.default} size={22} accessibilityLabel={t('needsAttention')} />;
    }
    if (health === 'pending') {
      return (
        <Icon.CloudUpload color={colors.warning.default} size={22} accessibilityLabel={t('sync.health.pending')} />
      );
    }
    return <Icon.CloudOff color={colors.text.secondary} size={22} accessibilityLabel={t('sync.health.disabled')} />;
  };

  return (
    <BaseLayout
      refresh={profile.serverId ? { page: 'sync', serverId: profile.serverId } : { page: 'connections' }}
      refreshing={isGroupsFetching && Boolean(personalGroup || profile.mappings.length)}
      header={<Text.H1>{t('nav.sync')}</Text.H1>}
    >
      {notificationPermission?.status === 'denied' ? (
        <PermissionNotice description={t('sync.notificationsOff')} />
      ) : null}
      {loadingTarget && profile.mappings.length === 0 ? (
        <LoadingState label={t('loading')} />
      ) : !configured ? (
        <EmptyState
          title={t('sync.setup.title')}
          description={t('sync.setup.help')}
          action={<Button onPress={() => openModal(<DeviceMediaSyncSettingsModal />)}>{t('sync.setup.action')}</Button>}
        />
      ) : (
        <Page>
          <Hero>
            <HeaderRow>
              <TitleBlock>
                <Text.H2>{t('sync.title')}</Text.H2>
                <Muted>{t('sync.help')}</Muted>
              </TitleBlock>
              <Switch
                hideLabel
                label={t('sync.enabled')}
                checked={profile.enabled}
                disabled={!profile.enabled && !canEnable}
                onValueChange={(enabled) => void sync.setEnabled(enabled)}
              />
            </HeaderRow>

            <WrappingGrid>
              <StatusCell>
                <SecondaryText>{t('sync.target')}</SecondaryText>
                <Text.M numberOfLines={2}>
                  {server?.label && personalGroup
                    ? t('sync.targetValue', {
                        server: server.label,
                        group: personalGroup.name,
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
                <Text.M>{t(intervalLabelKeyByMinutes[profile.intervalMinutes] ?? 'schedule')}</Text.M>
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
            {active || sync.runtime.status === 'canceled' ? (
              <SecondaryText>
                {formatSyncProgress(t, sync.runtime)}
                {album && runStatus === 'running' ? ` · ${album}` : ''}
              </SecondaryText>
            ) : null}

            <ActionRow>
              <Button
                variant="secondary"
                disabled={profile.enabled}
                onPress={() => openModal(<DeviceMediaSyncSettingsModal />)}
              >
                {t('nav.settings')}
              </Button>
              <Button onPress={() => void sync.syncNow()} disabled={!profile.enabled || active}>
                {t('sync.now')}
              </Button>
              <Button variant="secondary" onPress={() => openModal(<DeviceMediaSyncQueueModal />)}>
                {t('sync.viewQueue')}
              </Button>
              {active ? (
                <Button variant="secondary" onPress={sync.cancelRun}>
                  {t('sync.cancel')}
                </Button>
              ) : null}
            </ActionRow>
            {profile.enabled ? <SecondaryText>{t('sync.disableToEdit')}</SecondaryText> : null}
          </Hero>

          <Section>
            <SectionHeader>
              <TitleBlock>
                <Text.H2>{t('sync.albums')}</Text.H2>
                <SecondaryText>{t('sync.albumHelp')}</SecondaryText>
              </TitleBlock>
              <Button
                variant="secondary"
                disabled={profile.enabled || !profile.personalGroupId}
                onPress={() => openModal(<DeviceMediaSyncAlbumModal />)}
              >
                {t('sync.addAlbum')}
              </Button>
            </SectionHeader>

            {profile.mappings.length === 0 ? (
              <EmptyPanel>
                <Text.M weight={600}>{t('sync.empty')}</Text.M>
                <SecondaryText>{t('sync.emptyHelp')}</SecondaryText>
              </EmptyPanel>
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
                      variant="tertiary"
                      disabled={!canRemoveDeviceMediaSyncMapping(profile.enabled, mapping.status)}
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
          </Section>

          {!active && profile.lastResult && sync.runtime.status !== 'canceled' ? (
            <Section>
              <Text.H2>{t('sync.lastResult')}</Text.H2>
              <WrappingGrid>
                {(
                  [
                    ['uploaded', profile.lastResult.uploaded],
                    ['deduplicated', profile.lastResult.deduplicated],
                    ['collisionsKept', profile.lastResult.collisionsKept],
                    ['collisionsSkipped', profile.lastResult.collisionsSkipped],
                    ['excluded', profile.lastResult.excluded],
                    ['failed', profile.lastResult.failed],
                    ['uncertain', profile.lastResult.uncertain],
                    ['canceled', profile.lastResult.canceled],
                    ['pending', profile.lastResult.pending],
                    ['missingPlacements', profile.lastResult.missingPlacements],
                    ['incompleteScopes', profile.lastResult.incompleteScopes],
                  ] as const
                ).map(([key, value]) => (
                  <StatusCell key={key}>
                    <SecondaryText>{t(`sync.result.${key}`)}</SecondaryText>
                    <Text.M>{value}</Text.M>
                  </StatusCell>
                ))}
              </WrappingGrid>
              {canEnable && sync.baseline ? (
                <SecondaryText>
                  {t('sync.baseline', {
                    ...sync.baseline,
                    firstDigestMs: sync.baseline.firstDigestMs ?? '—',
                    firstProgressMs: sync.baseline.firstProgressMs ?? '—',
                  })}
                  {sync.baseline.windows.map((window) => '\n' + t('sync.baselineWindow', window))}
                </SecondaryText>
              ) : null}
            </Section>
          ) : null}
        </Page>
      )}
    </BaseLayout>
  );
};

export default function DeviceMediaSyncRoute() {
  return Platform.OS === 'web' || Platform.isTV ? <Redirect href="/gallery" /> : <SyncPage />;
}
