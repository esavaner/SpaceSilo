import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { toast } from '@repo/shared/native/toast';
import { UploadCollisionModal } from '@/components/modals/UploadCollision.modal';
import type { FileUploadCollision } from '@/providers/FileUploadProvider';
import { tApiErr } from '@/i18n/translate';
import { transferItems } from '@/utils/file-transfers';
import type { FileListItem } from './useFileList';
import { useServerClient } from './useServerQueries';
import { useUploadCollision } from './useUploadCollision';

type Transfer = {
  action: 'move' | 'copy';
  serverId: string;
  items: FileListItem[];
  path: string;
  onSuccess?: () => void;
};

export function useFileTransfer() {
  const { t } = useTranslation();
  const getServerClient = useServerClient();
  const queryClient = useQueryClient();
  const { collision, requestCollision, resolveCollision } = useUploadCollision<FileUploadCollision>();
  const transfer = useMutation({
    mutationKey: ['transferFiles'],
    mutationFn: ({ action, serverId, items, path }: Transfer) => {
      const { files } = getServerClient(serverId);
      return transferItems(items, path, files[action], async ({ name, groupId, isDirectory, uri }) => {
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
    onSuccess: ({ succeeded, failed, skipped, outcomes }, { action, serverId, path, onSuccess }) => {
      if (succeeded) {
        onSuccess?.();
        for (const resource of ['files', 'file-search', 'server-file-storage'])
          void queryClient.invalidateQueries({ queryKey: [resource, serverId] });
      }
      const summary = t(action === 'move' ? 'files.moveSummary' : 'files.copySummary', {
        count: succeeded,
        path: '/' + path,
      });
      const skippedText = skipped ? t('files.skipped', { count: skipped }) : '';
      const message = [summary, skippedText].filter(Boolean).join(' · ');
      const failure = outcomes.find((outcome) => 'error' in outcome);
      if (failure) {
        const reason = tApiErr(t, failure.error, action === 'move' ? 'files.moveFailed' : 'files.copyFailed');
        toast.error([message, t('files.transferFailed', { count: failed, reason })].join(' · '));
      } else if (succeeded) {
        toast.success(message);
      } else if (skipped) toast.info(skippedText);
    },
    onError: (error, { action }) =>
      toast.error(tApiErr(t, error, action === 'move' ? 'files.moveFailed' : 'files.copyFailed')),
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
