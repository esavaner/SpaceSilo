import { getFileKey, type FileListItem, useFileList } from '@/hooks/useFileList';
import { fileParentPath } from '@/utils/file-pages';
import { insideSelection, moveProblem, type MoveTarget } from '@/utils/file-transfers';
import { crossesGroups, needsSourceEdit } from '@/utils/group-transfers';
import { GroupTransferDestination, GroupTransferRoute } from '../GroupTransfer';
import { GroupBadge } from '../GroupBadge';
import type { FileDrop } from '@/hooks/file-drag';
import { useTranslation } from 'react-i18next';
import styled from 'styled-components/native';
import { useFileTransfer } from '@/hooks/useFileTransfer';
import { Breadcrumb } from '../breadcrumb';
import { ServerErrors } from '../ServerErrors';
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
import { canEditGroup, getGroupKey, useGroupList } from '@/hooks/useGroupList';

type Props = {
  path?: string;
  selectedItems: FileListItem[];
  onSuccess?: () => void;
};

const Folders = styled.View`
  width: 100%;
  gap: ${theme.spacing[100]};
`;

const FolderTarget = styled.Pressable`
  flex-direction: row;
  align-items: center;
  gap: ${theme.spacing[300]};
  padding: ${theme.spacing[300]};
  border-radius: ${theme.radius[200]};
  cursor: pointer;
  &:hover,
  &:active {
    background-color: ${theme.colors.surface.medium};
  }
`;

export const FileMoveCopyModal = ({ path = '', selectedItems, onSuccess }: Props) => {
  const { t } = useTranslation();
  const { closeModal } = useModal();
  const colors = useThemeColors();
  const item = selectedItems[0];
  const { groups, groupErrors, isGroupsLoading } = useGroupList();
  const { transfer, start, prompt } = useFileTransfer();
  const { isPending } = transfer;
  const {
    currentPath,
    folder,
    openFolder,
    handleItemClick,
    handlePathClick,
    items,
    hasMore,
    isLoading,
    loadMore,
    serverErrors,
  } = useFileList({
    enabled: Boolean(item),
    directoriesOnly: true,
    initial:
      item && !crossesGroups(selectedItems, item)
        ? { folder: { path, serverId: item.serverId, groupId: item.groupId } }
        : undefined,
  });
  const writable = new Set(groups.filter(canEditGroup).map(getGroupKey));
  const canTransfer =
    item && selectedItems.every((item) => groups.some((group) => getGroupKey(item) === getGroupKey(group)));
  const target = folder && { ...folder, writable: writable.has(getGroupKey(folder)) };
  const canMove = selectedItems.every((source) => writable.has(getGroupKey(source)));
  const canCopy =
    target &&
    selectedItems.every((source) => !needsSourceEdit(source, target, 'copy') || writable.has(getGroupKey(source)));
  const folders = items.filter((entry) => !insideSelection(selectedItems, { ...entry, path: entry.uri }));
  const problem = target && moveProblem(selectedItems, target);
  const disabled = isPending || !canTransfer || isLoading || serverErrors.length > 0 || !target;
  const apply = (action: 'copy' | 'move') => {
    if (disabled || !target || !(action === 'move' ? canMove : canCopy)) return;
    start({ action, target, items: selectedItems, onSuccess }, closeModal);
  };

  if (prompt) return prompt;

  return (
    <Modal closeLabel={t('close')} accessibilityLabel={t('files.moveCopy')} disableClickOutside={isPending}>
      <ModalTitle>{t('files.moveCopy')}</ModalTitle>
      <ServerErrors
        errors={
          folder ? [...groupErrors.filter((error) => error.serverId !== folder.serverId), ...serverErrors] : groupErrors
        }
      />
      {canTransfer ? (
        <GroupTransferRoute items={selectedItems} groups={groups} sourcePath={path}>
          <GroupTransferDestination
            groups={groups}
            target={target}
            disabled={isPending}
            onSelect={({ serverId, id }) => openFolder({ serverId, groupId: id, uri: '' })}
          />
          {target?.writable && (
            <Breadcrumb pathItems={currentPath.split('/')} handlePathClick={handlePathClick} homeDirName={t('home')} />
          )}
        </GroupTransferRoute>
      ) : (
        <Text.S>{t(isGroupsLoading ? 'loading' : 'transfers.unavailable')}</Text.S>
      )}
      {canTransfer && !canMove && <Text.S>{t('transfers.readOnly')}</Text.S>}
      {canTransfer && target?.writable ? (
        <Folders>
          {!isLoading && !serverErrors.length && !folders.length ? (
            <Text.S center color={theme.colors.text.secondary}>
              {t('files.noFolders')}
            </Text.S>
          ) : null}
          {folders.map((item) => (
            <FolderTarget disabled={isPending} key={getFileKey(item)} onPress={() => handleItemClick(item)}>
              <Icon.Folder size={20} color={colors.primary.inverted} aria-hidden />
              <Text style={{ flex: 1 }}>{item.name}</Text>
              <Icon.ChevronRight size={16} color={colors.text.secondary} aria-hidden />
            </FolderTarget>
          ))}
          {isLoading ? <Text.S>{t('loading')}</Text.S> : null}
          {hasMore ? (
            <Button variant="secondary" onPress={loadMore}>
              {t('files.moreFolders')}
            </Button>
          ) : null}
        </Folders>
      ) : null}
      <ModalButtons>
        <Button onPress={closeModal} variant="tertiary" disabled={isPending}>
          {t('cancel')}
        </Button>
        <Button
          variant="secondary"
          onPress={() => apply('copy')}
          disabled={disabled || !canCopy || (!!problem && problem !== 'files.sameDirectory')}
          loading={transfer.isPending && transfer.variables.action === 'copy'}
        >
          {t('files.copyHere')}
        </Button>
        <Button
          onPress={() => apply('move')}
          disabled={disabled || !canMove || !!problem}
          loading={transfer.isPending && transfer.variables.action === 'move'}
        >
          {t('files.moveHere')}
        </Button>
      </ModalButtons>
    </Modal>
  );
};

export function FileDropModal({ items, targets, onSelect }: FileDrop & { onSelect: (target: MoveTarget) => void }) {
  const { t } = useTranslation();
  const { closeModal } = useModal();
  const { groups } = useGroupList();
  return (
    <Modal closeLabel={t('close')} accessibilityLabel={t('files.chooseDestination')}>
      <ModalTitle>{t('files.chooseDestination')}</ModalTitle>
      <GroupTransferRoute items={items} groups={groups} sourcePath={fileParentPath(items[0].uri)}>
        <Folders>
          {targets.map((target) => {
            const reason = moveProblem(items, target);
            const group = groups.find((item) => item.serverId === target.serverId && item.id === target.groupId);
            return (
              <FolderTarget
                key={`${target.serverId}:${target.groupId}`}
                disabled={!!reason}
                onPress={() => {
                  closeModal();
                  onSelect(target);
                }}
                style={{ flexDirection: 'column', alignItems: 'flex-start', opacity: reason ? 0.6 : 1 }}
              >
                <GroupBadge group={group} label={target.label} wrap />
                {reason && <Text.S color={theme.colors.text.secondary}>{t(reason)}</Text.S>}
              </FolderTarget>
            );
          })}
        </Folders>
      </GroupTransferRoute>
      <ModalButtons>
        <Button onPress={closeModal} variant="secondary">
          {t('cancel')}
        </Button>
      </ModalButtons>
    </Modal>
  );
}
