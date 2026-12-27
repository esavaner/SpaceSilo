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
} from '@repo/shared/native';
import { toast } from '@/lib/toast';
import { CompactStack, SecondaryText, WrappingRow } from '@/components/layout';
import { tApiErr } from '@/i18n/translate';
import type { ServerConnectionWithClient } from '@/providers/ServerProvider';
import { fileSize } from '@/utils/common';

type Props = {
  server: ServerConnectionWithClient;
  backup: BackupResponse;
  canRestore: boolean;
};

type Location = {
  snapshot?: Exclude<BackupSnapshot, { damage: 'identifier' | 'manifest' }>;
  path: string;
  offset: number;
};

export function BackupSnapshotsModal({ server, backup, canRestore }: Props) {
  const { t, i18n } = useTranslation();
  const { closeModal } = useModal();
  const queries = useQueryClient();
  const [history, setHistory] = useState<Location[]>([{ path: '', offset: 0 }]);
  const { snapshot, path, offset } = history[history.length - 1];
  const [selection, setSelection] = useState<string>();
  const [replace, setReplace] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const api = server.client.backups;
  const { data, error, isPending, refetch } = useQuery({
    queryKey: ['backup-snapshots', server.id, backup.id, snapshot?.id, path, offset],
    queryFn: ({ signal }) => api.browse(backup.id, { snapshot: snapshot?.id, path, offset }, signal),
    networkMode: 'always',
    retry: false,
    gcTime: 0,
  });
  const title = t(selection === undefined ? 'backups.snapshots.title' : 'backups.snapshots.confirm');
  const label = (item: BackupSnapshot) =>
    item.createdAt
      ? new Date(item.createdAt).toLocaleString(i18n.language)
      : (item.id ?? t('backups.snapshots.unknown'));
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
  const restoreEnabled = canRestore && !!snapshot?.createdAt;
  const route = t('backups.route', { source: backup.sourceServerLabel, destination: backup.destinationServerLabel });
  const select = (value: string) => {
    setReplace(false);
    setSelection(value);
  };

  const restore = async () => {
    if (!snapshot || selection === undefined || !restoreEnabled || restoring) return;
    setRestoring(true);
    try {
      const result = await api.restore(backup.id, {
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
      invalidateServerQueries(queries, server.id, [...fileResources, ...galleryResources, 'notes', 'trash', 'backups']);
      setRestoring(false);
    }
  };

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
      {!canRestore && <SecondaryText>{t('backups.snapshots.readOnly')}</SecondaryText>}
      {isPending && <LoadingState label={t('loading')} />}
      {error && (
        <CompactStack>
          <InputInfo error>{tApiErr(t, error, 'backups.snapshots.loadFailed')}</InputInfo>
          <Button variant="secondary" onPress={() => void refetch()}>
            {t('retry')}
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
              return (
                <ListRow
                  key={item.id ?? index}
                  title={label(item)}
                  description={warning(item)}
                  leading={<Icon.DatabaseBackup size={20} aria-hidden />}
                  trailing={open && <Icon.ChevronRight size={16} aria-hidden />}
                  onPress={open}
                />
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
