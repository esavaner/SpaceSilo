import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import {
  Button,
  Modal,
  ModalButtons,
  ModalTitle,
  Pagination,
  Text,
  theme,
  useModal,
  usePagination,
} from '@repo/shared/native';
import { toast } from '@repo/shared/native/toast';
import { GroupTransferConfirmation, TransferCards, TransferLocation } from '@/components/GroupTransfer';
import { UploadCollisionModal } from '@/components/modals/UploadCollision.modal';
import type { FileUploadCollision } from '@/providers/FileUploadProvider';
import { tApiErr } from '@/i18n/translate';
import { fileParentPath } from '@/utils/file-pages';
import { alreadyHere, moveProblem, transferItems, type MoveTarget } from '@/utils/file-transfers';
import { crossesGroups, type TransferAction } from '@/utils/group-transfers';
import type { FileListItem } from './useFileList';
import { useServerClient } from './useServerQueries';
import { useUploadCollision } from './useUploadCollision';

type Transfer = {
  action: TransferAction;
  target: MoveTarget;
  items: FileListItem[];
  onSuccess?: () => void;
  labels?: Map<string, string>;
};

function summary(
  t: TFunction,
  { action, target, labels }: Transfer,
  result: Awaited<ReturnType<typeof transferItems>>
) {
  const completed = t(action === 'move' ? 'files.moveSummary' : 'files.copySummary', {
    count: result.succeeded,
    path: [labels?.get(target.groupId), '/' + target.path].filter(Boolean).join(' '),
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
  const { openModal } = useModal();
  const { transfer, prompt } = useTransferMutation();
  const start = (request: Transfer, onSettled?: () => void) => {
    const { items, target, action } = request;
    const problem = moveProblem(items, target);
    if (problem && !(action === 'copy' && problem === 'files.sameDirectory')) return toast.error(t(problem));
    if (crossesGroups(items, target)) openModal(<CrossGroupFileTransfer {...request} />);
    else transfer.mutate(request, { onSettled });
  };
  return { transfer, start, prompt };
}

function useTransferMutation() {
  const { t } = useTranslation();
  const getServerClient = useServerClient();
  const queryClient = useQueryClient();
  const { collision, requestCollision, resolveCollision } = useUploadCollision<FileUploadCollision>();
  const transfer = useMutation({
    mutationKey: ['transferFiles'],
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
        toast.error([message, reason].join(' · '));
      } else if (succeeded) {
        toast.success(message);
      } else if (skipped) toast.info(t('files.skipped', { count: skipped }));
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

function CrossGroupFileTransfer(request: Transfer) {
  const { t } = useTranslation();
  const { closeModal } = useModal();
  const { transfer } = useTransferMutation();
  const { items, target, action } = request;
  const { currentItems, currentPage, totalCount, itemsPerPage, paginate } = usePagination(transfer.data?.outcomes, 5);
  if (!transfer.isSuccess) {
    const skip = action === 'move' && items.some((item) => alreadyHere(item, target));
    return (
      <GroupTransferConfirmation
        action={action}
        items={items}
        target={target}
        sourcePath={fileParentPath(items[0].uri)}
        destinationPath={target.path ? '/' + target.path : t('home')}
        help={[t('files.keepExisting'), skip && t('files.skipExisting')].filter(Boolean).join(' ')}
        loading={transfer.isPending}
        onConfirm={(labels) => transfer.mutate({ ...request, labels })}
      />
    );
  }
  const label = (id: string) => transfer.variables.labels?.get(id) ?? id;
  const title = t('files.transferResults');
  return (
    <Modal closeLabel={t('close')} accessibilityLabel={title}>
      <ModalTitle>{title}</ModalTitle>
      <Text>{summary(t, transfer.variables, transfer.data)}</Text>
      {currentItems.map((outcome) => (
        <TransferCards
          key={outcome.groupId + ':' + outcome.fileUri}
          source={<TransferLocation label={label(outcome.groupId)} detail={outcome.fileUri} />}
        >
          {'error' in outcome ? (
            <Text.S color={theme.colors.text.error}>
              {tApiErr(t, outcome.error, action === 'move' ? 'files.moveFailed' : 'files.copyFailed')}
            </Text.S>
          ) : 'skipped' in outcome ? (
            <Text.S>{t('files.sameDirectory')}</Text.S>
          ) : (
            <TransferLocation label={label(outcome.destinationGroupId)} detail={outcome.filePath} />
          )}
        </TransferCards>
      ))}
      <Pagination
        variant="simple"
        currentPage={currentPage}
        totalCount={totalCount}
        perPage={itemsPerPage}
        paginate={paginate}
        labels={{ previous: t('trashActions.previous'), next: t('trashActions.next'), jump: t('trashActions.jump') }}
      />
      <ModalButtons>
        <Button onPress={closeModal}>{t('close')}</Button>
      </ModalButtons>
    </Modal>
  );
}
