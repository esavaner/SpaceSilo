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
import { Badge, Button, EmptyState, Icon, Input, LoadingState, Select, Text, theme } from '@repo/shared/native';
import { useQueryClient } from '@tanstack/react-query';
import styled from 'styled-components/native';
import { ServerType } from '@/api/_client';
import { tApiErr } from '@/i18n/translate';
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
const ActionButton = styled(Button)`
  align-self: flex-start;
  width: 40px;
  height: 40px;
  padding: 0;
`;
const MediaTags = styled.View`
  flex-direction: row;
  flex-wrap: wrap;
  gap: ${theme.spacing[200]};
  margin-top: ${theme.spacing[400]};
`;
const CardDetails = styled.View`
  gap: ${theme.spacing[200]};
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
const StatsContent = styled.View`
  gap: ${theme.spacing[50]};
`;
const ErrorPanel = styled.View`
  gap: ${theme.spacing[100]};
  margin-top: ${theme.spacing[400]};
  padding: ${theme.spacing[300]};
  border: 1px solid ${theme.colors.error.default};
  border-radius: ${theme.radius[300]};
  background-color: ${theme.colors.error.default};
`;
const ErrorText = styled(Text.M)`
  color: ${theme.colors.error.default};
  font-weight: 600;
`;
const ErrorDetails = styled(Text.S)`
  color: ${theme.colors.error.default};
`;
const TriggerRow = styled.View`
  flex-direction: row;
  gap: ${theme.spacing[300]};
  margin-top: ${theme.spacing[400]};
`;

type BackupListItem = BackupResponse & {
  serverId: string;
  ownerServerLabel: string;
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

  const {
    data: backupItems,
    isFetching,
    errors: backupErrors,
  } = useServerQueries({
    resource: 'backups',
    enabled: useIsFocused(),
    servers: adminServers,
    queryFn: async (server) =>
      (await server.client.backups.findAll()).map((backup) => ({ ...backup, ownerServerLabel: server.label })),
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
      throw new Error(t(errorKey));
    }

    const payload = buildPayload(sourceServer, destinationServer, overrides);
    await Promise.all([
      sourceServer.client.backups.update(sourceConfigId, payload),
      destinationServer.client.backups.update(destinationConfigId, payload),
    ]);
  };

  const startEditing = (backup: BackupListItem) => {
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
      toast.error(tApiErr(t, error, errorKey));
    } finally {
      setBusyAction(null);
    }
  };

  const saveBackup = () =>
    runAction('save', 'errors.backupsSave', async () => {
      if (!schedule.trim()) {
        toast.error(t('errors.backupsScheduleRequired'));
        return;
      }

      if (!hasMediaSelection) {
        toast.error(t('errors.backupsMediaRequired'));
        return;
      }

      if (currentEditingBackup) {
        await updatePair(
          currentEditingBackup,
          { active: currentEditingBackup.active },
          'errors.backupsConnectedForEdit'
        );
        toast.success(t('backups.toasts.updateSuccess'));
      } else {
        if (!selectedSourceServer || !selectedDestinationServer) {
          throw new Error(t('errors.backupsServersRequired'));
        }

        if (selectedSourceServer.id === selectedDestinationServer.id) {
          throw new Error(t('serversMustDiffer'));
        }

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

        toast.success(t('backups.toasts.createSuccess'));
      }

      resetForm();
      await refreshBackups();
    });

  const toggleBackup = (backup: BackupListItem) =>
    runAction(`toggle:${backup.id}`, 'errors.backupsToggle', async () => {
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
        'errors.backupsConnectedForToggle'
      );
      toast.success(nextActive ? t('backups.toasts.enableSuccess') : t('backups.toasts.disableSuccess'));
      await refreshBackups();
    });

  const deleteBackup = (backup: BackupListItem) =>
    runAction(`delete:${backup.id}`, 'errors.backupsDelete', async () => {
      const { sourceServer, destinationServer, sourceConfigId, destinationConfigId } = resolveOutgoingTargets(backup);
      const actions: Array<Promise<unknown>> = [];

      if (sourceServer && sourceConfigId) {
        actions.push(sourceServer.client.backups.remove(sourceConfigId));
      }

      if (destinationServer && destinationConfigId) {
        actions.push(destinationServer.client.backups.remove(destinationConfigId));
      }

      if (!actions.length) {
        throw new Error(t('errors.backupsConnectedForDelete'));
      }

      const results = await Promise.allSettled(actions);
      const rejected = results.filter((result) => result.status === 'rejected');

      if (rejected.length === results.length) throw rejected[0].reason;

      if (editingBackupId === backup.id) {
        resetForm();
      }

      toast.success(t('backups.toasts.deleteSuccess'));
      if (rejected.length > 0) {
        toast.info(t('backups.toasts.deletePartial'));
      }
      await refreshBackups();
    });

  const triggerBackup = (backup: BackupListItem) =>
    runAction(`trigger:${backup.id}`, 'errors.backupsTrigger', async () => {
      const { sourceServer, sourceConfigId } = resolveOutgoingTargets(backup);

      if (!sourceServer || !sourceConfigId) {
        throw new Error(t('errors.backupsSourceRecordUnavailable'));
      }

      await sourceServer.client.backups.trigger(sourceConfigId);
      toast.success(t('backups.toasts.triggerSuccess'));
      await refreshBackups();
    });

  const mediaOptions = [
    {
      key: 'copyPhotos',
      selected: copyPhotos,
      toggle: () => setCopyPhotos((value) => !value),
      title: t('backups.media.photos.title'),
      description: t('backups.media.photos.description'),
    },
    {
      key: 'copyFiles',
      selected: copyFiles,
      toggle: () => setCopyFiles((value) => !value),
      title: t('filesLabel'),
      description: t('backups.media.files.description'),
    },
    {
      key: 'copyNotes',
      selected: copyNotes,
      toggle: () => setCopyNotes((value) => !value),
      title: t('notesLabel'),
      description: t('backups.media.notes.description'),
    },
  ] as const;

  const sourceOptions = adminServers.map((server) => ({
    value: server.id,
    label: `${server.label} (${server.baseUrl})`,
  }));

  const destinationOptions = sourceOptions.filter((option) => option.value !== selectedSourceId);

  const formHeading = currentEditingBackup ? t('backups.form.editTitle') : t('backups.form.createTitle');
  const formDescription = currentEditingBackup
    ? t('backups.form.editDescription')
    : t('backups.form.createDescription');

  return (
    <BaseLayout
      refresh={{ page: 'backups', serverIds: adminServers.map((server) => server.id) }}
      refreshing={listState === 'refreshing'}
      header={(refreshButton) => (
        <>
          <Text.H1>{t('navigation.backups')}</Text.H1>
          <MutedText>{t('backups.subtitle')}</MutedText>
          <BaseLayoutHeaderActions>{refreshButton}</BaseLayoutHeaderActions>
          <ServerErrors errors={backupErrors} />
        </>
      )}
    >
      {adminServers.length < 2 && !currentEditingBackup ? (
        <EmptyState
          title={t('backups.form.needTwoServersTitle')}
          description={t('backups.form.needTwoServersDescription')}
        />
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
            const label = t(source ? 'backups.form.sourceServer' : 'backups.form.destinationServer');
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
                <MediaOption key={option.key} onPress={option.toggle} $selected={option.selected}>
                  <OptionTitle>{option.title}</OptionTitle>
                  <CaptionText>{option.description}</CaptionText>
                </MediaOption>
              ))}
            </WrappingGrid>
          </Section>

          <Section>
            <SecondaryText>{t('schedule')}</SecondaryText>
            <Input
              hideLabel
              label={t('schedule')}
              value={schedule}
              onChangeText={setSchedule}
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
            <Button
              onPress={saveBackup}
              loading={busyAction === 'save'}
              disabled={
                !schedule.trim() ||
                !hasMediaSelection ||
                (!currentEditingBackup &&
                  (!selectedSourceServer || !selectedDestinationServer || selectedSourceId === selectedDestinationId))
              }
            >
              <Icon.Check size={18} />
              {currentEditingBackup ? t('backups.form.saveChanges') : t('backups.form.createTitle')}
            </Button>
          </FormActions>
        </>
      )}

      <Section>
        <Text.H3>{t('backups.list.title')}</Text.H3>
        <SecondaryText>{t('backups.list.description')}</SecondaryText>

        {adminServers.length === 0 ? (
          <EmptyState title={t('backups.list.noServersTitle')} description={t('backups.list.noServersDescription')} />
        ) : listState === 'loading' ? (
          <LoadingState label={t('backups.list.loading')} />
        ) : listState === 'empty' ? (
          <EmptyState
            title={t('backups.list.emptyTitle')}
            description={t('backups.list.emptyDescription')}
            action={
              <Button onPress={resetForm} style={{ alignSelf: 'flex-start' }}>
                <Icon.Plus size={18} />
                {t('backups.form.createTitle')}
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
                incoming?.destinationPath ?? backup.destinationPath ?? t('backups.list.notLinkedYet');
              const enabledMedia = mediaOptions.filter((option) => backup[option.key]);

              return (
                <BackupCard key={`${backup.serverId}:${backup.id}`} style={{ width: cardWidth }}>
                  <CardHeader>
                    <CardMain>
                      <WrappingRow>
                        <SourceTitle>{backup.sourceServerLabel}</SourceTitle>
                        <Badge>{t(backup.active ? 'enabled' : 'disabled')}</Badge>
                        {backup.running ? <Badge variant="warning">{t('running')}</Badge> : null}
                      </WrappingRow>
                      <SecondaryText>
                        {t('backups.list.route', {
                          source: backup.sourceServerLabel,
                          destination: backup.destinationServerLabel,
                        })}
                      </SecondaryText>
                      <CaptionText>
                        {t('backups.list.storedOn', { server: sourceServer?.label ?? backup.ownerServerLabel })}
                      </CaptionText>
                    </CardMain>

                    <CompactStack>
                      <ActionButton
                        variant="tertiary"
                        onPress={() => startEditing(backup)}
                        disabled={!canManage || busyAction !== null}
                      >
                        <Icon.Pencil size={18} />
                      </ActionButton>
                      <ActionButton
                        variant="tertiary"
                        onPress={() => toggleBackup(backup)}
                        disabled={!canManage || busyAction !== null}
                      >
                        <Icon.CircleCheckBig size={18} />
                      </ActionButton>
                      <ActionButton
                        variant="tertiary"
                        onPress={() => deleteBackup(backup)}
                        disabled={busyAction !== null}
                      >
                        <Icon.Trash size={18} />
                      </ActionButton>
                    </CompactStack>
                  </CardHeader>

                  <MediaTags>
                    {enabledMedia.map((item) => (
                      <Badge key={item.key}>{item.title}</Badge>
                    ))}
                  </MediaTags>

                  <CardDetails>
                    <SecondaryText>{t('backups.list.schedule', { schedule: backup.schedule })}</SecondaryText>
                    <SecondaryText>{t('backups.list.runCount', { runTotal: backup.runCount })}</SecondaryText>
                    <SecondaryText>
                      {t('backups.list.lastExecution', {
                        value: formatDateTime(backup.lastRunAt, i18n.language, t('never')),
                      })}
                    </SecondaryText>
                    <SecondaryText>
                      {t('backups.list.nextExecution', {
                        value: formatDateTime(backup.nextRunAt, i18n.language, t('notScheduled')),
                      })}
                    </SecondaryText>
                    <SecondaryText>
                      {t('backups.list.destinationPath', { path: displayedDestinationPath })}
                    </SecondaryText>
                  </CardDetails>

                  <InfoPanel>
                    <OptionTitle>{t('backups.stats.title')}</OptionTitle>
                    <StatsContent>
                      <SecondaryText>
                        {t('backups.stats.photos', {
                          fileCount: `${displayedStats?.photos.count ?? 0} ${t('common.nouns.files')}`,
                          size: fileSize(displayedStats?.photos.sizeBytes),
                        })}
                      </SecondaryText>
                      <SecondaryText>
                        {t('backups.stats.files', {
                          fileCount: `${displayedStats?.files.count ?? 0} ${t('common.nouns.files')}`,
                          size: fileSize(displayedStats?.files.sizeBytes),
                        })}
                      </SecondaryText>
                      <SecondaryText>
                        {t('backups.stats.notes', {
                          itemCount: `${displayedStats?.notes.count ?? 0} ${t('common.nouns.items')}`,
                          size: fileSize(displayedStats?.notes.sizeBytes),
                        })}
                      </SecondaryText>
                      <SecondaryText>
                        {t('backups.stats.total', {
                          itemCount: `${displayedStats?.totalCount ?? 0} ${t('common.nouns.items')}`,
                          size: fileSize(displayedStats?.totalSizeBytes),
                        })}
                      </SecondaryText>
                    </StatsContent>
                  </InfoPanel>

                  {!incoming ? (
                    <InfoPanel>
                      <SecondaryText>{t('backups.list.destinationRecordMissing')}</SecondaryText>
                    </InfoPanel>
                  ) : null}

                  {backup.lastError ? (
                    <ErrorPanel>
                      <ErrorText>{t('backups.list.lastError')}</ErrorText>
                      <ErrorDetails>
                        {backup.lastError.startsWith('api.') ? t(backup.lastError) : backup.lastError}
                      </ErrorDetails>
                    </ErrorPanel>
                  ) : null}

                  <TriggerRow>
                    <Button
                      variant="secondary"
                      onPress={() => triggerBackup(backup)}
                      loading={busyAction === `trigger:${backup.id}`}
                      disabled={!sourceConfigId || !sourceServer || busyAction !== null}
                      style={{ flex: 1 }}
                    >
                      {t('backups.list.triggerNow')}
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
