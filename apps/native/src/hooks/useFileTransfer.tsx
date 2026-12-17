import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { toast } from '@repo/shared/native/toast';
import { UploadCollisionModal } from '@/components/modals/UploadCollision.modal';
import type { FileUploadCollision } from '@/providers/FileUploadProvider';
import { tApiErr } from '@/i18n/translate';
import { transferItems, type MoveTarget } from '@/utils/file-transfers';
import type { TransferAction } from '@/utils/group-transfers';
import { getGroupKey } from './useGroupList';
import type { FileListItem } from './useFileList';
import { useServerClient } from './useServerQueries';
import { useUploadCollision } from './useUploadCollision';

type Transfer = {
  action: TransferAction;
  target: MoveTarget;
  items: FileListItem[];
  onSuccess?: () => void;
  onFailure?: (message: string) => void;
  labels?: Map<string, string>;
};

function summary(
  t: TFunction,
  { action, target, labels, items }: Transfer,
  result: Awaited<ReturnType<typeof transferItems>>
) {
  const moveKey = items.some((item) => item.isDirectory) ? 'files.moveSummary' : 'files.moveFilesSummary';
  const completed = t(action === 'move' ? moveKey : 'files.copySummary', {
    count: result.succeeded,
    path: [labels?.get(getGroupKey(target)), '/' + target.path].filter(Boolean).join(' '),
  });
  return [
    completed,
    result.skipped && t('files.skipped', { count: result.skipped }),
    result.failed && t('files.transferFailed', { count: result.failed }),
  ]
    .filter(Boolean)
    .join(' · ');
}

export function useFileTransfer() {
  const { t } = useTranslation();
  const getServerClient = useServerClient();
  const queryClient = useQueryClient();
  const { collision, requestCollision, resolveCollision } = useUploadCollision<FileUploadCollision>();
  const transfer = useMutation({
    mutationFn: ({ action, target, items }: Transfer) => {
      const { files } = getServerClient(target.serverId);
      const { path } = target;
      return transferItems(items, target, action, files[action], async ({ name, groupId, isDirectory, uri }) => {
        const check = await files.checkUpload({ groupId, name, newPath: path, isDirectory });
        if (!check.collision) return;
        return requestCollision({
          ...check,
          id: uri,
          name,
          kind: 'file',
          canReplace: check.canReplace && uri !== (path ? path + '/' + name : name),
        });
      });
    },
    onSuccess: (result, request) => {
      const { action, target, onSuccess } = request;
      const { succeeded, skipped, outcomes } = result;
      if (succeeded) {
        onSuccess?.();
        for (const resource of ['files', 'file-search', 'server-file-storage'])
          void queryClient.invalidateQueries({ queryKey: [resource, target.serverId] });
      }
      const message = summary(t, request, result);
      const failure = outcomes.find((outcome) => 'error' in outcome);
      if (failure) {
        const reason = tApiErr(t, failure.error, action === 'move' ? 'files.moveFailed' : 'files.copyFailed');
        if (!succeeded && request.onFailure) request.onFailure(reason);
        else toast.error([message, reason].join(' · '));
      } else if (succeeded) {
        toast.success(message);
      } else if (skipped) toast.info(t('files.skipped', { count: skipped }));
    },
    onError: (error, { action, onFailure }) => {
      const reason = tApiErr(t, error, action === 'move' ? 'files.moveFailed' : 'files.copyFailed');
      if (onFailure) onFailure(reason);
      else toast.error(reason);
    },
  });
  const prompt = collision && (
    <UploadCollisionModal
      key={collision.id}
      collision={collision}
      onResolve={(action) => resolveCollision(collision.id, action)}
    />
  );
  return { transfer, prompt };
}
