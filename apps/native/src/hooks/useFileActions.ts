import { fileResources, invalidateServerQueries } from '@/utils/list-state';
import { toast } from '@/lib/toast';
import { useServerContext } from '@/providers/ServerProvider';
import { useServerClient } from '@/hooks/useServerQueries';
import { useModal } from '@repo/shared/native';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import {
  type CreateEntryRequest,
  type FileActionResponse,
  type MoveOrCopyFileRequest,
  type FilePathRequest,
} from '@repo/shared/common';
import { tApiErr, translateDescriptor } from '@/i18n/translate';

type RequestWithServerId<T> = T & {
  serverId: string;
};

export const useFileActions = (clearSelection?: () => void) => {
  const { t } = useTranslation();
  const { allServers } = useServerContext();
  const queryClient = useQueryClient();
  const { closeModal } = useModal();
  const getServerClient = useServerClient();

  const onSuccess =
    (fallbackKey: string) =>
    ({ message }: FileActionResponse, { serverId }: { serverId: string }) => {
      closeModal();
      toast.success('fileSaved', translateDescriptor(t, message, fallbackKey));
      invalidateServerQueries(queryClient, serverId, ['files', 'file-search']);
    };

  const onError = (key: string) => (error: Error) => {
    toast.error(key === 'files.removeFailed' ? 'trashFailed' : 'fileSaveFailed', tApiErr(t, error, key));
  };

  const { mutate: create, isPending: isCreatePending } = useMutation({
    mutationFn: ({ serverId, ...data }: RequestWithServerId<CreateEntryRequest>) =>
      getServerClient(serverId).files.createFolder(data),
    onSuccess: onSuccess('files.folderCreated'),
    onError: (error, { name }) => {
      const message = tApiErr(t, error);
      toast.error('fileSaveFailed', message === t('genericError') ? t('files.folderFailed', { name }) : message);
    },
  });

  const { mutate: remove, isPending: isRemovePending } = useMutation({
    mutationFn: async (items: RequestWithServerId<FilePathRequest>[]) => {
      const failures = new Map<string, unknown>();
      let moved = 0;
      // Bound concurrent requests and refresh the lists only once per selection.
      for (let start = 0; start < items.length; start += 6) {
        const batch = items.slice(start, start + 6);
        const results = await Promise.allSettled(
          batch.map(async ({ serverId, ...data }) => getServerClient(serverId).files.remove(data))
        );
        results.forEach((result, index) => {
          if (result.status === 'fulfilled') moved++;
          else failures.set(batch[index].serverId, result.reason);
        });
      }
      return { moved, failures };
    },
    onSuccess: ({ moved, failures }, items) => {
      if (moved) {
        closeModal();
        clearSelection?.();
        toast.success('movedToTrash', t('trashActions.moved', { count: moved }));
        for (const serverId of new Set(items.map((item) => item.serverId)))
          invalidateServerQueries(queryClient, serverId, [...fileResources, 'trash']);
      }
      for (const [serverId, error] of failures) {
        const server = allServers.find((candidate) => candidate.id === serverId)?.label ?? serverId;
        toast.error(
          'trashFailed',
          t('trashActions.failed', { server, reason: tApiErr(t, error, 'files.removeFailed') })
        );
      }
    },
    onError: onError('files.removeFailed'),
  });

  const { mutate: rename, isPending: isRenamePending } = useMutation({
    mutationFn: ({ serverId, ...data }: RequestWithServerId<MoveOrCopyFileRequest>) =>
      getServerClient(serverId).files.move(data),
    onSuccess: onSuccess('files.renamed'),
    onError: onError('files.renameFailed'),
  });

  return {
    create,
    remove,
    rename,
    isPending: isCreatePending || isRemovePending || isRenamePending,
  };
};
