import { useFileList } from '@/hooks/useFileList';
import { useTranslation } from 'react-i18next';
import styled from 'styled-components/native';
import { useFileActions } from '@/hooks/useFileActions';
import { Breadcrumb } from '../breadcrumb';
import {
  Button,
  Icon,
  Modal,
  ModalButtons,
  ModalTitle,
  Text,
  theme,
  useModal,
  useThemeColors,
} from '@repo/shared/native';
import { FileListItem } from '@/hooks/useFileList';
import { canEditGroup } from '@/hooks/useGroupList';

type Props = {
  path?: string;
  selectedItems: FileListItem[];
};

const Folders = styled.View`
  width: 100%;
  padding: ${theme.spacing[200]};
`;

const FolderTarget = styled.Pressable`
  flex-direction: row;
  align-items: center;
  gap: ${theme.spacing[400]};
  margin-bottom: ${theme.spacing[200]};
  padding: ${theme.spacing[200]};
  border-radius: ${theme.radius[150]};
  cursor: pointer;
  &:hover,
  &:active {
    background-color: ${theme.colors.surface.medium};
  }
`;

export const FileMoveCopyModal = ({ path = '', selectedItems }: Props) => {
  const { t } = useTranslation();
  const { closeModal } = useModal();
  const colors = useThemeColors();
  const { currentPath, groups, handleItemClick, handlePathClick, items } = useFileList({ path });
  const { copy, move, isPending } = useFileActions();
  const directoryItems = items.filter((item) => item.isDirectory);
  const canEditSelection =
    selectedItems.length > 0 &&
    selectedItems.every((item) => {
      const group = groups.find((candidate) => candidate.serverId === item.serverId && candidate.id === item.groupId);
      return Boolean(group && canEditGroup(group));
    });

  const handleMove = () => {
    if (!canEditSelection) return;
    selectedItems.forEach((item) => {
      move({
        fileUri: item.uri,
        newPath: currentPath,
        name: item.name,
        groupId: item.groupId,
        serverId: item.serverId,
      });
    });
  };

  const handleCopy = () => {
    if (!canEditSelection) return;
    // @TODO copy files between groups
    selectedItems.forEach((item) => {
      copy({
        fileUri: item.uri,
        newPath: currentPath,
        name: item.name,
        groupId: item.groupId,
        serverId: item.serverId,
      });
    });
  };

  return (
    <Modal closeLabel={t('common.actions.close')} accessibilityLabel={t('files.moveCopy.title')}>
      <ModalTitle>{t('files.moveCopy.title')}</ModalTitle>
      <Text>
        {selectedItems.length} {t('common.nouns.items')} {t('files.moveCopy.selected')}
      </Text>
      <Breadcrumb
        pathItems={currentPath.split(/\/|\\/)}
        handlePathClick={handlePathClick}
        homeDirName={t('files.homeDir')}
      />
      <Folders>
        {directoryItems.length === 0 ? <Text>{t('files.moveCopy.empty')}</Text> : null}
        {directoryItems.map((item) => (
          <FolderTarget key={item.name} onPress={() => handleItemClick(item)}>
            <Icon.Folder size={18} color={colors.text.brand} />
            <Text.L>{item.name}</Text.L>
          </FolderTarget>
        ))}
      </Folders>
      <ModalButtons>
        <Button onPress={closeModal} variant="secondary" disabled={isPending}>
          {t('common.actions.cancel')}
        </Button>
        <Button onPress={handleCopy} disabled={isPending || !canEditSelection}>
          {t('files.moveCopy.copyHere')}
        </Button>
        <Button onPress={handleMove} disabled={isPending || !canEditSelection}>
          {t('files.moveCopy.moveHere')}
        </Button>
      </ModalButtons>
    </Modal>
  );
};
