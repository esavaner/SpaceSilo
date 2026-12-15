import { SummaryCard } from '@/components/SummaryCard';
import {
  WrappingRow,
  CompactStack,
  SecondaryText,
  Section,
  SectionHeader,
  TitleDetails,
  WrappingGrid,
} from '@/components/layout';
import { useIsFocused } from 'expo-router';
import { useEffect, useState } from 'react';
import { useWindowDimensions } from 'react-native';
import {
  sanitizeServerKey,
  type BackupResponse,
  type CreateBackupRequest,
  type UpdateBackupRequest,
} from '@repo/shared/common';
import { fileSize } from '@/utils/common';
import { getListState } from '@/utils/list-state';
import {
  Badge,
  Button,
  EmptyState,
  Icon,
  Input,
  InputInfo,
  LoadingState,
  Select,
  Text,
  theme,
} from '@repo/shared/native';
import { useQueryClient } from '@tanstack/react-query';
import styled from 'styled-components/native';
import { ApiError, ServerType } from '@/api/_client';
import { LocalMessageError, tApiErr, translateDescriptor } from '@/i18n/translate';
import { BaseLayout, BaseLayoutHeaderActions } from '@/components/base-layout';
import { ServerErrors } from '@/components/ServerErrors';
import { useServerQueries } from '@/hooks/useServerQueries';
import { toast } from '@repo/shared/native/toast';
import { type ServerConnectionWithClient, useServerContext } from '@/providers/ServerProvider';
import { createId } from '@/utils/common';
import { useTranslation } from 'react-i18next';

const MutedText = styled(Text.M)`
  color: ${theme.colors.text.secondary};
`;
const CaptionText = styled(Text.Caption)`
  color: ${theme.colors.text.secondary};
`;
const ServerSummary = styled.View`
  padding: ${theme.spacing[300]};
  border: 1px solid ${theme.colors.neutral.base};
  border-radius: ${theme.radius[300]};
  background-color: ${theme.colors.surface.weak};
`;
const MediaOption = styled.Pressable<{ $selected: boolean }>`
  flex: 1;
  min-width: 140px;
  padding: ${theme.spacing[300]} ${theme.spacing[400]};
  border: 1px solid ${({ $selected }) => ($selected ? theme.colors.primary.default : theme.colors.neutral.base)};
  border-radius: ${theme.radius[300]};
  background-color: ${({ $selected }) => ($selected ? theme.colors.surface.medium : theme.colors.surface.weak)};
`;
const OptionTitle = styled(Text.M)`
  font-weight: 600;
`;
const SourceTitle = styled(Text.M)`
  flex-shrink: 1;
  font-size: ${theme.fontSize.lg};
  font-weight: 600;
`;
const FormActions = styled.View`
  flex-direction: row;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: ${theme.spacing[300]};
`;
const BackupList = styled.View`
  flex-direction: row;
  flex-wrap: wrap;
  align-items: flex-start;
  gap: ${theme.spacing[300]};
`;
const BackupCard = styled.View`
  padding: ${theme.spacing[400]};
  border: 1px solid ${theme.colors.neutral.base};
  border-radius: ${theme.radius[400]};
  background-color: ${theme.colors.surface.medium};
`;
const CardHeader = styled.View`
  flex-direction: row;
  align-items: flex-start;
  justify-content: space-between;
  gap: ${theme.spacing[300]};
`;
const CardMain = styled.View`
  flex: 1;
  gap: ${theme.spacing[200]};
`;
const CardDetails = styled.View`
  gap: ${theme.spacing[300]};
  margin-top: ${theme.spacing[400]};
`;
const InfoPanel = styled.View`
  gap: ${theme.spacing[200]};
  margin-top: ${theme.spacing[400]};
  padding: ${theme.spacing[300]};
  border: 1px solid ${theme.colors.neutral.base};
  border-radius: ${theme.radius[300]};
  background-color: ${theme.colors.surface.weak};
`;
const TriggerRow = styled.View`
  flex-direction: row;
  gap: ${theme.spacing[300]};
  margin-top: ${theme.spacing[400]};
`;

type BackupListItem = BackupResponse & {
  serverId: string;
};

const DEFAULT_SCHEDULE = '0 2 * * *';

const normalizeBaseUrl = (value: string) => value.trim().replace(/\/+$/, '');

const getServerKey = (server: ServerConnectionWithClient) => {
  try {
    return sanitizeServerKey(new URL(server.baseUrl).host);
  } catch {
    return sanitizeServerKey(server.label || server.baseUrl || server.id);
  }
};

const formatDateTime = (value: string | Date | null | undefined, language: string, fallback: string) =>
  value ? new Date(value).toLocaleString(language) : fallback;

const compareBackups = (left: BackupListItem, right: BackupListItem) => {
  const updated = +new Date(right.updatedAt) - +new Date(left.updatedAt);
  return updated === 0 ? right.id.localeCompare(left.id) : updated;
};

export default function BackupsPage() {
  const { i18n, t } = useTranslation();
  const { width } = useWindowDimensions();
  const queryClient = useQueryClient();
  const { filteredServers } = useServerContext();
  const adminServers = filteredServers.filter(
    (server) => server.type === ServerType.CORE && server.client.account?.role === 'admin'
  );

  const [editingBackupId, setEditingBackupId] = useState<string | null>(null);
  const [selectedSourceId, setSelectedSourceId] = useState('');
  const [selectedDestinationId, setSelectedDestinationId] = useState('');
  const [schedule, setSchedule] = useState(DEFAULT_SCHEDULE);
  const [copyPhotos, setCopyPhotos] = useState(false);
  const [copyFiles, setCopyFiles] = useState(false);
  const [copyNotes, setCopyNotes] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const [invalidSchedule, setInvalidSchedule] = useState<string>();

  const {
    data: backupItems,
    isFetching,
    errors: backupErrors,
  } = useServerQueries({
    resource: 'backups',
    enabled: useIsFocused(),
    servers: adminServers,
    queryFn: (server) => server.client.backups.findAll(),
  });
  const backups = [...backupItems].sort(compareBackups);

  const outgoingBackups = backups.filter((backup) => backup.direction === 'outgoing');
  const listState = getListState(outgoingBackups.length, isFetching);
  const incomingByPairId = new Map(
    backups.filter((backup) => backup.direction === 'incoming').map((backup) => [backup.pairId, backup])
  );
  const currentEditingBackup = editingBackupId
    ? (outgoingBackups.find((backup) => backup.id === editingBackupId) ?? null)
    : null;
  const hasMediaSelection = copyPhotos || copyFiles || copyNotes;
  const selectedSourceServer = adminServers.find((server) => server.id === selectedSourceId) ?? null;
  const selectedDestinationServer = adminServers.find((server) => server.id === selectedDestinationId) ?? null;
  const columnCount = width > 1480 ? 3 : width > 980 ? 2 : 1;
  const availableWidth = Math.min(Math.max(width - 32, 280), 1360);
  const columnGap = 12;
  const cardWidth = columnCount === 1 ? availableWidth : (availableWidth - columnGap * (columnCount - 1)) / columnCount;

  useEffect(() => {
    if (editingBackupId) {
      return;
    }

    const first = adminServers[0];
    if (!first) {
      setSelectedSourceId('');
      setSelectedDestinationId('');
      return;
    }

    if (!adminServers.some((server) => server.id === selectedSourceId)) {
      setSelectedSourceId(first.id);
    }

    if (
      !adminServers.some((server) => server.id === selectedDestinationId) ||
      selectedDestinationId === selectedSourceId
    ) {
      const fallbackDestination =
        adminServers.find((server) => server.id !== (selectedSourceId || first.id)) ?? adminServers[1];
      setSelectedDestinationId(fallbackDestination?.id ?? '');
    }
  }, [adminServers, editingBackupId, selectedDestinationId, selectedSourceId]);

  const resetForm = () => {
    setSubmitted(false);
    setInvalidSchedule(undefined);
    const first = adminServers[0];
    const second = adminServers.find((server) => server.id !== first?.id) ?? adminServers[1];
    setEditingBackupId(null);
    setSelectedSourceId(first?.id ?? '');
    setSelectedDestinationId(second?.id ?? '');
    setSchedule(DEFAULT_SCHEDULE);
    setCopyPhotos(false);
    setCopyFiles(false);
    setCopyNotes(false);
  };

  const findServerByBaseUrl = (baseUrl: string) => {
    const normalized = normalizeBaseUrl(baseUrl);
    return adminServers.find((server) => normalizeBaseUrl(server.baseUrl) === normalized) ?? null;
  };

  const resolveOutgoingTargets = (backup: BackupListItem) => {
    const incoming = incomingByPairId.get(backup.pairId);
    return {
      sourceServer:
        adminServers.find((server) => server.id === backup.serverId) ?? findServerByBaseUrl(backup.sourceServerBaseUrl),
      destinationServer: findServerByBaseUrl(backup.destinationServerBaseUrl),
      sourceConfigId: backup.id,
      destinationConfigId: incoming?.id ?? backup.remoteConfigId ?? null,
      incoming,
    };
  };

  const buildPayload = (
    sourceServer: ServerConnectionWithClient,
    destinationServer: ServerConnectionWithClient,
    overrides: UpdateBackupRequest = {}
  ) => ({
    schedule: schedule.trim(),
    copyPhotos,
    copyFiles,
    copyNotes,
    sourceServerLabel: sourceServer.label,
    sourceServerBaseUrl: sourceServer.baseUrl,
    sourceServerKey: getServerKey(sourceServer),
    destinationServerLabel: destinationServer.label,
    destinationServerBaseUrl: destinationServer.baseUrl,
    destinationServerKey: getServerKey(destinationServer),
    ...overrides,
  });

  const refreshBackups = () => queryClient.invalidateQueries({ queryKey: ['backups'] });

  const updatePair = async (backup: BackupListItem, overrides: UpdateBackupRequest, errorKey: string) => {
    const { sourceServer, destinationServer, sourceConfigId, destinationConfigId } = resolveOutgoingTargets(backup);
    if (!sourceServer || !destinationServer || !sourceConfigId || !destinationConfigId) {
      throw new LocalMessageError(errorKey);
    }

    const payload = buildPayload(sourceServer, destinationServer, overrides);
    await Promise.all([
      sourceServer.client.backups.update(sourceConfigId, payload),
      destinationServer.client.backups.update(destinationConfigId, payload),
    ]);
  };

  const startEditing = (backup: BackupListItem) => {
    setSubmitted(false);
    setInvalidSchedule(undefined);
    const { sourceServer, destinationServer } = resolveOutgoingTargets(backup);
    setEditingBackupId(backup.id);
    setSelectedSourceId(sourceServer?.id ?? '');
    setSelectedDestinationId(destinationServer?.id ?? '');
    setSchedule(backup.schedule);
    setCopyPhotos(backup.copyPhotos);
    setCopyFiles(backup.copyFiles);
    setCopyNotes(backup.copyNotes);
  };

  const runAction = async (key: string, errorKey: string, action: () => Promise<void>) => {
    if (busyAction) {
      return;
    }

    setBusyAction(key);

    try {
      await action();
    } catch (error) {
      if (key === 'save' && error instanceof ApiError && error.responseBody?.message === 'api.backupsInvalidSchedule') {
        setInvalidSchedule(schedule);
      } else {
        toast.error(tApiErr(t, error, errorKey));
      }
    } finally {
      setBusyAction(null);
    }
  };

  const sourceError = !selectedSourceServer ? t('backups.serversRequired') : undefined;
  const destinationError = !selectedDestinationServer
    ? t('backups.serversRequired')
    : selectedSourceId === selectedDestinationId
      ? t('api.backup.sameServer')
      : undefined;
  const scheduleError = !schedule.trim()
    ? t('backups.scheduleRequired')
    : invalidSchedule === schedule
      ? t('api.backup.schedule')
      : undefined;

  const saveBackup = () => {
    setSubmitted(true);
    if (scheduleError || !hasMediaSelection || (!currentEditingBackup && (sourceError || destinationError))) return;

    return runAction('save', 'backups.saveFailed', async () => {
      if (currentEditingBackup) {
        await updatePair(currentEditingBackup, { active: currentEditingBackup.active }, 'backups.editOffline');
        toast.success(t('backups.updated'));
      } else {
        if (!selectedSourceServer || !selectedDestinationServer) return;

        const basePayload = {
          ...buildPayload(selectedSourceServer, selectedDestinationServer),
          pairId: createId(),
          pairSecret: createId(),
        } satisfies CreateBackupRequest;

        const incoming = await selectedDestinationServer.client.backups.createIncoming(basePayload);

        try {
          await selectedSourceServer.client.backups.createOutgoing({
            ...basePayload,
            destinationPath: incoming.destinationPath ?? undefined,
            remoteConfigId: incoming.id,
          });
        } catch (error) {
          await selectedDestinationServer.client.backups.remove(incoming.id).catch(() => undefined);
          throw error;
        }

        toast.success(t('backups.created'));
      }

      resetForm();
      await refreshBackups();
    });
  };

  const toggleBackup = (backup: BackupListItem) =>
    runAction(`toggle:${backup.id}`, 'backups.toggleFailed', async () => {
      const nextActive = !backup.active;
      await updatePair(
        backup,
        {
          schedule: backup.schedule,
          copyPhotos: backup.copyPhotos,
          copyFiles: backup.copyFiles,
          copyNotes: backup.copyNotes,
          active: nextActive,
        },
        'backups.toggleOffline'
      );
      toast.success(nextActive ? t('backups.enabled') : t('backups.disabled'));
      await refreshBackups();
    });

  const deleteBackup = (backup: BackupListItem) =>
    runAction(`delete:${backup.id}`, 'backups.deleteFailed', async () => {
      const { sourceServer, destinationServer, sourceConfigId, destinationConfigId } = resolveOutgoingTargets(backup);
      const actions: Array<Promise<unknown>> = [];

      if (sourceServer && sourceConfigId) {
        actions.push(sourceServer.client.backups.remove(sourceConfigId));
      }

      if (destinationServer && destinationConfigId) {
        actions.push(destinationServer.client.backups.remove(destinationConfigId));
      }

      if (!actions.length) {
        throw new LocalMessageError('backups.deleteOffline');
      }

      const results = await Promise.allSettled(actions);
      const rejected = results.filter((result) => result.status === 'rejected');

      if (rejected.length === results.length) throw rejected[0].reason;

      if (editingBackupId === backup.id) {
        resetForm();
      }

      if (rejected.length > 0) toast.error(t('backups.partialDelete'));
      else toast.success(t('backups.deleted'));
      await refreshBackups();
    });

  const triggerBackup = (backup: BackupListItem) =>
    runAction(`trigger:${backup.id}`, 'backups.triggerFailed', async () => {
      const { sourceServer, sourceConfigId } = resolveOutgoingTargets(backup);

      if (!sourceServer || !sourceConfigId) {
        throw new LocalMessageError('backups.sourceOffline');
      }

      await sourceServer.client.backups.trigger(sourceConfigId);
      toast.success(t('backups.triggered'));
      await refreshBackups();
    });

  const mediaOptions = [
    {
      key: 'copyPhotos',
      selected: copyPhotos,
      toggle: () => setCopyPhotos((value) => !value),
      title: t('backups.media.photos'),
      description: t('backups.media.photoHelp'),
    },
    {
      key: 'copyFiles',
      selected: copyFiles,
      toggle: () => setCopyFiles((value) => !value),
      title: t('nav.files'),
      description: t('backups.media.fileHelp'),
    },
    {
      key: 'copyNotes',
      selected: copyNotes,
      toggle: () => setCopyNotes((value) => !value),
      title: t('nav.notes'),
      description: t('backups.media.noteHelp'),
    },
  ] as const;

  const sourceOptions = adminServers.map((server) => ({
    value: server.id,
    label: `${server.label} (${server.baseUrl})`,
  }));

  const destinationOptions = sourceOptions.filter((option) => option.value !== selectedSourceId);

  const formHeading = currentEditingBackup ? t('backups.edit') : t('backups.create');
  const formDescription = currentEditingBackup ? t('backups.editHelp') : t('backups.createHelp');

  return (
    <BaseLayout
      refresh={{ page: 'backups', serverIds: adminServers.map((server) => server.id) }}
      refreshing={listState === 'refreshing'}
      header={(refreshButton) => (
        <>
          <Text.H1>{t('nav.backups')}</Text.H1>
          <MutedText>{t('backups.help')}</MutedText>
          <BaseLayoutHeaderActions>{refreshButton}</BaseLayoutHeaderActions>
          <ServerErrors disconnected="backups" errors={backupErrors} />
        </>
      )}
    >
      {adminServers.length < 2 && !currentEditingBackup ? (
        <EmptyState title={t('backups.needServers')} description={t('backups.serversHelp')} />
      ) : (
        <>
          <SectionHeader>
            <TitleDetails>
              <Text.H3>{formHeading}</Text.H3>
              <SecondaryText>{formDescription}</SecondaryText>
            </TitleDetails>

            {currentEditingBackup ? (
              <Button variant="tertiary" onPress={resetForm} disabled={busyAction !== null}>
                <Icon.X size={18} />
                {t('cancel')}
              </Button>
            ) : null}
          </SectionHeader>

          {(['source', 'destination'] as const).map((role) => {
            const source = role === 'source';
            const server = source ? selectedSourceServer : selectedDestinationServer;
            const label = t(source ? 'backups.source' : 'backups.destination');
            return (
              <Section key={role}>
                <SecondaryText>{label}</SecondaryText>
                {currentEditingBackup ? (
                  <ServerSummary>
                    <Text>{server?.label ?? currentEditingBackup[`${role}ServerLabel`]}</Text>
                    <CaptionText>{server?.baseUrl ?? currentEditingBackup[`${role}ServerBaseUrl`]}</CaptionText>
                  </ServerSummary>
                ) : (
                  <Select
                    label={label}
                    hideLabel
                    placeholder={label}
                    options={source ? sourceOptions : destinationOptions}
                    value={source ? selectedSourceId : selectedDestinationId}
                    error={submitted ? (source ? sourceError : destinationError) : undefined}
                    onValueChange={source ? setSelectedSourceId : setSelectedDestinationId}
                    disabled={adminServers.length < 2}
                    containerStyle={{ width: '100%' }}
                  />
                )}
              </Section>
            );
          })}

          <Section>
            <SecondaryText>{t('backups.media.title')}</SecondaryText>
            <WrappingGrid>
              {mediaOptions.map((option) => (
                <MediaOption
                  key={option.key}
                  onPress={option.toggle}
                  $selected={option.selected}
                  role="checkbox"
                  aria-checked={option.selected}
                >
                  <OptionTitle>{option.title}</OptionTitle>
                  <CaptionText>{option.description}</CaptionText>
                </MediaOption>
              ))}
            </WrappingGrid>
            {submitted && !hasMediaSelection && <InputInfo error>{t('backups.mediaRequired')}</InputInfo>}
          </Section>

          <Section>
            <SecondaryText>{t('schedule')}</SecondaryText>
            <Input
              hideLabel
              label={t('schedule')}
              value={schedule}
              onChangeText={setSchedule}
              error={submitted ? scheduleError : undefined}
              onSubmitEditing={saveBackup}
              placeholder={DEFAULT_SCHEDULE}
              autoCapitalize="none"
            />
          </Section>

          <FormActions>
            {currentEditingBackup ? (
              <Button variant="secondary" onPress={resetForm} disabled={busyAction !== null}>
                {t('reset')}
              </Button>
            ) : null}
            <Button onPress={saveBackup} loading={busyAction === 'save'}>
              <Icon.Check size={18} />
              {currentEditingBackup ? t('backups.save') : t('backups.create')}
            </Button>
          </FormActions>
        </>
      )}

      <Section>
        <Text.H3>{t('backups.title')}</Text.H3>
        <SecondaryText>{t('backups.listHelp')}</SecondaryText>

        {adminServers.length === 0 ? (
          <EmptyState title={t('backups.noServers')} description={t('backups.noServersHelp')} />
        ) : listState === 'loading' ? (
          <LoadingState label={t('backups.loading')} />
        ) : listState === 'empty' ? (
          <EmptyState
            title={t('backups.empty')}
            description={t('backups.emptyHelp')}
            action={
              <Button onPress={resetForm} style={{ alignSelf: 'flex-start' }}>
                <Icon.Plus size={18} />
                {t('backups.create')}
              </Button>
            }
          />
        ) : (
          <BackupList>
            {outgoingBackups.map((backup) => {
              const { sourceServer, destinationServer, sourceConfigId, destinationConfigId, incoming } =
                resolveOutgoingTargets(backup);
              const canManage = Boolean(sourceServer && destinationServer && sourceConfigId && destinationConfigId);
              const displayedStats = incoming?.stats ?? backup.stats;
              const displayedDestinationPath =
                incoming?.destinationPath ?? backup.destinationPath ?? t('backups.unlinked');
              const enabledMedia = mediaOptions.filter((option) => backup[option.key]);
              const route = t('backups.route', {
                source: backup.sourceServerLabel,
                destination: backup.destinationServerLabel,
              });

              return (
                <BackupCard key={`${backup.serverId}:${backup.id}`} style={{ width: cardWidth }}>
                  <CardHeader>
                    <CardMain>
                      <WrappingRow>
                        <SourceTitle>{route}</SourceTitle>
                        <Badge>{t(backup.active ? 'enabled' : 'disabled')}</Badge>
                        {backup.running ? <Badge variant="warning">{t('running')}</Badge> : null}
                      </WrappingRow>
                      <WrappingRow>
                        {enabledMedia.map((item) => (
                          <Badge key={item.key}>{item.title}</Badge>
                        ))}
                      </WrappingRow>
                      <SecondaryText>
                        {t('backups.lastRun', {
                          value: formatDateTime(backup.lastRunAt, i18n.language, t('never')),
                        })}
                      </SecondaryText>
                      <SecondaryText>
                        {t('backups.nextRun', {
                          value: formatDateTime(backup.nextRunAt, i18n.language, t('sync.unscheduled')),
                        })}
                      </SecondaryText>
                    </CardMain>

                    <CompactStack>
                      <Button
                        isIcon
                        variant="tertiary"
                        accessibilityLabel={t('backups.edit')}
                        onPress={() => startEditing(backup)}
                        disabled={!canManage || busyAction !== null}
                      >
                        <Icon.Pencil size={18} />
                      </Button>
                      <Button
                        isIcon
                        variant="tertiary"
                        accessibilityLabel={t(backup.active ? 'disable' : 'enable')}
                        onPress={() => toggleBackup(backup)}
                        disabled={!canManage || busyAction !== null}
                      >
                        <Icon.CircleCheckBig size={18} />
                      </Button>
                      <Button
                        isIcon
                        variant="tertiary"
                        accessibilityLabel={t('remove')}
                        onPress={() => deleteBackup(backup)}
                        disabled={busyAction !== null}
                      >
                        <Icon.Trash size={18} />
                      </Button>
                    </CompactStack>
                  </CardHeader>

                  <CardDetails>
                    <SummaryCard
                      title={t(backup.lastError ? 'backups.lastError' : 'backups.stats.title')}
                      tone={backup.lastError ? 'error' : undefined}
                      metrics={
                        displayedStats
                          ? [
                              [t('backups.stats.items'), displayedStats.totalCount],
                              [t('size'), fileSize(displayedStats.totalSizeBytes)],
                            ]
                          : []
                      }
                      details={
                        <>
                          <Text.M weight={600}>{route}</Text.M>
                          {displayedStats &&
                            (['photos', 'files', 'notes'] as const).map((key) => {
                              const { count, sizeBytes } = displayedStats[key];
                              return count > 0 ? (
                                <SecondaryText key={key}>
                                  {t(key === 'photos' ? 'backups.media.photos' : `nav.${key}`)} · {count} ·{' '}
                                  {fileSize(sizeBytes)}
                                </SecondaryText>
                              ) : null;
                            })}
                          <SecondaryText>
                            {t('backups.runs')} · {backup.runCount.toLocaleString(i18n.language)}
                          </SecondaryText>
                          <SecondaryText>
                            {t('backups.lastSuccess')} ·{' '}
                            {formatDateTime(backup.lastSuccessAt, i18n.language, t('never'))}
                          </SecondaryText>
                          <SecondaryText>{t('backups.schedule', { schedule: backup.schedule })}</SecondaryText>
                          <SecondaryText selectable>
                            {t('backups.path', { path: displayedDestinationPath })}
                          </SecondaryText>
                        </>
                      }
                    >
                      {backup.lastError && (
                        <Text.S color={theme.colors.error.default}>
                          {translateDescriptor(t, backup.lastError)}
                        </Text.S>
                      )}
                      {!displayedStats && !backup.lastError && (
                        <SecondaryText>{t('backups.stats.unavailable')}</SecondaryText>
                      )}
                    </SummaryCard>
                  </CardDetails>

                  {!incoming ? (
                    <InfoPanel>
                      <SecondaryText>{t('backups.missingTarget')}</SecondaryText>
                    </InfoPanel>
                  ) : null}

                  <TriggerRow>
                    <Button
                      variant="secondary"
                      onPress={() => triggerBackup(backup)}
                      loading={busyAction === `trigger:${backup.id}`}
                      disabled={!sourceConfigId || !sourceServer || busyAction !== null}
                      style={{ flex: 1 }}
                    >
                      {t('backups.trigger')}
                    </Button>
                  </TriggerRow>
                </BackupCard>
              );
            })}
          </BackupList>
        )}
      </Section>
    </BaseLayout>
  );
}
