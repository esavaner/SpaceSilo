import { getFileKey, type FileListItem, useFileList } from '@/hooks/useFileList';
import { useTranslation } from 'react-i18next';
import styled from 'styled-components/native';
import { useFileActions } from '@/hooks/useFileActions';
import { Breadcrumb } from '../breadcrumb';
import { ServerErrors } from '../ServerErrors';
import {
  Button,
  EmptyState,
  Icon,
  Modal,
  ModalButtons,
  ModalTitle,
  Text,
  theme,
  useModal,
  useThemeColors,
} from '@repo/shared/native';
import { canEditGroup } from '@/hooks/useGroupList';
import { useServerContext } from '@/providers/ServerProvider';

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

const ScopeNotice = styled.View`
  flex-direction: row;
  align-items: flex-start;
  gap: ${theme.spacing[200]};
  padding: ${theme.spacing[300]};
  border-radius: ${theme.radius[200]};
  background-color: ${theme.colors.surface.medium};
`;

export const FileMoveCopyModal = ({ path = '', selectedItems }: Props) => {
  const { t } = useTranslation();
  const { closeModal } = useModal();
  const colors = useThemeColors();
  const { allServers } = useServerContext();
  const selectedServerIds = new Set(selectedItems.map((item) => item.serverId));
  const sourceServerId = selectedItems[0]?.serverId;
  const hasSingleSourceServer = selectedServerIds.size === 1;
  const sourceServer = allServers.find((server) => server.id === sourceServerId);
  const { currentPath, groups, handleItemClick, handlePathClick, items, hasMore, isLoading, loadMore, serverErrors } =
    useFileList({
      enabled: hasSingleSourceServer,
      directoriesOnly: true,
      path,
      serverId: sourceServerId,
    });
  const { copy, move, isPending } = useFileActions();
  const directoryItems = hasSingleSourceServer
    ? items.filter((item) => item.isDirectory && item.serverId === sourceServerId)
    : [];
  const canEditSelection =
    hasSingleSourceServer &&
    selectedItems.length > 0 &&
    selectedItems.every((item) => {
      const group = groups.find((candidate) => candidate.serverId === item.serverId && candidate.id === item.groupId);
      return Boolean(group && canEditGroup(group));
    });

  const applyToSelection = (action: typeof move) => {
    if (!canEditSelection) return;
    selectedItems.forEach((item) => {
      action({
        fileUri: item.uri,
        newPath: currentPath,
        name: item.name,
        groupId: item.groupId,
        serverId: item.serverId,
      });
    });
  };

  return (
    <Modal closeLabel={t('close')} accessibilityLabel={t('files.moveCopy')}>
      <ModalTitle>{t('files.moveCopy')}</ModalTitle>
      <ScopeNotice>
        <Icon.Info size={18} color={colors.primary.default} aria-hidden />
        <Text.S color={colors.text.secondary}>
          {hasSingleSourceServer
            ? t('files.serverScope', {
                server: sourceServer?.label ?? t('connections.current'),
              })
            : t('files.oneServer')}
        </Text.S>
      </ScopeNotice>
      <Text>
        {selectedItems.length} {t('count.items')} {t('files.selected')}
      </Text>
      {hasSingleSourceServer ? (
        <>
          <Breadcrumb
            pathItems={currentPath.split(/\/|\\/)}
            handlePathClick={handlePathClick}
            homeDirName={t('home')}
          />
          <Folders>
            <ServerErrors errors={serverErrors} />
            {!isLoading && !serverErrors.length && !directoryItems.length ? (
              <EmptyState description={t('files.noFolders')} />
            ) : null}
            {directoryItems.map((item) => (
              <FolderTarget key={getFileKey(item)} onPress={() => handleItemClick(item)}>
                <Icon.Folder size={18} color={colors.primary.default} />
                <Text.L>{item.name}</Text.L>
              </FolderTarget>
            ))}
            {isLoading ? <Text.S>{t('loading')}</Text.S> : null}
            {hasMore ? (
              <Button variant="secondary" onPress={loadMore}>
                {t('files.moreFolders')}
              </Button>
            ) : null}
          </Folders>
        </>
      ) : null}
      <ModalButtons>
        <Button onPress={closeModal} variant="secondary" disabled={isPending}>
          {t('cancel')}
        </Button>
        <Button onPress={() => applyToSelection(copy)} disabled={isPending || !canEditSelection}>
          {t('files.copyHere')}
        </Button>
        <Button onPress={() => applyToSelection(move)} disabled={isPending || !canEditSelection}>
          {t('files.moveHere')}
        </Button>
      </ModalButtons>
    </Modal>
  );
};
