import {
  backupCategories,
  backupOption,
  backupPeriods,
  backupSettings,
  hasServerWideAccess,
  selectedBackupCategories,
} from '@repo/shared/common';
import backupIllustration from '@/assets/images/backup.png';
import { router, useIsFocused } from 'expo-router';
import { useEffect, useEffectEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';
import { useQueryClient } from '@tanstack/react-query';
import {
  Badge,
  Button,
  EmptyState,
  focusOutline,
  Icon,
  LoadingState,
  Switch,
  Text,
  theme,
  useModal,
  useThemeColors,
} from '@repo/shared/native';
import { toast } from '@/lib/toast';
import styled from 'styled-components/native';
import { BaseLayout } from '@/components/base-layout';
import {
  CompactStack,
  FormActions,
  ItemDetails,
  Panel,
  Row,
  SecondaryText,
  Section,
  useCardGrid,
  WrappingGrid,
  WrappingRow,
} from '@/components/layout';
import { BackupFormModal } from '@/components/modals/BackupForm.modal';
import { BackupSnapshotsModal } from '@/components/modals/BackupSnapshots.modal';
import { ConfirmModal } from '@/components/modals/Confirm.modal';
import { AddButton } from '@/components/page-header';
import { ServerErrors } from '@/components/ServerErrors';
import { SummaryCard } from '@/components/SummaryCard';
import { useServerQueries } from '@/hooks/useServerQueries';
import { tApiErr, translateDescriptor } from '@/i18n/translate';
import { useServerContext } from '@/providers/ServerProvider';
import {
  backupPairs,
  finishPair,
  pendingEdit,
  runningBackupServerIds,
  snapshotAccess,
  unlinkPair,
  updatePair,
  type BackupPair,
} from '@/utils/backup-pairs';
import { fileSize } from '@/utils/common';
import { getListState } from '@/utils/list-state';

const Card = styled(Panel)`
  max-width: 100%;
  border-radius: ${theme.radius[400]};
  gap: ${theme.spacing[300]};
`;

const EditTarget = styled.Pressable`
  position: absolute;
  inset: 0;
  border-radius: ${theme.radius[400]};
  cursor: pointer;
  &:hover:not([aria-disabled='true']) {
    background-color: ${theme.colors.surface.medium};
  }
  &:active {
    background-color: ${theme.colors.surface.stronger};
  }
  ${focusOutline()}
`;

export default function BackupsPage() {
  const { i18n, t } = useTranslation();
  const { openModal } = useModal();
  const colors = useThemeColors();
  const { cardWidth, compact, onLayout } = useCardGrid(400);
  const Direction = compact ? CompactStack : Row;
  const Arrow = compact ? Icon.ArrowDown : Icon.ArrowRight;
  const Endpoint = compact ? View : ItemDetails;
  const queries = useQueryClient();
  const { filteredServers } = useServerContext();
  const servers = filteredServers.filter((server) => hasServerWideAccess(server.client.account?.role));
  const focused = useIsFocused();
  const [busy, setBusy] = useState<{ id: string; pending: boolean }>();
  const { data, isFetching, errors } = useServerQueries({
    resource: 'backups',
    enabled: focused,
    servers,
    queryFn: (server) => server.client.backups.findAll(),
  });
  const pairs = backupPairs(servers, data);
  const state = getListState(pairs.length, isFetching);
  const runningServers = runningBackupServerIds(pairs);
  const running = runningServers.size > 0;
  const canCreate = servers.length >= 2;

  const refreshRunning = useEffectEvent(() => {
    for (const id of runningServers)
      void queries.invalidateQueries({ queryKey: ['backups', id] }, { cancelRefetch: false });
  });
  useEffect(() => {
    if (!focused || !running) return;
    const poll = setInterval(refreshRunning, 5000);
    return () => clearInterval(poll);
  }, [focused, running]);

  const form = (pair?: BackupPair) => openModal(<BackupFormModal servers={servers} pair={pair} />);
  const date = (value?: Date | null) => (value ? new Date(value).toLocaleString(i18n.language) : t('never'));
  function card(pair: BackupPair) {
    const { outgoing, incoming, source, destination } = pair;
    const backup = incoming?.unlinked ? incoming : (outgoing ?? incoming);
    if (!backup) return null;
    const id = `${backup.serverId}:${backup.id}`;
    const retained = incoming?.unlinked;
    // Comparing one refreshed peer to the other's old settings would briefly show a false approval request.
    const pending =
      busy?.id === id ? busy.pending : !retained && (outgoing?.pending || incoming?.pending || pendingEdit(pair));
    const run = async (failure: string, action: () => Promise<void>) => {
      if (busy) return;
      setBusy({ id, pending });
      try {
        await action();
      } catch (error) {
        toast.error('backupFailed', tApiErr(t, error, failure));
      } finally {
        // Either peer can have accepted a change even if the request failed.
        await Promise.all(
          [source, destination].map(
            (server) => server && queries.invalidateQueries({ queryKey: ['backups', server.id] })
          )
        );
        setBusy(undefined);
      }
    };
    const route = t('backups.route', { source: backup.sourceServerLabel, destination: backup.destinationServerLabel });
    const identifier = t('backups.identifier', { id: backup.pairId });
    const stats = incoming ? incoming.stats : backup.stats;
    const editable = outgoing && incoming && source && destination && !retained && !outgoing.pending;
    const sourceOffline = errors.some((error) => error.serverId === source?.id);
    const destinationOffline = errors.some((error) => error.serverId === destination?.id);
    const ready = outgoing && source && !pending && !retained && !sourceOffline;
    const pairRunning = outgoing?.running || incoming?.running;
    const disabled = Boolean(busy || pairRunning);
    const editDisabled = disabled || sourceOffline || destinationOffline;
    const access = snapshotAccess(ready && destinationOffline ? { source, outgoing } : pair, Boolean(ready));
    const unlink = () =>
      openModal(
        <ConfirmModal
          title={t('backups.confirmUnlink')}
          message={t('backups.unlinkHelp', { route })}
          confirmLabel={t('backups.unlink')}
          onConfirm={() =>
            run('backups.unlinkFailed', async () => {
              if (await unlinkPair(pair)) toast.success('backupUnlinked', t('backups.unlinked'));
              else toast.info('backupPartiallyUnlinked', t('backups.partialUnlink'));
            })
          }
        />
      );

    return (
      <Card key={id} style={{ width: cardWidth }}>
        {/* Other controls sit above the edit target and never bubble presses to it. */}
        {editable && (
          <EditTarget
            accessibilityRole="button"
            accessibilityLabel={`${t(pending ? 'backups.review' : 'backups.edit')} · ${route}`}
            aria-haspopup="dialog"
            disabled={editDisabled}
            focusable={!editDisabled}
            android_ripple={{ color: colors.surface.stronger }}
            onPress={() => form(pair)}
          />
        )}
        <Section pointerEvents="none">
          <Direction accessible accessibilityLabel={route}>
            <Endpoint>
              <SecondaryText>{t('backups.source')}</SecondaryText>
              <Text.H3>{backup.sourceServerLabel}</Text.H3>
            </Endpoint>
            <Arrow aria-hidden size={24} color={colors.primary.inverted} />
            <Endpoint>
              <SecondaryText>{t('backups.destination')}</SecondaryText>
              <Text.H3>{backup.destinationServerLabel}</Text.H3>
            </Endpoint>
          </Direction>
          <Row>
            <ItemDetails>
              <SecondaryText>{identifier}</SecondaryText>
            </ItemDetails>
            {editable && !editDisabled && <Icon.Pencil size={16} color={colors.text.secondary} aria-hidden />}
          </Row>
          <WrappingRow>
            {retained ? (
              <Badge variant="info">{t('backups.retained')}</Badge>
            ) : pending ? (
              <Badge variant="warning">{t('backups.pending')}</Badge>
            ) : (
              <Badge variant={backup.active ? 'success' : 'neutral'}>
                {t(backup.active ? 'backups.enabled' : 'backups.disabled')}
              </Badge>
            )}
            {!outgoing && !retained && <Badge>{t('backups.incoming')}</Badge>}
            {pairRunning && <Badge variant="warning">{t('running')}</Badge>}
            {busy?.id === id && <Badge>{t('loading')}</Badge>}
            {selectedBackupCategories(backup).map((key) => (
              <Badge key={key}>{t(`backups.media.${backupOption[key]}`)}</Badge>
            ))}
          </WrappingRow>
          {backup.lastRunAt && <SecondaryText>{t('backups.lastRun', { value: date(backup.lastRunAt) })}</SecondaryText>}
          {ready && backup.nextRunAt && (
            <SecondaryText>{t('backups.nextRun', { value: date(backup.nextRunAt) })}</SecondaryText>
          )}
        </Section>

        <SummaryCard
          plain
          passThrough={editable}
          title={t(backup.lastError ? 'backups.lastError' : incoming ? 'backups.stats.title' : 'backups.lastSuccess')}
          tone={backup.lastError ? 'error' : undefined}
          metrics={
            stats
              ? [
                  [t('backups.stats.items'), stats.totalCount],
                  [t('size'), fileSize(stats.totalSizeBytes)],
                ]
              : []
          }
          details={
            <>
              <Text.M weight={600}>{route}</Text.M>
              <SecondaryText selectable>{identifier}</SecondaryText>
              {stats &&
                backupCategories.map((key) => {
                  const { count, sizeBytes } = stats[key];
                  return count > 0 ? (
                    <SecondaryText key={key}>
                      {t(`backups.media.${backupOption[key]}`)} · {count} · {fileSize(sizeBytes)}
                    </SecondaryText>
                  ) : null;
                })}
              <SecondaryText>
                {t('backups.runs')} · {backup.runCount.toLocaleString(i18n.language)}
              </SecondaryText>
              <SecondaryText>
                {t('backups.lastSuccess')} · {date(incoming ? incoming.lastSuccessAt : backup.lastSuccessAt)}
              </SecondaryText>
              <SecondaryText>
                {t('schedule')} · {backup.schedule}
              </SecondaryText>
              {backupPeriods.map((key) => (
                <SecondaryText key={key}>
                  {t(`backups.retention.${key}`)} · {backup[key]}
                </SecondaryText>
              ))}
            </>
          }
        >
          {backup.lastError ? (
            <Text.S color={theme.colors.error.default}>{translateDescriptor(t, backup.lastError)}</Text.S>
          ) : !stats ? (
            <SecondaryText>{t('backups.stats.unavailable')}</SecondaryText>
          ) : null}
        </SummaryCard>

        {retained ? (
          <SecondaryText>{t('backups.retainedHelp')}</SecondaryText>
        ) : pending && editable ? (
          <Text.M
            pointerEvents="none"
            weight={600}
            color={editDisabled ? theme.colors.text.disabled : theme.colors.primary.inverted}
          >
            {t('backups.review')}
          </Text.M>
        ) : pending ? (
          <SecondaryText>{t('backups.pendingHelp')}</SecondaryText>
        ) : (
          !editable && <SecondaryText>{t('backups.missingTarget')}</SecondaryText>
        )}

        {incoming?.pendingDeletion && <SecondaryText pointerEvents="none">{t('backups.cleanupPending')}</SecondaryText>}
        {editable && !pending && (
          <Switch
            reverse
            hitSlop={10}
            style={{ paddingVertical: 10 }}
            label={t('backups.scheduled')}
            accessibilityLabel={`${t('backups.scheduled')} · ${route}`}
            checked={backup.active}
            disabled={editDisabled}
            onValueChange={(active) =>
              run('backups.saveFailed', async () => {
                await updatePair(pair, { ...backupSettings(backup), active });
                toast.success('backupToggled', t(active ? 'backups.enabled' : 'backups.disabled'));
              })
            }
          />
        )}
        <FormActions pointerEvents="box-none">
          {ready && (
            <Button
              disabled={disabled}
              onPress={() =>
                run('backups.triggerFailed', async () => {
                  await source.client.backups.trigger(outgoing.id);
                  toast.success('backupStarted', t('backups.triggered'), { description: source.label });
                })
              }
            >
              <Icon.Play size={16} aria-hidden />
              {t('backups.trigger')}
            </Button>
          )}
          {access && incoming?.pendingDeletion !== 'all' && (
            <Button
              variant="secondary"
              onPress={() => openModal(<BackupSnapshotsModal {...access} />)}
              disabled={Boolean(busy)}
            >
              <Icon.Folder size={16} aria-hidden />
              {t('backups.snapshots.title')}
            </Button>
          )}
          {pending && outgoing?.pending && source && destination && (
            <Button
              onPress={() =>
                run('backups.saveFailed', async () => {
                  await finishPair(source, destination, outgoing);
                  toast.success('backupSaved', t('backups.created'));
                })
              }
              disabled={disabled}
            >
              {t('backups.retryPair')}
            </Button>
          )}
          {(!retained || outgoing) && (
            <Button variant="tertiary" disabled={disabled} onPress={unlink}>
              {t('backups.unlink')}
            </Button>
          )}
          {retained && destination && (
            <Button
              variant="destructive"
              disabled={Boolean(busy || (incoming.pendingDeletion && incoming.pendingDeletion !== 'all'))}
              onPress={() => openModal(<BackupSnapshotsModal server={destination} backup={incoming} clearRetained />)}
            >
              <Icon.Trash size={16} aria-hidden />
              {t(incoming.pendingDeletion ? 'backups.retryCleanup' : 'backups.clear')}
            </Button>
          )}
        </FormActions>
      </Card>
    );
  }

  return (
    <BaseLayout
      title={t('nav.backups')}
      refresh={{ page: 'backups', serverIds: servers.map((server) => server.id) }}
      refreshing={state === 'refreshing'}
      action={canCreate && <AddButton label={t('backups.create')} onPress={() => form()} disabled={Boolean(busy)} />}
    >
      <ServerErrors
        disconnected="backups"
        errors={errors}
        fallback={
          state === 'empty' && (
            <EmptyState
              illustration={backupIllustration}
              title={t(canCreate ? 'backups.empty' : 'backups.needServers')}
              description={t(canCreate ? 'backups.createHelp' : 'backups.serversHelp')}
              action={
                canCreate ? (
                  <Button onPress={() => form()}>{t('backups.create')}</Button>
                ) : (
                  <Button onPress={() => router.push('/connections')}>{t('settings.manage')}</Button>
                )
              }
            />
          )
        }
      />
      {state === 'loading' && <LoadingState label={t('loading')} />}
      {pairs.length > 0 && (
        <>
          <SecondaryText>{t('backups.help')}</SecondaryText>
          {!canCreate && <SecondaryText>{t('backups.serversHelp')}</SecondaryText>}
          <WrappingGrid onLayout={onLayout}>{pairs.map(card)}</WrappingGrid>
        </>
      )}
    </BaseLayout>
  );
}
