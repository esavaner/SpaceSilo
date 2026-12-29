import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useServerClient } from '@/hooks/useServerQueries';
import { useServerContext } from '@/providers/ServerProvider';
import { tApiErr } from '@/i18n/translate';
import { toast } from '@/lib/toast';
import { invalidateTrash } from '@/utils/list-state';
import { Icon, InputInfo, Text, useModal, useThemeColors } from '@repo/shared/native';
import { getFileKey, type FileListItem } from '@/hooks/useFileList';
import { canEditShelf, useShelfList } from '@/hooks/useShelfList';
import { FormModal } from './Confirm.modal';
import { FileSelection } from './FileSelection';
import { Row } from '../layout';

type FileRemoveModalProps = {
  files: FileListItem[];
  onSuccess?: () => void;
};

export const FileRemoveModal = ({ files, onSuccess }: FileRemoveModalProps) => {
  const { t } = useTranslation();
  const colors = useThemeColors();
  const { allServers } = useServerContext();
  const queryClient = useQueryClient();
  const { closeModal } = useModal();
  const getServerClient = useServerClient();
  const serverIds = [...new Set(files.map((file) => file.serverId))];
  const { mutate: remove, isPending } = useMutation({
    mutationFn: async () => {
      const failures = new Map<string, unknown>();
      let moved = 0;
      // Bound concurrent requests and refresh the lists only once per selection.
      for (let start = 0; start < files.length; start += 6) {
        const batch = files.slice(start, start + 6);
        const results = await Promise.allSettled(
          batch.map(async ({ serverId, uri, shelfId }) =>
            getServerClient(serverId).files.remove({ shelfId, fileUri: uri })
          )
        );
        results.forEach((result, index) => {
          if (result.status === 'fulfilled') moved++;
          else failures.set(batch[index].serverId, result.reason);
        });
      }
      return { moved, failures };
    },
    onSuccess: ({ moved, failures }) => {
      if (moved) {
        closeModal();
        onSuccess?.();
        toast.success('movedToTrash', t('trash.moved', { count: moved }));
        for (const serverId of serverIds) void invalidateTrash(queryClient, { serverId, kind: 'file' });
      }
      for (const [serverId, error] of failures) {
        const server = allServers.find((candidate) => candidate.id === serverId)?.label ?? serverId;
        toast.error('trashFailed', t('trash.failed', { server, reason: tApiErr(t, error, 'files.removeFailed') }));
      }
    },
    onError: (error) => toast.error('trashFailed', tApiErr(t, error, 'files.removeFailed')),
  });
  const { findShelf } = useShelfList({ serverId: serverIds.length === 1 ? serverIds[0] : undefined });
  const [submitted, setSubmitted] = useState(false);
  const canRemove = files.length > 0 && files.every((file) => canEditShelf(findShelf(file)));

  return (
    <FormModal
      size={files.length > 1 ? 'wide' : 'standard'}
      title={t('files.remove')}
      message={t('trash.moveHelp')}
      confirmLabel={t('trash.move')}
      destructive
      loading={isPending}
      onConfirm={() => {
        setSubmitted(true);
        if (canRemove) remove();
      }}
    >
      <FileSelection files={files} title={files.length > 1 ? t('selected', { itemCount: files.length }) : undefined}>
        {(file) => {
          const ItemIcon = file.isDirectory ? Icon.Folder : Icon.FileText;
          return (
            <Row key={getFileKey(file)}>
              <ItemIcon size={18} color={colors.text.secondary} aria-hidden />
              <Text.S style={{ flex: 1 }}>{file.name}</Text.S>
            </Row>
          );
        }}
      </FileSelection>
      {submitted && !canRemove && <InputInfo error>{t('files.editRequired')}</InputInfo>}
    </FormModal>
  );
};
