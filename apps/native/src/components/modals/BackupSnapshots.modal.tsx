import { fileResources, galleryResources, invalidateServerQueries } from '@/utils/list-state';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { childFileUri, type BackupSnapshot, type BackupResponse } from '@repo/shared/common';
import {
  Button,
  Checkbox,
  EmptyState,
  Icon,
  InputInfo,
  ListRow,
  LoadingState,
  Modal,
  ModalButtons,
  Text,
  useModal,
  useThemeColors,
} from '@repo/shared/native';
import { toast } from '@/lib/toast';
import { CompactStack, ItemDetails, Row, SecondaryText, WrappingRow } from '@/components/layout';
import { tApiErr } from '@/i18n/translate';
import type { ServerConnectionWithClient } from '@/providers/ServerProvider';
import { deletionWarning } from '@/utils/backup-pairs';
import { fileSize } from '@/utils/common';
import { shortDateFormatter, timeFormatter } from '@/utils/dates';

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
  const { closeModal } = useModal();
  const queries = useQueryClient();
  const [history, setHistory] = useState<Location[]>([{ path: '', offset: 0 }]);
  const { snapshot, path, offset } = history[history.length - 1];
  const [selection, setSelection] = useState<string>();
  const [replace, setReplace] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [deletion, setDeletion] = useState<{ id: string; revision: string }>();
  const [deleting, setDeleting] = useState(false);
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
  const remove = async () => {
    if (deleting || !revision) return;
    let cleared = false;
    setDeleting(true);
    try {
      if (clearRetained && backup.unlinked) {
        await api.clearRetained(backup.id, { revision });
        cleared = true;
        toast.success('backupCleared', t('backups.cleared'), { description: route });
        closeModal();
      } else if (deletion) {
        await api.deleteSnapshot(backup.id, deletion.id, { revision: deletion.revision });
        toast.success('snapshotDeleted', t('backups.snapshots.deleted'), { description: route });
      }
    } catch (problem) {
      toast.error('backupFailed', tApiErr(t, problem, 'backups.cleanupFailed'), { description: server.label });
    } finally {
      const resources = ['backups', 'server-file-storage'];
      if (!cleared) resources.push('backup-snapshots');
      await invalidateServerQueries(queries, server.id, resources);
      setDeletion(undefined);
      setDeleting(false);
    }
  };

  const loadState = (
    <>
      {isPending && <LoadingState label={t('loading')} />}
      {error && (
        <CompactStack>
          <InputInfo error>{tApiErr(t, error, 'backups.snapshots.loadFailed')}</InputInfo>
          <Button variant="secondary" onPress={() => void refetch()}>
            {t('retry')}
          </Button>
        </CompactStack>
      )}
    </>
  );
  if (clearRetained || deletion) {
    const copies = data?.snapshots ?? [];
    const selected = deletion && copies.find((item) => item.id === deletion.id);
    const risk = deletion && deletionWarning(copies, deletion.id);
    const retry = data?.pendingDeletion === (clearRetained ? 'all' : deletion?.id);
    const changed = deletion && revision && deletion.revision !== revision;
    return (
      <Modal
        closeLabel={t('close')}
        title={t(clearRetained ? 'backups.confirmClear' : 'backups.snapshots.confirmDelete')}
        disableClickOutside={deleting}
      >
        <Text.M weight={600}>{route}</Text.M>
        <SecondaryText selectable>{t('backups.identifier', { id: backup.pairId })}</SecondaryText>
        {loadState}
        {changed && <InputInfo error>{t('api.backup.changed')}</InputInfo>}
        {clearRetained ? (
          <>
            <Text.M>{t('backups.clearHelp')}</Text.M>
            {data && !copies.length && !retry && <SecondaryText>{t('backups.snapshots.empty')}</SecondaryText>}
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
        {retry && <SecondaryText>{t('backups.cleanupPending')}</SecondaryText>}
        <ModalButtons>
          <Button
            variant="secondary"
            disabled={deleting}
            onPress={clearRetained ? closeModal : () => setDeletion(undefined)}
          >
            {t('cancel')}
          </Button>
          <Button
            variant="destructive"
            disabled={!revision || !!changed || (!!data?.pendingDeletion && !retry)}
            loading={deleting}
            onPress={remove}
          >
            {t(retry ? 'backups.retryCleanup' : clearRetained ? 'backups.clear' : 'backups.snapshots.delete')}
          </Button>
        </ModalButtons>
      </Modal>
    );
  }

  if (selection !== undefined && snapshot) {
    const includesNotes = selection
      ? selection.split('/')[0] === 'notes'
      : data?.entries.some((entry) => entry.name === 'notes');
    return (
      <Modal closeLabel={t('close')} title={title} disableClickOutside={restoring}>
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
        <ModalButtons>
          <Button variant="secondary" disabled={restoring} onPress={() => setSelection(undefined)}>
            {t('cancel')}
          </Button>
          <Button variant={replace ? 'destructive' : 'primary'} onPress={restore} loading={restoring}>
            {t(replace ? 'backups.snapshots.restoreReplace' : 'backups.snapshots.restore')}
          </Button>
        </ModalButtons>
      </Modal>
    );
  }

  return (
    <Modal closeLabel={t('close')} title={title} size="wide">
      <Text.M weight={600}>{route}</Text.M>
      {snapshot && <SecondaryText selectable>{[label(snapshot), path].filter(Boolean).join(' · ')}</SecondaryText>}
      {snapshot?.damage && <SecondaryText>{warning(snapshot)}</SecondaryText>}
      {!restoreFrom && <SecondaryText>{t('backups.snapshots.readOnly')}</SecondaryText>}
      {loadState}
      {revision && data?.pendingDeletion && data.pendingDeletion !== 'all' && (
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
              const description = [date && time.format(date), warning(item)].filter(Boolean).join(' · ');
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
                  {revision && item.id && !data.pendingDeletion && (
                    <Button
                      variant="link"
                      isIcon
                      center
                      style={{ marginRight: 8 }}
                      title={t('backups.snapshots.delete')}
                      accessibilityLabel={t('backups.snapshots.deleteLabel', { date: label(item) })}
                      onPress={() => setDeletion({ id: item.id!, revision })}
                    >
                      <Icon.Trash size={18} color={colors.text.error} aria-hidden />
                    </Button>
                  )}
                </Row>
              );
            })
          ) : (
            <EmptyState description={t('backups.snapshots.empty')} />
          )}
          {data.nextOffset !== undefined && (
            <WrappingRow>
              <Button
                variant="secondary"
                onPress={() => setHistory([...history, { snapshot, path, offset: data.nextOffset! }])}
              >
                {t('pagination.next')}
              </Button>
            </WrappingRow>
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
          <Button variant="secondary" onPress={closeModal}>
            {t('close')}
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
