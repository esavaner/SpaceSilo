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
import { DeviceMediaSyncAlbumModal } from '@/components/modals/DeviceMediaSyncAlbum.modal';
import { DeviceMediaSyncQueueModal } from '@/components/modals/DeviceMediaSyncQueue.modal';
import { DeviceMediaSyncSettingsModal } from '@/components/modals/DeviceMediaSyncSettings.modal';
import { useGroupList } from '@/hooks/useGroupList';
import { useDeviceMediaSync } from '@/providers/DeviceMediaSyncProvider';
import { useServerContext } from '@/providers/ServerProvider';
import { formatSyncProgress, syncErrorText } from '@/utils/device-media-sync-text';
import { type DeviceMediaSyncMappingHealth, type DeviceMediaSyncRunStatus } from '@/utils/device-media-sync-state';
import { canEnableDeviceMediaSync, canRemoveDeviceMediaSyncMapping } from '@/utils/device-media-sync-state';

const intervalLabelKeyByMinutes: Record<number, 'every6Hours' | 'every12Hours' | 'everyDay' | 'everyWeek'> = {
  360: 'every6Hours',
  720: 'every12Hours',
  1440: 'everyDay',
  10080: 'everyWeek',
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

const SmallMuted = styled(Text.S)`
  color: ${theme.colors.text.secondary};
`;

const StatusGrid = styled.View`
  flex-direction: row;
  flex-wrap: wrap;
  gap: ${theme.spacing[300]};
`;

const StatusCell = styled.View`
  flex: 1;
  min-width: 150px;
  gap: ${theme.spacing[50]};
`;

const ActionRow = styled.View`
  flex-direction: row;
  flex-wrap: wrap;
  gap: ${theme.spacing[200]};
`;

const Section = styled.View`
  gap: ${theme.spacing[300]};
`;

const SectionHeader = styled.View`
  flex-direction: row;
  align-items: center;
  justify-content: space-between;
  gap: ${theme.spacing[300]};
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

const MappingDetails = styled.View`
  flex: 1;
  min-width: 0;
  gap: ${theme.spacing[50]};
`;

const EmptyPanel = styled.View`
  gap: ${theme.spacing[200]};
  padding: ${theme.spacing[400]};
  border: ${theme.borderWeight[25]} dashed ${theme.colors.neutral.base};
  border-radius: ${theme.radius[300]};
`;

const Summary = styled.View`
  flex-direction: row;
  flex-wrap: wrap;
  gap: ${theme.spacing[300]};
`;

const formatTimestamp = (value: number | null, never: string) => (value ? new Date(value).toLocaleString() : never);

const SyncPage = () => {
  const { t } = useTranslation();
  const colors = useThemeColors();
  const { openModal } = useModal();
  const { servers } = useServerContext();
  const sync = useDeviceMediaSync();
  const profile = sync.profile;
  const { groups, isGroupsFetching } = useGroupList({
    enabled: useIsFocused() && !!profile.serverId,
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
      return (
        <Icon.Cloud
          color={colors.success.default}
          size={22}
          accessibilityLabel={t('deviceMedia.sync.health.healthy')}
        />
      );
    }
    if (health === 'attention') {
      return <Icon.CloudAlert color={colors.error.default} size={22} accessibilityLabel={t('needsAttention')} />;
    }
    if (health === 'pending') {
      return (
        <Icon.CloudUpload
          color={colors.warning.default}
          size={22}
          accessibilityLabel={t('deviceMedia.sync.health.pending')}
        />
      );
    }
    return (
      <Icon.CloudOff
        color={colors.text.secondary}
        size={22}
        accessibilityLabel={t('deviceMedia.sync.health.disabled')}
      />
    );
  };

  return (
    <BaseLayout
      refresh={profile.serverId ? { page: 'sync', serverId: profile.serverId } : { page: 'connections' }}
      refreshing={isGroupsFetching && Boolean(personalGroup || profile.mappings.length)}
      header={<Text.H1>{t('navigation.sync')}</Text.H1>}
    >
      {loadingTarget && profile.mappings.length === 0 ? (
        <LoadingState label={t('common.status.loading')} />
      ) : !configured ? (
        <EmptyState
          title={t('deviceMedia.sync.setup.title')}
          description={t('deviceMedia.sync.setup.description')}
          action={
            <Button onPress={() => openModal(<DeviceMediaSyncSettingsModal />)}>
              {t('deviceMedia.sync.setup.action')}
            </Button>
          }
        />
      ) : (
        <Page>
          <Hero>
            <HeaderRow>
              <TitleBlock>
                <Text.H2>{t('deviceMedia.sync.title')}</Text.H2>
                <Muted>{t('deviceMedia.sync.description')}</Muted>
              </TitleBlock>
              <Switch
                hideLabel
                label={t('deviceMedia.sync.enabled')}
                checked={profile.enabled}
                disabled={!profile.enabled && !canEnable}
                onValueChange={(enabled) => void sync.setEnabled(enabled)}
              />
            </HeaderRow>

            <StatusGrid>
              <StatusCell>
                <SmallMuted>{t('deviceMedia.sync.target')}</SmallMuted>
                <Text.M numberOfLines={2}>
                  {server?.label && personalGroup
                    ? t('deviceMedia.sync.targetValue', {
                        server: server.label,
                        group: personalGroup.name,
                      })
                    : loadingTarget
                      ? t('common.status.loading')
                      : t('deviceMedia.sync.notConfigured')}
                </Text.M>
              </StatusCell>
              <StatusCell>
                <SmallMuted>{t('deviceMedia.sync.nextRun')}</SmallMuted>
                <Text.M>{formatTimestamp(profile.nextRunAt, t('notScheduled'))}</Text.M>
              </StatusCell>
              <StatusCell>
                <SmallMuted>{t('deviceMedia.sync.lastRun')}</SmallMuted>
                <Text.M>{formatTimestamp(profile.lastRunAt, t('never'))}</Text.M>
              </StatusCell>
              <StatusCell>
                <SmallMuted>{t('schedule')}</SmallMuted>
                <Text.M>{t(intervalLabelKeyByMinutes[profile.intervalMinutes] ?? 'schedule')}</Text.M>
              </StatusCell>
              <StatusCell>
                <SmallMuted>{t('deviceMedia.sync.runState')}</SmallMuted>
                <Text.M>{t(`deviceMedia.sync.states.${runStatus}`)}</Text.M>
              </StatusCell>
            </StatusGrid>

            {['running', 'retrying'].includes(sync.runtime.status) && sync.runtime.limitedExecution ? (
              <SmallMuted>{t('deviceMedia.sync.limitedExecution')}</SmallMuted>
            ) : null}
            {sync.runtime.error ? (
              <Text.S color={colors.error.default}>{syncErrorText(t, sync.runtime.error)}</Text.S>
            ) : null}
            {active || sync.runtime.status === 'canceled' ? (
              <SmallMuted>
                {formatSyncProgress(t, sync.runtime)}
                {album && runStatus === 'running' ? ` · ${album}` : ''}
              </SmallMuted>
            ) : null}

            <ActionRow>
              <Button
                variant="secondary"
                disabled={profile.enabled}
                onPress={() => openModal(<DeviceMediaSyncSettingsModal />)}
              >
                {t('settingsLabel')}
              </Button>
              <Button onPress={() => void sync.syncNow()} disabled={!profile.enabled || active}>
                {t('deviceMedia.sync.actions.syncNow')}
              </Button>
              <Button variant="secondary" onPress={() => openModal(<DeviceMediaSyncQueueModal />)}>
                {t('deviceMedia.sync.actions.viewQueue')}
              </Button>
              {active ? (
                <Button variant="secondary" onPress={sync.cancelRun}>
                  {t('deviceMedia.sync.actions.cancelRun')}
                </Button>
              ) : null}
            </ActionRow>
            {profile.enabled ? <SmallMuted>{t('deviceMedia.sync.disableToEdit')}</SmallMuted> : null}
          </Hero>

          <Section>
            <SectionHeader>
              <TitleBlock>
                <Text.H2>{t('deviceMedia.sync.mappings')}</Text.H2>
                <SmallMuted>{t('deviceMedia.sync.mappingHelp')}</SmallMuted>
              </TitleBlock>
              <Button
                variant="secondary"
                disabled={profile.enabled || !profile.personalGroupId}
                onPress={() => openModal(<DeviceMediaSyncAlbumModal />)}
              >
                {t('addSyncAlbum')}
              </Button>
            </SectionHeader>

            {profile.mappings.length === 0 ? (
              <EmptyPanel>
                <Text.M weight={600}>{t('deviceMedia.sync.noMappingsTitle')}</Text.M>
                <SmallMuted>{t('deviceMedia.sync.noMappingsDescription')}</SmallMuted>
              </EmptyPanel>
            ) : (
              profile.mappings.map((mapping) => {
                const health: DeviceMediaSyncMappingHealth =
                  !profile.enabled || runStatus === 'delayed' ? 'disabled' : active ? 'pending' : mapping.status;
                return (
                  <MappingCard key={mapping.id}>
                    {healthIcon(health)}
                    <MappingDetails>
                      <Text.M weight={600} numberOfLines={1}>
                        {mapping.sourceAlbumTitle}
                      </Text.M>
                      <SmallMuted numberOfLines={2}>
                        {t('deviceMedia.sync.mapping.destinationLine', { album: mapping.targetAlbumName })}
                      </SmallMuted>
                      <SmallMuted>{t(`deviceMedia.sync.health.${health}`)}</SmallMuted>
                      {mapping.lastError ? (
                        <Text.S color={colors.error.default}>{syncErrorText(t, mapping.lastError)}</Text.S>
                      ) : null}
                    </MappingDetails>
                    <Button
                      variant="tertiary"
                      disabled={!canRemoveDeviceMediaSyncMapping(profile.enabled, mapping.status)}
                      accessibilityLabel={t('deviceMedia.sync.mapping.removeLabel', {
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
              <Text.H2>{t('deviceMedia.sync.lastResult')}</Text.H2>
              <Summary>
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
                    <SmallMuted>{t(`deviceMedia.sync.results.${key}`)}</SmallMuted>
                    <Text.M>{value}</Text.M>
                  </StatusCell>
                ))}
              </Summary>
              {canEnable && sync.baseline ? (
                <SmallMuted>
                  {t('deviceMedia.sync.baseline', {
                    ...sync.baseline,
                    firstDigestMs: sync.baseline.firstDigestMs ?? '—',
                    firstProgressMs: sync.baseline.firstProgressMs ?? '—',
                  })}
                  {sync.baseline.windows.map((window) => '\n' + t('deviceMedia.sync.baselineWindow', window))}
                </SmallMuted>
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
