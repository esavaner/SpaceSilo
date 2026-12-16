import { getFileKey, type FileListItem, useFileList } from '@/hooks/useFileList';
import { fileParentPath } from '@/utils/file-pages';
import { insideSelection, moveProblem, transferSource, type MoveTarget } from '@/utils/file-transfers';
import { crossesGroups } from '@/utils/group-transfers';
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
import { canEditGroup, useGroupList } from '@/hooks/useGroupList';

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
  const source = transferSource(selectedItems);
  const item = typeof source === 'string' ? undefined : source;
  const { transfer, start, prompt } = useFileTransfer();
  const { isPending } = transfer;
  const {
    currentPath,
    folder,
    openFolder,
    groups,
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
    serverId: item?.serverId,
    initial:
      item && !crossesGroups(selectedItems, item)
        ? { folder: { path, serverId: item.serverId, groupId: item.groupId } }
        : undefined,
  });
  const writable = new Set(groups.filter(canEditGroup).map((group) => group.id));
  const canTransfer = item && selectedItems.every(({ groupId }) => writable.has(groupId));
  const target = folder && { ...folder, writable: writable.has(folder.groupId) };
  const folders = items.filter((entry) => !insideSelection(selectedItems, { ...entry, path: entry.uri }));
  const problem = target && moveProblem(selectedItems, target);
  const disabled = isPending || !canTransfer || isLoading || serverErrors.length > 0 || !target;
  const apply = (action: 'copy' | 'move') => {
    if (disabled || !target) return;
    start({ action, target, items: selectedItems, onSuccess }, closeModal);
  };

  if (prompt) return prompt;

  return (
    <Modal closeLabel={t('close')} accessibilityLabel={t('files.moveCopy')} disableClickOutside={isPending}>
      <ModalTitle>{t('files.moveCopy')}</ModalTitle>
      <ServerErrors errors={serverErrors} />
      {canTransfer ? (
        <GroupTransferRoute items={selectedItems} groups={groups} sourcePath={path}>
          <GroupTransferDestination
            groups={groups}
            groupId={target?.groupId}
            disabled={isPending}
            onSelect={(groupId) => openFolder({ serverId: item.serverId, groupId, uri: '' })}
          />
          {target?.writable && (
            <Breadcrumb pathItems={currentPath.split('/')} handlePathClick={handlePathClick} homeDirName={t('home')} />
          )}
        </GroupTransferRoute>
      ) : (
        <Text.S>{typeof source === 'string' ? t(source) : t(isLoading ? 'loading' : 'files.editRequired')}</Text.S>
      )}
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
          disabled={disabled || (!!problem && problem !== 'files.sameDirectory')}
          loading={transfer.isPending && transfer.variables.action === 'copy'}
        >
          {t('files.copyHere')}
        </Button>
        <Button
          onPress={() => apply('move')}
          disabled={disabled || !!problem}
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
  const { groups } = useGroupList({ serverId: items[0].serverId });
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
