import { useTranslation } from 'react-i18next';
import { useFileActions } from '@/hooks/useFileActions';
import { Pagination, Text, usePagination } from '@repo/shared/native';
import { getFileKey, type FileListItem } from '@/hooks/useFileList';
import { canEditGroup } from '@/hooks/useGroupList';
import { useFilesContext } from '@/providers/FilesProvider';
import { ConfirmModal } from './Confirm.modal';

type FileRemoveModalProps = {
  files: FileListItem[];
};

export const FileRemoveModal = ({ files }: FileRemoveModalProps) => {
  const { t } = useTranslation();
  const { remove, isPending } = useFileActions();
  const { groups } = useFilesContext();
  const { currentItems, currentPage, totalCount, itemsPerPage, paginate } = usePagination(files, 5);
  const canRemove =
    files.length > 0 &&
    files.every((file) => {
      const group = groups.find((candidate) => candidate.serverId === file.serverId && candidate.id === file.groupId);
      return Boolean(group && canEditGroup(group));
    });

  return (
    <ConfirmModal
      title={t('files.remove')}
      message={t('trashActions.moveHelp')}
      confirmLabel={t('trashActions.move')}
      destructive
      loading={isPending}
      confirmDisabled={!canRemove}
      closeOnConfirm={false}
      onConfirm={() => {
        if (!canRemove) return;
        remove(files.map(({ uri, groupId, serverId }) => ({ fileUri: uri, groupId, serverId })));
      }}
    >
      {totalCount > 1 && <Text.S>{t('gallery.selected', { itemCount: totalCount })}</Text.S>}
      {currentItems.map((file) => (
        <Text key={getFileKey(file)} numberOfLines={1}>
          {file.name}
        </Text>
      ))}
      <Pagination
        variant="simple"
        currentPage={currentPage}
        totalCount={totalCount}
        perPage={itemsPerPage}
        paginate={paginate}
        labels={{ previous: t('trashActions.previous'), next: t('trashActions.next'), jump: t('trashActions.jump') }}
      />
    </ConfirmModal>
  );
};
