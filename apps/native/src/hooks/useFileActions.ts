import { toast } from '@repo/shared/native/toast';
import { useServerContext } from '@/providers/ServerProvider';
import { useFilesContext } from '@/providers/FilesProvider';
import { useServerClient } from '@/hooks/useServerQueries';
import { useModal } from '@repo/shared/native';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import {
  type CreateFolderRequest,
  type FileActionResponse,
  type MoveFileRequest,
  type RemoveFileRequest,
} from '@repo/shared/common';
import { transferItems } from '@/utils/file-transfers';
import type { FileListItem } from './useFileList';
import { tApiErr, translateDescriptor } from '@/i18n/translate';

type RequestWithServerId<T> = T & {
  serverId: string;
};

export const useFileActions = () => {
  const { t } = useTranslation();
  const { allServers } = useServerContext();
  const queryClient = useQueryClient();
  const { closeModal } = useModal();
  const { handleClearSelection } = useFilesContext();
  const getServerClient = useServerClient();

  const onSuccess =
    (fallbackKey: string) =>
    ({ message }: FileActionResponse) => {
      closeModal();
      handleClearSelection();
      toast.success(translateDescriptor(t, message, fallbackKey));
      queryClient.invalidateQueries({ queryKey: ['files'] });
    };

  const onError = (key: string) => (error: Error) => {
    toast.error(tApiErr(t, error, key));
  };

  const transfer = useMutation({
    mutationKey: ['transferFiles'],
    mutationFn: ({
      action,
      serverId,
      items,
      path,
    }: {
      action: 'move' | 'copy';
      serverId: string;
      items: FileListItem[];
      path: string;
    }) => transferItems(items, path, (dto) => getServerClient(serverId).files[action](dto)),
    onSuccess: ({ succeeded }, { serverId }) => {
      if (!succeeded) return;
      handleClearSelection();
      for (const resource of ['files', 'file-search', 'server-file-storage'])
        void queryClient.invalidateQueries({ queryKey: [resource, serverId] });
    },
  });

  const { mutate: create, isPending: isCreatePending } = useMutation({
    mutationKey: ['createFolder'],
    mutationFn: ({ serverId, ...data }: RequestWithServerId<CreateFolderRequest>) =>
      getServerClient(serverId).files.createFolder(data),
    onSuccess: onSuccess('files.folderCreated'),
    onError: (error, { name }) => {
      const message = tApiErr(t, error);
      toast.error(message === t('genericError') ? t('files.folderFailed', { name }) : message);
    },
  });

  const { mutate: remove, isPending: isRemovePending } = useMutation({
    mutationKey: ['removeFiles'],
    mutationFn: async (items: RequestWithServerId<RemoveFileRequest>[]) => {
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
    onSuccess: ({ moved, failures }) => {
      if (moved) {
        closeModal();
        handleClearSelection();
        toast.success(t('trashActions.moved', { count: moved }));
        for (const resource of ['files', 'file-search', 'trash', 'server-file-storage'])
          queryClient.invalidateQueries({ queryKey: [resource] });
      }
      for (const [serverId, error] of failures) {
        const server = allServers.find((candidate) => candidate.id === serverId)?.label ?? serverId;
        toast.error(t('trashActions.failed', { server, reason: tApiErr(t, error, 'files.removeFailed') }));
      }
    },
    onError: onError('files.removeFailed'),
  });

  const { mutate: rename, isPending: isRenamePending } = useMutation({
    mutationKey: ['renameFiles'],
    mutationFn: ({ serverId, ...data }: RequestWithServerId<MoveFileRequest>) =>
      getServerClient(serverId).files.move(data),
    onSuccess: onSuccess('files.renamed'),
    onError: onError('files.renameFailed'),
  });

  return {
    transfer,
    create,
    remove,
    rename,
    isPending: transfer.isPending || isCreatePending || isRemovePending || isRenamePending,
  };
};
