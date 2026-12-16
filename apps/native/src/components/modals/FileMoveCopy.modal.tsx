import { getFileKey, type FileListItem, useFileList } from '@/hooks/useFileList';
import { insideSelection, transferSource } from '@/utils/file-transfers';
import { tApiErr } from '@/i18n/translate';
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
  Pagination,
  usePagination,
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
  onSuccess?: () => void;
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

export const FileMoveCopyModal = ({ path = '', selectedItems, onSuccess }: Props) => {
  const { t } = useTranslation();
  const { closeModal } = useModal();
  const colors = useThemeColors();
  const { allServers } = useServerContext();
  const source = transferSource(selectedItems);
  const item = typeof source === 'string' ? undefined : source;
  const server = allServers.find((candidate) => candidate.id === item?.serverId);
  const { transfer, isPending } = useFileActions(onSuccess);
  const { currentPath, groups, handleItemClick, handlePathClick, items, hasMore, isLoading, loadMore, serverErrors } =
    useFileList({
      enabled: Boolean(item) && !transfer.data,
      directoriesOnly: true,
      initial: { folder: item && { path, serverId: item.serverId, groupId: item.groupId } },
    });
  const group = groups.find((candidate) => candidate.serverId === item?.serverId && candidate.id === item?.groupId);
  const writable = group && canEditGroup(group);
  const folders = items.filter((folder) => !insideSelection(selectedItems, folder.uri));
  const destination = currentPath.replaceAll('\\', '/');
  const disabled =
    isPending || !writable || isLoading || serverErrors.length > 0 || insideSelection(selectedItems, destination);
  const apply = (action: 'copy' | 'move') => {
    if (disabled || !item) return;
    transfer.mutate({ action, serverId: item.serverId, items: selectedItems, path: destination });
  };

  const report = transfer.data;
  const page = usePagination(report?.outcomes, 5);
  if (report) {
    const copying = transfer.variables.action === 'copy';
    return (
      <Modal closeLabel={t('close')} accessibilityLabel={t('files.moveCopy')}>
        <ModalTitle>
          {t(copying ? 'files.copySummary' : 'files.moveSummary', {
            succeeded: report.succeeded,
            failed: report.failed,
          })}
        </ModalTitle>
        {page.currentItems.map((result) => (
          <Text key={result.fileUri}>
            {'error' in result
              ? t('files.itemFailed', {
                  name: result.fileUri,
                  reason: tApiErr(t, result.error, copying ? 'files.copyFailed' : 'files.moveFailed'),
                })
              : `${result.fileUri} → ${result.filePath}`}
          </Text>
        ))}
        <Pagination
          variant="simple"
          currentPage={page.currentPage}
          totalCount={page.totalCount}
          perPage={page.itemsPerPage}
          paginate={page.paginate}
          labels={{ previous: t('trashActions.previous'), next: t('trashActions.next'), jump: t('trashActions.jump') }}
        />
        <ModalButtons>
          <Button onPress={closeModal}>{t('close')}</Button>
        </ModalButtons>
      </Modal>
    );
  }

  return (
    <Modal closeLabel={t('close')} accessibilityLabel={t('files.moveCopy')} disableClickOutside={isPending}>
      <ModalTitle>{t('files.moveCopy')}</ModalTitle>
      <ScopeNotice>
        <Icon.Info size={18} color={colors.primary.default} aria-hidden />
        <Text.S color={colors.text.secondary}>
          {typeof source === 'string'
            ? t(source)
            : writable
              ? t('files.serverScope', { group: group.name, server: server?.label ?? t('connections.current') })
              : isLoading
                ? t('loading')
                : t('files.editRequired')}
        </Text.S>
      </ScopeNotice>
      <ServerErrors errors={serverErrors} />
      <Text>
        {selectedItems.length} {t('count.items')} {t('files.selected')}
      </Text>
      {writable ? (
        <>
          <Breadcrumb
            pathItems={currentPath.split(/\/|\\/)}
            handlePathClick={handlePathClick}
            homeDirName={t('home')}
          />
          <Folders>
            {!isLoading && !serverErrors.length && !folders.length ? (
              <EmptyState description={t('files.noFolders')} />
            ) : null}
            {folders.map((item) => (
              <FolderTarget disabled={isPending} key={getFileKey(item)} onPress={() => handleItemClick(item)}>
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
        <Button
          onPress={() => apply('copy')}
          disabled={disabled}
          loading={transfer.isPending && transfer.variables.action === 'copy'}
        >
          {t('files.copyHere')}
        </Button>
        <Button
          onPress={() => apply('move')}
          disabled={disabled}
          loading={transfer.isPending && transfer.variables.action === 'move'}
        >
          {t('files.moveHere')}
        </Button>
      </ModalButtons>
    </Modal>
  );
};
