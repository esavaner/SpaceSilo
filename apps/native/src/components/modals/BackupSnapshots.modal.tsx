import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { BackupBrowseResponse, BackupResponse } from '@repo/shared/common';
import {
  Button,
  Checkbox,
  Icon,
  InputInfo,
  ListRow,
  Modal,
  ModalButtons,
  ModalTitle,
  Text,
  useModal,
} from '@repo/shared/native';
import { toast } from '@repo/shared/native/toast';
import { CompactStack, SecondaryText, WrappingRow } from '@/components/layout';
import { tApiErr } from '@/i18n/translate';
import type { ServerConnectionWithClient } from '@/providers/ServerProvider';
import { fileSize } from '@/utils/common';

type Props = {
  server: ServerConnectionWithClient;
  backup: BackupResponse;
  canRestore: boolean;
};

type Location = { snapshot?: BackupBrowseResponse['snapshots'][number]; path: string; offset: number };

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
  const date = (value: string) => new Date(value).toLocaleString(i18n.language);
  const route = t('backups.route', { source: backup.sourceServerLabel, destination: backup.destinationServerLabel });
  const select = (value: string) => {
    setReplace(false);
    setSelection(value);
  };

  const restore = async () => {
    if (!snapshot || selection === undefined || !canRestore || restoring) return;
    setRestoring(true);
    try {
      const result = await api.restore(backup.id, {
        snapshot: snapshot.id,
        path: selection,
        notes: replace ? 'replace' : 'merge',
      });
      toast.success(t('backups.snapshots.done', { restored: result.restored, skipped: result.skipped }));
      closeModal();
    } catch (problem) {
      toast.error(tApiErr(t, problem, 'backups.snapshots.restoreFailed'));
    } finally {
      // A partial restore can leave verified items in place even if a later item failed.
      for (const resource of ['files', 'file-search', 'gallery', 'notes', 'trash', 'backups']) {
        void queries.invalidateQueries({ queryKey: [resource, server.id] });
      }
      setRestoring(false);
    }
  };

  if (selection !== undefined && snapshot) {
    const includesNotes = selection
      ? selection.split('/')[0] === 'notes'
      : data?.entries.some((entry) => entry.name === 'notes');
    return (
      <Modal closeLabel={t('close')} accessibilityLabel={title} disableClickOutside={restoring}>
        <ModalTitle>{title}</ModalTitle>
        <Text.M weight={600}>
          {backup.sourceServerLabel} · {date(snapshot.createdAt)}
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
    <Modal closeLabel={t('close')} accessibilityLabel={title}>
      <ModalTitle>{title}</ModalTitle>
      <Text.M weight={600}>{route}</Text.M>
      {snapshot && (
        <SecondaryText selectable>{[date(snapshot.createdAt), path].filter(Boolean).join(' · ')}</SecondaryText>
      )}
      {!canRestore && <SecondaryText>{t('backups.snapshots.readOnly')}</SecondaryText>}
      {isPending && <SecondaryText>{t('loading')}</SecondaryText>}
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
              <SecondaryText>{t('backups.snapshots.emptyFolder')}</SecondaryText>
            ) : (
              data.entries.map(({ name, directory, size }) => {
                const child = path ? `${path}/${name}` : name;
                const open = directory
                  ? () => setHistory([...history, { snapshot, path: child, offset: 0 }])
                  : canRestore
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
            data.snapshots.map((item) => (
              <ListRow
                key={item.id}
                title={date(item.createdAt)}
                leading={<Icon.DatabaseBackup size={20} aria-hidden />}
                trailing={<Icon.ChevronRight size={16} aria-hidden />}
                onPress={() => setHistory([...history, { snapshot: item, path: '', offset: 0 }])}
              />
            ))
          ) : (
            <SecondaryText>{t('backups.snapshots.empty')}</SecondaryText>
          )}
          {data.nextOffset !== undefined && (
            <WrappingRow>
              <Button
                variant="secondary"
                onPress={() => setHistory([...history, { snapshot, path, offset: data.nextOffset! }])}
              >
                {t('backups.snapshots.next')}
              </Button>
            </WrappingRow>
          )}
        </CompactStack>
      )}
      <ModalButtons>
        {history.length > 1 ? (
          <Button variant="secondary" onPress={() => setHistory(history.slice(0, -1))}>
            <Icon.ChevronLeft size={18} aria-hidden />
            {t('backups.snapshots.back')}
          </Button>
        ) : (
          <Button variant="secondary" onPress={closeModal}>
            {t('close')}
          </Button>
        )}
        {canRestore && snapshot && data && !error && (
          <Button onPress={() => select(path)}>
            {t(path ? 'backups.snapshots.restoreFolder' : 'backups.snapshots.restoreAll')}
          </Button>
        )}
      </ModalButtons>
    </Modal>
  );
}
