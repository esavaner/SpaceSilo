import { useTranslation } from 'react-i18next';
import { useFileActions } from '@/hooks/useFileActions';
import { Text } from '@repo/shared/native';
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
  const canRemove =
    files.length > 0 &&
    files.every((file) => {
      const group = groups.find((candidate) => candidate.serverId === file.serverId && candidate.id === file.groupId);
      return Boolean(group && canEditGroup(group));
    });

  return (
    <ConfirmModal
      title={t('files.remove')}
      confirmLabel={t('remove')}
      destructive
      loading={isPending}
      confirmDisabled={!canRemove}
      closeOnConfirm={false}
      onConfirm={() => {
        if (!canRemove) return;
        files.forEach((file) => remove({ fileUri: file.uri, groupId: file.groupId, serverId: file.serverId }));
      }}
    >
      {files.map((file) => (
        <Text key={getFileKey(file)}>{file.name}</Text>
      ))}
    </ConfirmModal>
  );
};
