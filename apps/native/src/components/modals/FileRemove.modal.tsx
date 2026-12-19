import { useTranslation } from 'react-i18next';
import { useFileActions } from '@/hooks/useFileActions';
import { Pagination, Text, usePagination } from '@repo/shared/native';
import { getFileKey, type FileListItem } from '@/hooks/useFileList';
import { canEditGroup, useGroupList } from '@/hooks/useGroupList';
import { FormModal } from './Confirm.modal';

type FileRemoveModalProps = {
  files: FileListItem[];
  onSuccess?: () => void;
};

export const FileRemoveModal = ({ files, onSuccess }: FileRemoveModalProps) => {
  const { t } = useTranslation();
  const { remove, isPending } = useFileActions(onSuccess);
  const { groups } = useGroupList({
    serverId: files.every((file) => file.serverId === files[0].serverId) ? files[0]?.serverId : undefined,
  });
  const { currentItems, currentPage, totalCount, itemsPerPage, paginate } = usePagination(files, 5);
  const canRemove =
    files.length > 0 &&
    files.every((file) => {
      const group = groups.find((candidate) => candidate.serverId === file.serverId && candidate.id === file.groupId);
      return Boolean(group && canEditGroup(group));
    });

  return (
    <FormModal
      title={t('files.remove')}
      message={t('trashActions.moveHelp')}
      confirmLabel={t('trashActions.move')}
      destructive
      loading={isPending}
      confirmDisabled={!canRemove}
      disableClickOutside={isPending}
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
    </FormModal>
  );
};
