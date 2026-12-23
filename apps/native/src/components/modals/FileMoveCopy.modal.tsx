import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import styled from 'styled-components/native';
import { Button, Icon, ListRow, Text, theme, useModal, useThemeColors } from '@repo/shared/native';
import { getFileKey, type FileFolder, type FileListItem, useFileList } from '@/hooks/useFileList';
import { useFileTransfer } from '@/hooks/useFileTransfer';
import { canEditGroup, compareGroups, getGroupKey, useGroupList, type GroupListItem } from '@/hooks/useGroupList';
import { useTransfers } from '@/providers/TransferProvider';
import { fileParentPath } from '@/utils/file-pages';
import { alreadyHere, insideSelection, moveProblem, type MoveTarget } from '@/utils/file-transfers';
import { crossesServers } from '@/utils/group-transfers';
import { GroupTransferModal } from '../GroupTransfer';
import { Breadcrumb } from '../breadcrumb';
import { ServerErrors } from '../ServerErrors';

type Props = {
  path?: string;
  selectedItems: FileListItem[];
  dropTargets?: MoveTarget[];
  onSuccess?: () => void;
};

const FolderPicker = styled.View`
  background-color: ${theme.colors.surface.weak};
  border-radius: ${theme.radius[200]};
`;

const FolderPath = styled.View`
  min-height: ${theme.spacing[1200]};
  justify-content: center;
  padding: ${theme.spacing[200]};
`;

const Folders = styled.ScrollView`
  flex-grow: 0;
  max-height: 232px;
`;

function initialFolder(
  items: FileListItem[],
  path: string,
  groups: GroupListItem[],
  targets?: MoveTarget[]
): FileFolder | undefined {
  if (targets)
    return targets.find((target) => !moveProblem(items, target)) ?? targets.find((target) => target.writable);
  // A read-only source can only be copied to another server.
  const readOnly = new Set(groups.filter((group) => !canEditGroup(group)).map(getGroupKey));
  const excluded = new Set(items.filter((item) => readOnly.has(getGroupKey(item))).map((item) => item.serverId));
  const source = items.find((item) => !excluded.has(item.serverId));
  if (source) return { serverId: source.serverId, groupId: source.groupId, path };
  const alternative = groups
    .filter((group) => !excluded.has(group.serverId) && canEditGroup(group))
    .sort(compareGroups)[0];
  if (alternative) return { serverId: alternative.serverId, groupId: alternative.id, path: '' };
}

export const FileMoveCopyModal = ({ path, selectedItems, dropTargets, onSuccess }: Props) => {
  const { t } = useTranslation();
  const { closeModal } = useModal();
  const colors = useThemeColors();
  const groupList = useGroupList();
  const { enqueue } = useTransfers();
  const { transfer, prompt } = useFileTransfer();
  const [failure, setFailure] = useState<string>();
  const sourcePath = path ?? fileParentPath(selectedItems[0].uri);
  const [initial] = useState(() => initialFolder(selectedItems, sourcePath, groupList.groups, dropTargets));
  const {
    folder,
    currentPath,
    setFolder,
    handleItemClick,
    handlePathClick,
    items,
    hasMore,
    isLoading,
    loadMore,
    serverErrors,
    unavailable,
  } = useFileList({
    directoriesOnly: true,
    initial: { folder: initial },
  });
  // A folder view may only have cached its own server's groups when the picker opens.
  const waitingForDestination = useRef(!initial);
  useEffect(() => {
    if (!waitingForDestination.current) return;
    const destination = initialFolder(selectedItems, sourcePath, groupList.groups, dropTargets);
    if (!destination) return;
    waitingForDestination.current = false;
    setFolder(destination);
  }, [selectedItems, sourcePath, groupList.groups, dropTargets, setFolder]);
  const folders = items.filter((entry) => !insideSelection(selectedItems, { ...entry, path: entry.uri }));
  if (prompt) return prompt;
  return (
    <GroupTransferModal
      items={selectedItems}
      groupList={groupList}
      target={folder}
      onSelect={(target) => {
        waitingForDestination.current = false;
        setFailure(undefined);
        setFolder(target && { ...target, path: '' });
      }}
      onSubmit={async (action, group, labels) => {
        setFailure(undefined);
        const target = { serverId: group.serverId, groupId: group.groupId, path: currentPath, writable: true };
        if (crossesServers(selectedItems, target)) {
          enqueue({ items: selectedItems, action, target, labels });
          onSuccess?.();
          closeModal();
          return;
        }
        try {
          await transfer.mutateAsync(
            { items: selectedItems, target, action, labels, onSuccess, onFailure: setFailure },
            {
              onSuccess: ({ succeeded, failed }) => {
                if (succeeded || !failed) closeModal();
              },
            }
          );
        } catch {
          // The mutation reports the translated error under the destination folder.
        }
      }}
      files={{
        sourcePath,
        dropTargets:
          dropTargets && dropTargets.length > 1 ? dropTargets.filter((target) => target.writable) : undefined,
        pending: transfer.isPending,
        skipExisting: Boolean(
          folder &&
          selectedItems.some((item) => alreadyHere(item, folder)) &&
          !selectedItems.every((item) => alreadyHere(item, folder))
        ),
        problem: (action) => {
          if (isLoading) return t('loading');
          if (!folder || unavailable || serverErrors.length) return t('files.unavailable');
          const reason = moveProblem(selectedItems, { ...folder, writable: true });
          if (reason && !(action === 'copy' && reason === 'files.sameDirectory')) return t(reason);
        },
      }}
    >
      <FolderPicker>
        <FolderPath>
          <Breadcrumb
            pathItems={currentPath.split('/')}
            handlePathClick={(newPath) => {
              setFailure(undefined);
              handlePathClick(newPath);
            }}
            homeDirName={t('home')}
          />
          {failure && (
            <Text.S role="alert" color={theme.colors.error.default}>
              {failure}
            </Text.S>
          )}
        </FolderPath>
        <Folders
          key={currentPath}
          nestedScrollEnabled
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ padding: 6 }}
        >
          <ServerErrors errors={serverErrors} />
          {!serverErrors.length && !folders.length && !hasMore ? (
            <Text.S center role="status" style={{ padding: 12 }} color={theme.colors.text.secondary}>
              {t(isLoading ? 'loading' : unavailable ? 'files.unavailable' : 'files.noFolders')}
            </Text.S>
          ) : null}
          {folders.map((item) => (
            <ListRow
              padded={false}
              style={{ paddingHorizontal: 8, minHeight: 44 }}
              leading={<Icon.Folder size={20} color={colors.primary.inverted} aria-hidden />}
              title={<Text numberOfLines={2}>{item.name}</Text>}
              trailing={<Icon.ChevronRight size={16} color={colors.text.secondary} aria-hidden />}
              key={getFileKey(item)}
              onPress={() => {
                setFailure(undefined);
                handleItemClick(item);
              }}
            />
          ))}
          {hasMore ? (
            <Button center variant="secondary" loading={isLoading} onPress={loadMore}>
              {t('files.moreFolders')}
            </Button>
          ) : null}
        </Folders>
      </FolderPicker>
    </GroupTransferModal>
  );
};
