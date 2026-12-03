import { useTranslation } from 'react-i18next';
import { useFileActions } from '@/hooks/useFileActions';
import { Button, Modal, ModalButtons, ModalTitle, Text, useModal } from '@repo/shared/native';
import { FileListItem } from '@/hooks/useFileList';
import { canEditGroup } from '@/hooks/useGroupList';
import { useFilesContext } from '@/providers/FilesProvider';

type FileRemoveModalProps = {
  files: FileListItem[];
};

export const FileRemoveModal = ({ files }: FileRemoveModalProps) => {
  const { t } = useTranslation();
  const { remove, isPending } = useFileActions();
  const { closeModal } = useModal();
  const { groups } = useFilesContext();
  const canRemove =
    files.length > 0 &&
    files.every((file) => {
      const group = groups.find((candidate) => candidate.serverId === file.serverId && candidate.id === file.groupId);
      return Boolean(group && canEditGroup(group));
    });

  const handleRemove = () => {
    if (!canRemove) return;
    files.forEach((file) => remove({ fileUri: file.uri, groupId: file.groupId, serverId: file.serverId }));
  };

  return (
    <Modal closeLabel={t('common.actions.close')} accessibilityLabel={t('removeItem')}>
      <ModalTitle>{t('removeItem')}</ModalTitle>
      {files.map((file) => (
        <Text key={`${file.serverId}:${file.groupId}:${file.uri}`}>{file.name}</Text>
      ))}
      <ModalButtons>
        <Button variant="secondary" onPress={closeModal} disabled={isPending}>
          {t('common.actions.cancel')}
        </Button>
        <Button variant="destructive" onPress={handleRemove} loading={isPending} disabled={!canRemove}>
          {t('remove')}
        </Button>
      </ModalButtons>
    </Modal>
  );
};
