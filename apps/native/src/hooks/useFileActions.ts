import { toast } from '@repo/shared/native/toast';
import { useFilesContext } from '@/providers/FilesProvider';
import { useServerClient } from '@/hooks/useServerQueries';
import { useModal } from '@repo/shared/native';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import {
  type CopyFileRequest,
  type CreateFolderRequest,
  type FileActionResponse,
  type MoveFileRequest,
  type RemoveFileRequest,
} from '@repo/shared/common';
import { tApiErr, translateDescriptor } from '@/i18n/translate';

type RequestWithServerId<T> = T & {
  serverId: string;
};

export const useFileActions = () => {
  const { t } = useTranslation();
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

  const { mutate: copy, isPending: isCopyPending } = useMutation({
    mutationKey: ['copyFiles'],
    mutationFn: ({ serverId, ...data }: RequestWithServerId<CopyFileRequest>) =>
      getServerClient(serverId).files.copy(data),
    onSuccess: onSuccess('api.file.copied'),
    onError: onError('files.copyFailed'),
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

  const { mutate: move, isPending: isMovePending } = useMutation({
    mutationKey: ['moveFiles'],
    mutationFn: ({ serverId, ...data }: RequestWithServerId<MoveFileRequest>) =>
      getServerClient(serverId).files.move(data),
    onSuccess: onSuccess('api.file.moved'),
    onError: onError('files.moveFailed'),
  });

  const { mutate: remove, isPending: isRemovePending } = useMutation({
    mutationKey: ['removeFiles'],
    mutationFn: ({ serverId, ...data }: RequestWithServerId<RemoveFileRequest>) =>
      getServerClient(serverId).files.remove(data),
    onSuccess: onSuccess('api.file.removed'),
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
    copy,
    create,
    move,
    remove,
    rename,
    isPending: isCopyPending || isCreatePending || isMovePending || isRemovePending || isRenamePending,
  };
};
