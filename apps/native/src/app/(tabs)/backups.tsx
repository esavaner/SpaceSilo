import {
  backupCategories,
  backupOption,
  backupPeriods,
  backupSettings,
  hasServerWideAccess,
  selectedBackupCategories,
  type BackupResponse,
} from '@repo/shared/common';
import { router, useIsFocused } from 'expo-router';
import { useEffect, useEffectEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';
import { useQueryClient } from '@tanstack/react-query';
import {
  Badge,
  Button,
  focusOutline,
  Icon,
  IconButton,
  ListRow,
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
  ItemDetails,
  Panel,
  Row,
  SecondaryText,
  Section,
  useCardGrid,
  WrappingGrid,
  WrappingRow,
} from '@/components/layout';
import {
  BackupAllowanceModal,
  BackupUsage,
  BackupFormModal,
  BackupHoldModal,
  BackupReserveModal,
} from '@/components/modals/BackupForm.modal';
import { BackupSnapshotsModal } from '@/components/modals/BackupSnapshots.modal';
import { RecoveryModal } from '@/components/modals/Recovery.modal';
import { DriveModal } from '@/components/modals/Drive.modal';
import { ConfirmModal } from '@/components/modals/Confirm.modal';
import { AddButton } from '@/components/page-header';
import { ServerErrors } from '@/components/ServerErrors';
import { SummaryDetailsButton } from '@/components/SummaryCard';
import { useServerQueries } from '@/hooks/useServerQueries';
import { tApiErr, translateDescriptor } from '@/i18n/translate';
import { useServerContext, type ServerConnectionWithClient } from '@/providers/ServerProvider';
import {
  backupPairs,
  finishPair,
  pendingEdit,
  runningBackupServerIds,
  transferStatus,
  snapshotAccess,
  unlinkPair,
  updatePair,
  type BackupPair,
} from '@/utils/backup-pairs';
import { fileSize } from '@/utils/common';
import { shortDateTimeFormatter } from '@/utils/dates';
import { getListState, invalidateServerQueries } from '@/utils/list-state';

const Card = styled(Panel)`
  max-width: 100%;
  border-radius: ${theme.radius[400]};
  gap: ${theme.spacing[400]};
`;

const DirectionMark = styled.View`
  align-items: center;
  justify-content: center;
  width: ${theme.spacing[800]};
  height: ${theme.spacing[800]};
  border-radius: ${theme.radius.full};
  background-color: ${theme.colors.surface.weak};
`;

const Destination = styled(Card)`
  flex-basis: 300px;
  flex-grow: 1;
  justify-content: space-between;
`;

const RunTime = styled(Row)`
  justify-content: space-between;
  flex-wrap: wrap;
  row-gap: ${theme.spacing[50]};
`;

const mediaIcons = { photos: Icon.Image, files: Icon.Folder, notes: Icon.FileText };

const EditTarget = styled.Pressable`
  position: absolute;
  top: 0;
  left: 0;
  width: 100%;
  height: 100%;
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

function BackupRoute({ backup, route, compact }: { backup: BackupResponse; route: string; compact: boolean }) {
  const { t } = useTranslation();
  const colors = useThemeColors();
  const stacked = compact && Math.max(backup.sourceServerLabel.length, backup.destinationServerLabel.length) > 14;
  const Direction = stacked ? CompactStack : Row;
  const Arrow = stacked ? Icon.ArrowDown : Icon.ArrowRight;
  const Endpoint = stacked ? View : ItemDetails;
  return (
    <Direction accessible accessibilityLabel={route}>
      <Endpoint>
        <Text.Caption weight={600} color={colors.text.secondary}>
          {t('backups.source')}
        </Text.Caption>
        <Text.H3>{backup.sourceServerLabel}</Text.H3>
      </Endpoint>
      <DirectionMark>
        <Arrow aria-hidden size={20} color={colors.primary.inverted} />
      </DirectionMark>
      <Endpoint>
        <Text.Caption weight={600} color={colors.text.secondary} style={!stacked && { textAlign: 'right' }}>
          {t('backups.destination')}
        </Text.Caption>
        <Text.H3 style={!stacked && { textAlign: 'right' }}>{backup.destinationServerLabel}</Text.H3>
      </Endpoint>
    </Direction>
  );
}

function LocalBackupAction({ server, backup }: { server: ServerConnectionWithClient; backup: BackupResponse }) {
  const { t } = useTranslation();
  const { openModal } = useModal();
  const queries = useQueryClient();
  const sending = backup.direction === 'outgoing';
  const label = t(sending ? 'backups.stop' : backup.frozen ? 'backups.lift' : 'backups.freeze');
  const route = t('backups.route', { source: backup.sourceServerLabel, destination: backup.destinationServerLabel });

  // Keep incident actions available during a run. Even the refresh stays local.
  async function confirm() {
    try {
      const api = server.client.backups;
      if (sending) await api.stop(backup.id);
      else await api.freeze(backup.id, { frozen: !backup.frozen });
      toast.success(
        'backupSaved',
        t(sending ? 'backups.stopped' : backup.frozen ? 'backups.lifted' : 'backups.frozen'),
        {
          description: server.label,
        }
      );
    } catch (error) {
      toast.error('backupFailed', tApiErr(t, error, 'backups.incidentFailed', { server: server.label }));
    } finally {
      await invalidateServerQueries(queries, server.id, ['backups', 'backup-snapshots']);
    }
  }

  return (
    <Button
      variant="secondary"
      size="small"
      onPress={() =>
        openModal(
          <ConfirmModal
            title={label}
            message={t(sending ? 'backups.stopHelp' : backup.frozen ? 'backups.liftHelp' : 'backups.freezeHelp', {
              route,
              server: server.label,
            })}
            confirmLabel={label}
            destructive={sending || backup.frozen}
            onConfirm={confirm}
          />
        )
      }
    >
      {label}
    </Button>
  );
}

function BackupSummary({
  backup,
  incoming,
  route,
  date,
}: {
  backup: BackupResponse;
  incoming?: BackupResponse;
  route: string;
  date: (value?: Date | null) => string;
}) {
  const { t, i18n } = useTranslation();
  const colors = useThemeColors();
  const latest = incoming ?? backup;
  const { stats } = latest;
  const summaryTitle = t(
    backup.lastError ? 'backups.lastError' : incoming ? 'backups.stats.title' : 'backups.lastSuccess'
  );
  const message = (
    <>
      {backup.lastError ? (
        <Text.S color={colors.text.error}>{translateDescriptor(t, backup.lastError)}</Text.S>
      ) : !stats ? (
        <SecondaryText>{t('backups.stats.unavailable')}</SecondaryText>
      ) : null}
      {latest.cleanupPending && !latest.frozen && (
        <Text.S color={colors.text.warning}>{t('backups.cleanupWarning')}</Text.S>
      )}
    </>
  );

  return (
    <View pointerEvents="box-none" style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
      <Row pointerEvents="none" style={{ flex: 1, gap: 12 }}>
        {backup.lastError ? (
          <Icon.OctagonExclamationPoint size={20} color={colors.text.error} aria-hidden />
        ) : (
          <Icon.DatabaseBackup size={20} color={colors.primary.inverted} aria-hidden />
        )}
        <ItemDetails>
          <Text.M weight={600}>{summaryTitle}</Text.M>
          {message}
          {stats && (
            <SecondaryText>
              {stats.totalCount.toLocaleString(i18n.language)} {t('count.item', { count: stats.totalCount })} ·{' '}
              {fileSize(stats.totalSizeBytes)}
            </SecondaryText>
          )}
        </ItemDetails>
      </Row>
      <SummaryDetailsButton
        title={summaryTitle}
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
            <SecondaryText selectable>{t('backups.identifier', { id: backup.pairId })}</SecondaryText>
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
              {t('backups.lastRun')} · {date(backup.lastRunAt)}
            </SecondaryText>
            <SecondaryText>
              {t('backups.lastSuccess')} · {date(latest.lastSuccessAt)}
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
        {message}
      </SummaryDetailsButton>
    </View>
  );
}

export default function BackupsPage() {
  const { i18n, t } = useTranslation();
  const { openModal } = useModal();
  const colors = useThemeColors();
  const { cardWidth, compact, onLayout } = useCardGrid(400);
  const formatter = shortDateTimeFormatter(i18n.language);
  const queries = useQueryClient();
  const { filteredServers } = useServerContext();
  const servers = filteredServers.filter((server) => hasServerWideAccess(server.client.account?.role));
  const focused = useIsFocused();
  const [busy, setBusy] = useState<{ id: string; pending: boolean }>();
  const { data, isFetching, errors } = useServerQueries({
    resource: 'backups',
    enabled: focused,
    refetchInterval: 30_000,
    servers,
    queryFn: (server) => server.client.backups.findAll(),
  });
  const pairs = backupPairs(servers, data);
  const state = getListState(pairs.length, isFetching);
  const runningServers = runningBackupServerIds(pairs);
  const running = runningServers.size > 0;
  const canCreate = servers.length >= 2;
  const owner = servers.some((server) => server.client.account?.role === 'owner');
  const drive = () => openModal(<DriveModal servers={servers} />);
  const recover = () => openModal(<RecoveryModal servers={servers} pairs={pairs} />);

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
  const date = (value?: Date | null) => (value ? formatter.format(new Date(value)) : t('never'));
  function card(pair: BackupPair) {
    const { outgoing, incoming, source, destination } = pair;
    const backup = incoming?.unlinked ? incoming : (outgoing ?? incoming);
    if (!backup) return null;
    const id = `${backup.serverId}:${backup.id}`;
    const retained = incoming?.unlinked;
    const latest = incoming ?? backup;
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
    const editable = outgoing && incoming && source && destination && !retained && !outgoing.pending;
    const showSwitch = editable && !pending;
    const scheduleBadge = (
      <Badge
        backgroundColor={colors.surface.default}
        textColor={backup.active ? colors.text.success : colors.text.secondary}
        size="sm"
      >
        {t(backup.active ? 'enabled' : 'backups.paused')}
      </Badge>
    );
    const sourceOffline = errors.some((error) => error.serverId === source?.id);
    const destinationOffline = errors.some((error) => error.serverId === destination?.id);
    const space = !destinationOffline && !retained ? incoming?.space : undefined;
    const spaceWarning =
      space?.status === 'low'
        ? 'api.backup.lowSpace'
        : space?.status === 'unavailable'
          ? 'api.backup.spaceUnavailable'
          : undefined;
    const ready = outgoing && source && !pending && !retained && !sourceOffline;
    const pairRunning = outgoing?.running || incoming?.running;
    const status = !retained && !pending && transferStatus(backup);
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
          <BackupRoute backup={backup} route={route} compact={compact} />
          <WrappingRow style={{ columnGap: 16 }}>
            <Badge>{t(backup.entireLibrary ? 'backups.entireLibrary' : 'backups.partial')}</Badge>
            {selectedBackupCategories(backup).map((key) => {
              const MediaIcon = mediaIcons[key];
              return (
                <Row key={key} style={{ gap: 5 }}>
                  <MediaIcon size={16} color={colors.text.secondary} aria-hidden />
                  <SecondaryText>{t(`backups.media.${backupOption[key]}`)}</SecondaryText>
                </Row>
              );
            })}
            {retained ? (
              <Badge variant="info">{t('backups.retained')}</Badge>
            ) : pending ? (
              <Badge variant="warning">{t('backups.pending')}</Badge>
            ) : null}
            {!outgoing && !retained && <Badge>{t('backups.incoming')}</Badge>}
            {status && <Badge variant="warning">{t(`backups.transfer.${status}`)}</Badge>}
            {!showSwitch && busy?.id === id && <Badge>{t('loading')}</Badge>}
          </WrappingRow>
        </Section>

        {!retained && !pending && (
          <View
            pointerEvents="box-none"
            style={{ backgroundColor: colors.surface.weak, borderRadius: 12, padding: 12, gap: 8 }}
          >
            <View
              pointerEvents="box-none"
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
                flexWrap: 'wrap',
              }}
            >
              <Row pointerEvents="none" style={{ gap: 6 }}>
                <Icon.CalendarDays size={18} color={colors.primary.inverted} aria-hidden />
                <Text.M weight={600}>{t('schedule')}</Text.M>
              </Row>
              {showSwitch ? (
                <Switch
                  reverse
                  hitSlop={10}
                  style={{ flexShrink: 1, marginLeft: 'auto', borderRadius: parseFloat(theme.radius.full) }}
                  accessibilityLabel={`${t('backups.scheduled')} · ${route}`}
                  aria-busy={busy?.id === id}
                  checked={backup.active}
                  disabled={editDisabled}
                  onValueChange={(active) =>
                    run('backups.saveFailed', async () => {
                      await updatePair(pair, { ...backupSettings(backup), active });
                      toast.success('backupToggled', t(active ? 'backups.enabled' : 'backups.disabled'));
                    })
                  }
                >
                  {scheduleBadge}
                </Switch>
              ) : (
                <View pointerEvents="none">{scheduleBadge}</View>
              )}
            </View>
            <RunTime pointerEvents="none" accessible>
              <SecondaryText>{t('backups.lastRun')}</SecondaryText>
              <Text.S weight={500}>{date(backup.lastRunAt)}</Text.S>
            </RunTime>
            {(backup.running || backup.retryCount > 0) && backup.totalBytes != null && (
              <RunTime pointerEvents="none" accessible>
                <SecondaryText>{t('backups.transfer.progress')}</SecondaryText>
                <Text.S weight={500}>
                  {t('backups.transfer.bytes', {
                    done: fileSize(backup.processedBytes),
                    total: fileSize(backup.totalBytes),
                  })}
                </Text.S>
              </RunTime>
            )}
            {latest.lastCapturedAt && (
              <RunTime pointerEvents="none" accessible>
                <SecondaryText>{t('backups.captured')}</SecondaryText>
                <Text.S weight={500}>{date(latest.lastCapturedAt)}</Text.S>
              </RunTime>
            )}
            <RunTime pointerEvents="none" accessible>
              <SecondaryText>{t(latest.lastCapturedAt ? 'backups.published' : 'backups.lastSuccess')}</SecondaryText>
              <Text.S weight={500}>{date(latest.lastSuccessAt)}</Text.S>
            </RunTime>
            {latest.lastCompleteAt && (
              <RunTime pointerEvents="none" accessible>
                <SecondaryText>{t('backups.lastComplete')}</SecondaryText>
                <Text.S weight={500}>{date(latest.lastCompleteAt)}</Text.S>
              </RunTime>
            )}
            {latest.recoveryWarning && (
              <Text.S color={colors.text.warning}>{t(`backups.${latest.recoveryWarning}`)}</Text.S>
            )}
            {backup.missedSince && (
              <Text.S color={colors.text.warning}>
                {t('backups.transfer.missed', { date: date(backup.missedSince) })}
              </Text.S>
            )}
            {backup.overdue && !backup.missedSince && (
              <Text.S color={colors.text.warning}>{t('backups.overdue')}</Text.S>
            )}
            {ready && !backup.running && (
              <RunTime pointerEvents="none" accessible>
                <SecondaryText>{t(backup.retryCount ? 'backups.transfer.retry' : 'backups.nextRun')}</SecondaryText>
                <Text.S weight={500}>{backup.nextRunAt ? date(backup.nextRunAt) : '—'}</Text.S>
              </RunTime>
            )}
          </View>
        )}

        {!!backup.shortfallBytes && (
          <Text.S color={colors.text.warning}>
            {t('backups.allowance.shortfall', { size: fileSize(backup.shortfallBytes) })}
          </Text.S>
        )}
        {incoming?.space && destination && !destinationOffline && (
          <View pointerEvents="box-none" style={{ gap: 4 }}>
            <BackupUsage space={incoming.space} />
            {incoming.space.uncertain ? (
              <>
                <Text.S color={colors.text.warning}>{t('api.backup.accounting')}</Text.S>
                <Button
                  size="small"
                  variant="secondary"
                  disabled={Boolean(busy)}
                  onPress={() =>
                    run('backups.saveFailed', async () => {
                      await destination.client.backups.recount(incoming.id);
                      toast.success('backupSaved', t('backups.allowance.rescanned'));
                    })
                  }
                >
                  {t('backups.allowance.recount')}
                </Button>
              </>
            ) : (
              !retained && (
                <RunTime>
                  <View style={{ flex: 1 }}>
                    <SecondaryText>
                      {incoming.space.allowanceMiB == null
                        ? t('backups.allowance.shared')
                        : t('backups.allowance.limited', {
                            limit: fileSize(incoming.space.allowanceMiB * 1024 * 1024),
                          })}
                    </SecondaryText>
                    {incoming.space.remainingBytes != null && (
                      <SecondaryText>
                        {t('backups.allowance.remaining', { remaining: fileSize(incoming.space.remainingBytes) })}
                      </SecondaryText>
                    )}
                  </View>
                  <Button
                    size="small"
                    variant="secondary"
                    disabled={Boolean(busy)}
                    onPress={() => openModal(<BackupAllowanceModal server={destination} backup={incoming} />)}
                  >
                    {t('backups.allowance.title')}
                  </Button>
                </RunTime>
              )
            )}
          </View>
        )}
        {space && destination && (
          <View pointerEvents="box-none" style={{ gap: 4 }}>
            <RunTime>
              <SecondaryText>
                {space.availableBytes === null
                  ? t('backups.spaceUnavailable')
                  : t('backups.freeSpace', { size: fileSize(space.availableBytes) })}
              </SecondaryText>
              <Button
                size="small"
                variant="secondary"
                disabled={Boolean(busy)}
                onPress={() => openModal(<BackupReserveModal server={destination} reserveMiB={space.reserveMiB} />)}
              >
                {t('backups.reserve')}
              </Button>
            </RunTime>
            {spaceWarning && spaceWarning !== backup.lastError && (
              <Text.S color={colors.text.warning}>{t(spaceWarning)}</Text.S>
            )}
          </View>
        )}
        {incoming && destination && !destinationOffline && (
          <RunTime>
            <SecondaryText>
              {incoming.holdDays
                ? `${incoming.holdDays} ${t('count.day', { count: incoming.holdDays })}`
                : t('backups.hold.off')}
            </SecondaryText>
            <Button
              size="small"
              variant="secondary"
              disabled={Boolean(busy || incoming.pendingDeletion)}
              onPress={() => openModal(<BackupHoldModal server={destination} backup={incoming} />)}
            >
              {t('backups.hold.title')}
            </Button>
          </RunTime>
        )}
        <WrappingRow style={{ justifyContent: 'flex-end' }}>
          {source && outgoing && !sourceOffline && <LocalBackupAction server={source} backup={outgoing} />}
          {destination && incoming && !destinationOffline && (
            <LocalBackupAction server={destination} backup={incoming} />
          )}
        </WrappingRow>
        {incoming?.frozen && <Text.S color={colors.text.warning}>{t('api.backup.frozen')}</Text.S>}
        <BackupSummary backup={backup} incoming={incoming} route={route} date={date} />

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
        {/* Only plain native Views translate box-none into the web hit-testing rules. */}
        <View
          pointerEvents="box-none"
          style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 8, marginTop: 'auto' }}
        >
          {(!retained || outgoing) && (
            <IconButton
              icon={Icon.Unlink}
              tone="secondary"
              variant="link"
              accessibilityLabel={t('backups.unlink')}
              disabled={disabled}
              onPress={unlink}
              style={{ marginRight: 'auto' }}
            />
          )}
          {access && incoming?.pendingDeletion !== 'all' && (
            <Button
              variant="secondary"
              size={compact ? 'small' : 'medium'}
              style={{ minHeight: 40 }}
              onPress={() => openModal(<BackupSnapshotsModal {...access} />)}
              disabled={Boolean(busy)}
            >
              {t('backups.snapshots.title')}
            </Button>
          )}
          {ready && (
            <Button
              size={compact ? 'small' : 'medium'}
              style={{ minHeight: 40 }}
              disabled={disabled}
              onPress={() =>
                run('backups.triggerFailed', async () => {
                  await source.client.backups.trigger(outgoing.id);
                  toast.success('backupStarted', t('backups.triggered'), { description: source.label });
                })
              }
            >
              {!compact && <Icon.Play size={16} aria-hidden />}
              {t('backups.trigger')}
            </Button>
          )}
          {pending && outgoing?.pending && source && destination && (
            <Button
              onPress={() =>
                !incoming
                  ? openModal(<BackupAllowanceModal server={destination} source={source} backup={outgoing} />)
                  : run('backups.saveFailed', async () => {
                      await finishPair(source, destination, outgoing);
                      toast.success('backupSaved', t('backups.created'));
                    })
              }
              disabled={disabled}
            >
              {t('backups.retryPair')}
            </Button>
          )}
          {retained && !incoming.frozen && destination && (
            <Button
              variant="destructive"
              disabled={Boolean(busy || (incoming.pendingDeletion && incoming.pendingDeletion !== 'all'))}
              onPress={() => openModal(<BackupSnapshotsModal server={destination} backup={incoming} clearRetained />)}
            >
              <Icon.Trash size={16} aria-hidden />
              {t(incoming.pendingDeletion ? 'backups.retryCleanup' : 'backups.clear')}
            </Button>
          )}
        </View>
      </Card>
    );
  }

  return (
    <BaseLayout
      title={t('nav.backups')}
      refresh={{ page: 'backups', serverIds: servers.map((server) => server.id) }}
      refreshing={state === 'refreshing'}
      action={
        canCreate &&
        pairs.length > 0 && <AddButton label={t('backups.create')} onPress={() => form()} disabled={Boolean(busy)} />
      }
    >
      {owner && pairs.length > 0 && (
        <WrappingRow>
          <Button variant="secondary" onPress={drive}>
            <Icon.HardDrive size={18} aria-hidden />
            {t('backups.drive.title')}
          </Button>
          <Button variant="secondary" onPress={recover}>
            <Icon.History size={18} aria-hidden />
            {t('backups.recovery.title')}
          </Button>
        </WrappingRow>
      )}
      <ServerErrors disconnected="backups" errors={errors} />
      {state === 'empty' && servers.length > 0 && (
        <>
          <WrappingGrid>
            {owner && (
              <Destination>
                <Row>
                  <DirectionMark>
                    <Icon.HardDrive size={24} color={colors.primary.inverted} aria-hidden />
                  </DirectionMark>
                  <ItemDetails>
                    <Text.H3>{t('backups.drive.title')}</Text.H3>
                  </ItemDetails>
                </Row>
                <SecondaryText>{t('backups.drive.help')}</SecondaryText>
                <Button onPress={drive}>
                  {t('backups.drive.open')}
                  <Icon.ArrowRight size={18} aria-hidden />
                </Button>
              </Destination>
            )}
            <Destination>
              <Row>
                <DirectionMark>
                  <Icon.Server size={24} color={colors.primary.inverted} aria-hidden />
                </DirectionMark>
                <ItemDetails>
                  <Text.H3>{t('backups.serverBackup')}</Text.H3>
                </ItemDetails>
              </Row>
              <SecondaryText>{t(canCreate ? 'backups.createHelp' : 'backups.serversHelp')}</SecondaryText>
              <Button
                variant={owner ? 'secondary' : 'primary'}
                onPress={() => (canCreate ? form() : router.push('/connections'))}
              >
                {t(canCreate ? 'backups.create' : 'settings.manage')}
              </Button>
            </Destination>
          </WrappingGrid>
          {owner && (
            <ListRow
              accessibilityLabel={t('backups.recovery.title')}
              leading={<Icon.History size={22} color={colors.primary.inverted} aria-hidden />}
              title={t('backups.recovery.title')}
              description={t('backups.recovery.open')}
              trailing={<Icon.ChevronRight size={20} color={colors.text.secondary} aria-hidden />}
              onPress={recover}
            />
          )}
        </>
      )}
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
