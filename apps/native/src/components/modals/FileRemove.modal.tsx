import { useTranslation } from 'react-i18next';
import { useFileActions } from '@/hooks/useFileActions';
import { Icon, Text, useThemeColors } from '@repo/shared/native';
import { getFileKey, type FileListItem } from '@/hooks/useFileList';
import { canEditGroup, useGroupList } from '@/hooks/useGroupList';
import { FormModal } from './Confirm.modal';
import { FileSelection } from './FileSelection';
import { Row } from '../layout';

type FileRemoveModalProps = {
  files: FileListItem[];
  onSuccess?: () => void;
};

export const FileRemoveModal = ({ files, onSuccess }: FileRemoveModalProps) => {
  const { t } = useTranslation();
  const colors = useThemeColors();
  const { remove, isPending } = useFileActions(onSuccess);
  const { groups } = useGroupList({
    serverId: files.every((file) => file.serverId === files[0].serverId) ? files[0]?.serverId : undefined,
  });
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
      <FileSelection
        files={files}
        title={files.length > 1 ? t('gallery.selected', { itemCount: files.length }) : undefined}
      >
        {(file) => {
          const ItemIcon = file.isDirectory ? Icon.Folder : Icon.FileText;
          return (
            <Row key={getFileKey(file)}>
              <ItemIcon size={18} color={colors.text.secondary} aria-hidden />
              <Text.S style={{ flex: 1 }}>{file.name}</Text.S>
            </Row>
          );
        }}
      </FileSelection>
    </FormModal>
  );
};
