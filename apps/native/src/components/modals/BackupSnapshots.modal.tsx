import { fileResources, galleryResources, invalidateServerQueries } from '@/utils/list-state';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { childFileUri, removesLastComplete, type BackupSnapshot, type BackupResponse } from '@repo/shared/common';
import {
  Button,
  Checkbox,
  EmptyState,
  ErrorMessage,
  Icon,
  IconButton,
  ListRow,
  LoadingState,
  Modal,
  ModalButtons,
  Text,
  useModal,
  useThemeColors,
} from '@repo/shared/native';
import { toast } from '@/lib/toast';
import { CompactStack, ItemDetails, Row, SecondaryText } from '@/components/layout';
import { tApiErr } from '@/i18n/translate';
import type { ServerConnectionWithClient } from '@/providers/ServerProvider';
import { deletionWarning } from '@/utils/backup-pairs';
import { fileSize } from '@/utils/common';
import { shortDateFormatter, timeFormatter } from '@/utils/dates';
import { FormModal } from './Confirm.modal';

type Props = {
  server: ServerConnectionWithClient;
  backup: BackupResponse;
  restoreFrom?: { server: ServerConnectionWithClient; id: string };
  clearRetained?: boolean;
};

type Location = {
  snapshot?: Exclude<BackupSnapshot, { damage: 'identifier' | 'manifest' }>;
  path: string;
  offset: number;
};

export function BackupSnapshotsModal({ server, backup, restoreFrom, clearRetained }: Props) {
  const { t, i18n } = useTranslation();
  const colors = useThemeColors();
  const day = shortDateFormatter(i18n.language);
  const time = timeFormatter(i18n.language);
  const heldUntil = (value: string) => {
    const date = new Date(value);
    return t('backups.hold.until', { date: `${day.format(date)} · ${time.format(date)}` });
  };
  const { closeModal } = useModal();
  const queries = useQueryClient();
  const [history, setHistory] = useState<Location[]>([{ path: '', offset: 0 }]);
  const { snapshot, path, offset } = history[history.length - 1];
  const [selection, setSelection] = useState<string>();
  const [replace, setReplace] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [deletion, setDeletion] = useState<{ id: string; revision: string }>();
  const [deleting, setDeleting] = useState(false);
  const [confirmed, setConfirmed] = useState<string>();
  const [confirmError, setConfirmError] = useState(false);
  const [pinning, setPinning] = useState<string>();
  const api = server.client.backups;
  const { data, error, isPending, refetch } = useQuery({
    queryKey: ['backup-snapshots', server.id, backup.id, snapshot?.id, path, offset],
    queryFn: ({ signal }) => api.browse(backup.id, { snapshot: snapshot?.id, path, offset }, signal),
    networkMode: 'always',
    retry: false,
    gcTime: 0,
  });
  const title = t(selection === undefined ? 'backups.snapshots.title' : 'backups.snapshots.confirm');
  const label = (item: BackupSnapshot) => {
    if (!item.createdAt) return item.id ?? t('backups.snapshots.unknown');
    const date = new Date(item.createdAt);
    return `${day.format(date)} · ${time.format(date)}`;
  };
  const warning = (item: BackupSnapshot) => {
    if (item.damage === 'identifier') return t('backups.snapshots.identifier');
    if (item.damage === 'manifest') return t('backups.snapshots.manifest');
    if (item.damage === 'metadata') {
      const { totalCount: count, totalSizeBytes } = item.stats;
      return [
        t(item.createdAt ? 'backups.snapshots.recovered' : 'backups.snapshots.dateMissing'),
        `${count} ${t('count.item', { count })}`,
        fileSize(totalSizeBytes),
      ].join(' · ');
    }
  };
  const restoreEnabled = !!restoreFrom && !!snapshot?.createdAt;
  const route = t('backups.route', { source: backup.sourceServerLabel, destination: backup.destinationServerLabel });
  const select = (value: string) => {
    setReplace(false);
    setSelection(value);
  };

  const restore = async () => {
    if (!snapshot?.createdAt || selection === undefined || !restoreFrom || restoring) return;
    setRestoring(true);
    try {
      const result = await restoreFrom.server.client.backups.restore(restoreFrom.id, {
        snapshot: snapshot.id,
        path: selection,
        notes: replace ? 'replace' : 'merge',
      });
      toast.success(
        'snapshotRestored',
        t('backups.snapshots.done', { restored: result.restored, skipped: result.skipped })
      );
      closeModal();
    } catch (problem) {
      toast.error('snapshotRestoreFailed', tApiErr(t, problem, 'backups.snapshots.restoreFailed'));
    } finally {
      // A partial restore can leave verified items in place even if a later item failed.
      invalidateServerQueries(queries, restoreFrom.server.id, [
        ...fileResources,
        ...galleryResources,
        'notes',
        'trash',
        'backups',
      ]);
      setRestoring(false);
    }
  };

  const revision = backup.direction === 'incoming' && !error ? data?.revision : undefined;
  const setPin = async (id: string, pinned: boolean) => {
    if (pinning || !revision) return;
    setPinning(id);
    try {
      await api.setSnapshotPin(backup.id, id, { pinned });
    } catch (problem) {
      toast.error('backupFailed', tApiErr(t, problem, 'backups.snapshots.pinFailed'), { description: server.label });
    } finally {
      await invalidateServerQueries(queries, server.id, ['backup-snapshots']);
      setPinning(undefined);
    }
  };
  const retry = data?.pendingDeletion === (clearRetained ? 'all' : deletion?.id);
  const changed = deletion && revision && deletion.revision !== revision;
  const cleanupBlocked = !!data?.pendingDeletion && !retry;
  const copies = data?.snapshots ?? [];
  const lastComplete = (clearRetained || deletion) && removesLastComplete(copies, deletion?.id);
  const confirmLastComplete = !!lastComplete && !!revision && confirmed === revision;
  const cancelDeletion = () => {
    setDeletion(undefined);
    setConfirmed(undefined);
    setConfirmError(false);
  };
  const remove = async () => {
    if (deleting || !revision || changed || cleanupBlocked) return;
    if (lastComplete && !confirmLastComplete) {
      setConfirmError(true);
      return;
    }
    let cleared = false;
    setDeleting(true);
    try {
      if (clearRetained && backup.unlinked) {
        await api.clearRetained(backup.id, { revision, confirmLastComplete });
        cleared = true;
        toast.success('backupCleared', t('backups.cleared'), { description: route });
        closeModal();
      } else if (deletion) {
        await api.deleteSnapshot(backup.id, deletion.id, { revision: deletion.revision, confirmLastComplete });
        toast.success('snapshotDeleted', t('backups.snapshots.deleted'), { description: route });
      }
    } catch (problem) {
      toast.error('backupFailed', tApiErr(t, problem, 'backups.cleanupFailed'), { description: server.label });
    } finally {
      const resources = ['backups', 'server-file-storage'];
      if (!cleared) resources.push('backup-snapshots');
      await invalidateServerQueries(queries, server.id, resources);
      cancelDeletion();
      setDeleting(false);
    }
  };

  const loadState = (
    <>
      {isPending && <LoadingState label={t('loading')} />}
      {error && (
        <CompactStack>
          <ErrorMessage>{tApiErr(t, error, 'backups.snapshots.loadFailed')}</ErrorMessage>
          <Button variant="secondary" onPress={() => void refetch()}>
            {t('retry')}
          </Button>
        </CompactStack>
      )}
    </>
  );
  if (clearRetained || deletion) {
    const blocked = copies.filter(
      (item) => (item.pinned || item.holdUntil) && (clearRetained || item.id === deletion?.id)
    );
    if (backup.frozen || blocked.length) {
      return (
        <Modal closeLabel={t('close')} title={t(clearRetained ? 'backups.clear' : 'backups.snapshots.delete')}>
          <Text.M weight={600}>{route}</Text.M>
          {backup.frozen && <Text.M>{t('api.backup.frozen')}</Text.M>}
          {blocked.some((item) => item.pinned) && <Text.M>{t('api.backup.pinned')}</Text.M>}
          {blocked.some((item) => item.holdUntil) && <Text.M>{t('api.backup.held')}</Text.M>}
          <CompactStack>
            {blocked.map((item) => (
              <Text.M key={item.id}>
                {label(item)}
                {item.holdUntil && ` · ${heldUntil(item.holdUntil)}`}
              </Text.M>
            ))}
          </CompactStack>
          <ModalButtons>
            <Button onPress={clearRetained ? closeModal : cancelDeletion}>{t('close')}</Button>
          </ModalButtons>
        </Modal>
      );
    }
    const selected = deletion && copies.find((item) => item.id === deletion.id);
    const risk = deletion && deletionWarning(copies, deletion.id);
    return (
      <FormModal
        size={clearRetained ? 'wide' : 'standard'}
        title={t(clearRetained ? 'backups.confirmClear' : 'backups.snapshots.confirmDelete')}
        destructive
        confirmLabel={t(retry ? 'backups.retryCleanup' : clearRetained ? 'backups.clear' : 'backups.snapshots.delete')}
        loading={deleting}
        onCancel={clearRetained ? undefined : cancelDeletion}
        onConfirm={remove}
      >
        <Text.M weight={600}>{route}</Text.M>
        <SecondaryText selectable>{t('backups.identifier', { id: backup.pairId })}</SecondaryText>
        {loadState}
        {(changed || (!revision && !isPending && !error)) && <ErrorMessage>{t('api.backup.changed')}</ErrorMessage>}
        {cleanupBlocked && <ErrorMessage>{t('backups.cleanupPending')}</ErrorMessage>}
        {clearRetained ? (
          <>
            <Text.M>{t('backups.clearHelp')}</Text.M>
            {data && !copies.length && !retry && <EmptyState description={t('backups.snapshots.empty')} />}
            <CompactStack>
              {copies.map((item, index) => (
                <SecondaryText key={item.id ?? index}>{label(item)}</SecondaryText>
              ))}
            </CompactStack>
          </>
        ) : (
          <>
            <Text.M selectable>{selected ? label(selected) : deletion?.id}</Text.M>
            {risk && <Text.M weight={600}>{t(`backups.snapshots.${risk}`)}</Text.M>}
            <Text.M>{t('backups.snapshots.deleteHelp')}</Text.M>
          </>
        )}
        {lastComplete && (
          <Checkbox
            required
            label={t('backups.snapshots.confirmLastComplete')}
            checked={confirmLastComplete}
            disabled={deleting}
            error={confirmError && !confirmLastComplete ? t('form.confirmRequired') : undefined}
            onValueChange={(checked) => setConfirmed(checked ? revision : undefined)}
          />
        )}
        {retry && <SecondaryText>{t('backups.cleanupPending')}</SecondaryText>}
      </FormModal>
    );
  }

  if (selection !== undefined && snapshot) {
    const includesNotes = selection
      ? selection.split('/')[0] === 'notes'
      : data?.entries.some((entry) => entry.name === 'notes');
    return (
      <FormModal
        title={title}
        destructive={replace}
        confirmLabel={t(replace ? 'backups.snapshots.restoreReplace' : 'backups.snapshots.restore')}
        loading={restoring}
        onCancel={() => setSelection(undefined)}
        onConfirm={restore}
      >
        <Text.M weight={600}>
          {backup.sourceServerLabel} · {label(snapshot)}
        </Text.M>
        <Text.M selectable>{selection || t('backups.snapshots.whole')}</Text.M>
        <SecondaryText>{t('backups.snapshots.restoreHelp')}</SecondaryText>
        {includesNotes && (
          <Checkbox
            label={t('backups.snapshots.replace')}
            info={t('backups.snapshots.mergeHelp')}
            disabled={restoring}
            checked={replace}
            onValueChange={setReplace}
          />
        )}
      </FormModal>
    );
  }

  const nextOffset = data?.nextOffset;
  const paginated = offset > 0 || nextOffset !== undefined;
  return (
    <Modal closeLabel={t('close')} title={title} size="wide" page={paginated ? offset : undefined}>
      <Text.M weight={600}>{route}</Text.M>
      {snapshot && <SecondaryText selectable>{[label(snapshot), path].filter(Boolean).join(' · ')}</SecondaryText>}
      {snapshot?.damage && <SecondaryText>{warning(snapshot)}</SecondaryText>}
      {!restoreFrom && <SecondaryText>{t('backups.snapshots.readOnly')}</SecondaryText>}
      {revision && !!data?.snapshots.length && <SecondaryText>{t('backups.snapshots.pinHelp')}</SecondaryText>}
      {loadState}
      {revision && !backup.frozen && data?.pendingDeletion && data.pendingDeletion !== 'all' && (
        <CompactStack>
          <SecondaryText>{t('backups.cleanupPending')}</SecondaryText>
          <Button variant="secondary" onPress={() => setDeletion({ id: data.pendingDeletion!, revision })}>
            {t('backups.retryCleanup')}
          </Button>
        </CompactStack>
      )}
      {data && (
        <CompactStack>
          {snapshot ? (
            data.entries.length === 0 ? (
              <EmptyState description={t('backups.snapshots.emptyFolder')} />
            ) : (
              data.entries.map(({ name, directory, size }) => {
                const child = childFileUri(path, name);
                const open = directory
                  ? () => setHistory([...history, { snapshot, path: child, offset: 0 }])
                  : restoreEnabled
                    ? () => select(child)
                    : undefined;
                return (
                  <ListRow
                    key={name}
                    title={name}
                    leading={
                      directory ? <Icon.Folder size={20} aria-hidden /> : <Icon.FileText size={20} aria-hidden />
                    }
                    description={directory ? undefined : fileSize(size)}
                    trailing={open && <Icon.ChevronRight size={16} aria-hidden />}
                    onPress={open}
                  />
                );
              })
            )
          ) : data.snapshots.length ? (
            data.snapshots.map((item, index) => {
              const open =
                item.damage === 'identifier' || item.damage === 'manifest'
                  ? undefined
                  : () => setHistory([...history, { snapshot: item, path: '', offset: 0 }]);
              const date = item.createdAt && new Date(item.createdAt);
              const published = !item.damage && item.publishedAt ? new Date(item.publishedAt) : undefined;
              const description = [
                item.pinned && t('backups.snapshots.pinned'),
                item.holdUntil && heldUntil(item.holdUntil),
                date && time.format(date),
                !item.damage && t(item.coverage === 'complete' ? 'backups.complete' : 'backups.partial'),
                published && t('backups.publishedDate', { date: day.format(published), time: time.format(published) }),
                warning(item),
              ]
                .filter(Boolean)
                .join(' · ');
              return (
                <Row
                  key={item.id ?? index}
                  style={{ backgroundColor: colors.surface.default, borderRadius: 12, gap: 0 }}
                >
                  <ItemDetails>
                    <ListRow
                      padded={false}
                      style={{ padding: 12 }}
                      title={date ? day.format(date) : label(item)}
                      description={description}
                      leading={<Icon.DatabaseBackup size={20} color={colors.primary.inverted} aria-hidden />}
                      trailing={open && <Icon.ChevronRight size={16} aria-hidden />}
                      onPress={open}
                    />
                  </ItemDetails>
                  {revision && item.id && (
                    <IconButton
                      icon={item.pinned ? Icon.PinOff : Icon.Pin}
                      variant="link"
                      center
                      loading={pinning === item.id}
                      disabled={!!pinning || (backup.frozen && item.pinned)}
                      style={{
                        marginRight: item.pinned || item.holdUntil || backup.frozen || data.pendingDeletion ? 8 : 0,
                      }}
                      accessibilityLabel={t(
                        item.pinned ? 'backups.snapshots.unpinLabel' : 'backups.snapshots.pinLabel',
                        {
                          date: label(item),
                        }
                      )}
                      onPress={() => setPin(item.id!, !item.pinned)}
                    />
                  )}
                  {revision &&
                    item.id &&
                    !item.pinned &&
                    !item.holdUntil &&
                    !backup.frozen &&
                    !data.pendingDeletion && (
                      <IconButton
                        icon={Icon.Trash}
                        disabled={!!pinning}
                        tone="error"
                        variant="link"
                        center
                        style={{ marginRight: 8 }}
                        title={t('backups.snapshots.delete')}
                        accessibilityLabel={t('backups.snapshots.deleteLabel', { date: label(item) })}
                        onPress={() => setDeletion({ id: item.id!, revision })}
                      />
                    )}
                </Row>
              );
            })
          ) : (
            <EmptyState description={t('backups.snapshots.empty')} />
          )}
        </CompactStack>
      )}
      <ModalButtons>
        {history.length > 1 ? (
          <Button variant="secondary" onPress={() => setHistory(history.slice(0, -1))}>
            <Icon.ChevronLeft size={18} aria-hidden />
            {t('back')}
          </Button>
        ) : (
          <Button onPress={closeModal}>{t('close')}</Button>
        )}
        {nextOffset !== undefined && (
          <Button variant="secondary" onPress={() => setHistory([...history, { snapshot, path, offset: nextOffset }])}>
            {t('pagination.next')}
            <Icon.ChevronRight size={18} aria-hidden />
          </Button>
        )}
        {restoreEnabled && data && !error && (
          <Button onPress={() => select(path)}>
            {t(path ? 'backups.snapshots.restoreFolder' : 'backups.snapshots.restoreAll')}
          </Button>
        )}
      </ModalButtons>
    </Modal>
  );
}
