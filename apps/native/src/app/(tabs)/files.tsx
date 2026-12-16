import { Row, TitleDetails } from '@/components/layout';
import { Breadcrumb } from '@/components/breadcrumb';
import { FileItemDetails, FileList } from '@/components/FileList';
import { GroupBadge } from '@/components/GroupBadge';
import { FileDragOverlay } from '@/components/FileDragOverlay';
import { FilePaneUpload } from '@/components/FilePaneUpload';
import { createFileDrag, createPaneTargets, type FileDrag, type PaneTargets } from '@/hooks/file-drag';
import { useFileSelection } from '@/hooks/useFileSelection';
import { ArchiveButton } from '@/components/ArchiveButton';
import { router, useIsFocused } from 'expo-router';
import { useEffect, useEffectEvent, useState } from 'react';
import { BackHandler, Dimensions, FlatList, Platform, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import styled from 'styled-components/native';
import { BaseLayout, BaseLayoutHeaderActions } from '@/components/base-layout';
import { FileMoveCopyModal } from '@/components/modals/FileMoveCopy.modal';
import { FileRemoveModal } from '@/components/modals/FileRemove.modal';
import { UploadDetailsModal } from '@/components/modals/UploadDetails.modal';
import { useFileSearch, type FileSearchItem } from '@/hooks/useFileSearch';
import {
  Button,
  Checkbox,
  DropdownOption,
  EmptyState,
  Icon,
  Input,
  InputIconButton,
  LoadingState,
  Text,
  theme,
  useModal,
  useThemeColors,
} from '@repo/shared/native';
import { canEditGroup } from '@/hooks/useGroupList';
import { getFileKey, useFileList, type FileView } from '@/hooks/useFileList';
import { fileParentPath } from '@/utils/file-pages';
import { useServerContext } from '@/providers/ServerProvider';
import { FileAddDropdown } from '@/components/dropdowns/FileAdd.dropdown';
import { OptionSection, PageOptionsDropdown } from '@/components/dropdowns/PageOptions.dropdown';
import { fileSortFields } from '@repo/shared/common';
import { ServerErrors } from '@/components/ServerErrors';

const web = Platform.OS === 'web';
const splitDirection = () => (web && Dimensions.get('window').width > theme.breakpointNumbers.sm ? 'row' : 'column');

const Panes = styled.View`
  flex: 1;
  gap: ${theme.spacing[50]};
  background-color: ${theme.colors.neutral.base};
`;

const Pane = styled.View<{ $split: boolean; $active: boolean }>`
  flex: 1;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  border-top-width: ${({ $split }) => ($split ? theme.borderWeight[50] : '0px')};
  border-top-color: ${({ $active }) => ($active ? theme.colors.primary.default : theme.colors.neutral.base)};
`;

const SearchField = styled.View`
  flex: 1;
  min-width: 112px;
`;

const Controls = styled.View`
  flex-direction: row;
  align-items: center;
  gap: ${theme.spacing[200]};
  padding-left: ${theme.spacing[400]};
  margin-top: ${theme.spacing[100]};
  width: 100%;
`;

const SearchResult = styled.Pressable`
  flex-direction: row;
  align-items: center;
  padding: ${theme.spacing[300]};
  margin-bottom: ${theme.spacing[100]};
  border-radius: ${theme.radius[300]};
  cursor: pointer;
  &:hover,
  &:active {
    background-color: ${theme.colors.surface.default};
  }
`;

type PaneState = { id: number; initial?: FileView; pane: PaneTargets };

export default function FilesPage() {
  const [panes, setPanes] = useState<PaneState[]>(() => [{ id: 0, pane: createPaneTargets() }]);
  const [activeId, setActiveId] = useState(0);
  const [drag] = useState(createFileDrag);
  const [direction, setDirection] = useState<'row' | 'column'>('column');
  const split = panes.length === 2;

  return (
    <Panes style={{ flexDirection: direction }}>
      {panes.map(({ id, initial, pane }) => {
        const activate = () => setActiveId(id);
        return (
          <Pane
            key={id}
            ref={pane.container}
            $split={split}
            $active={activeId === id}
            onTouchStart={activate}
            onFocus={activate}
            onPointerDown={activate}
          >
            <FilePane
              drag={drag}
              pane={pane}
              initial={initial}
              active={!split || activeId === id}
              split={split}
              toggleSplit={(view) => {
                if (split) {
                  setPanes(panes.filter((pane) => pane.id !== id));
                  setActiveId(1 - id);
                } else {
                  setDirection(splitDirection());
                  setPanes([...panes, { id: 1 - id, initial: view, pane: createPaneTargets() }]);
                  setActiveId(id);
                }
              }}
            />
          </Pane>
        );
      })}
      <FileDragOverlay drag={drag} />
    </Panes>
  );
}

type PaneProps = {
  drag: FileDrag;
  pane: PaneTargets;
  initial?: FileView;
  active: boolean;
  split: boolean;
  toggleSplit: (view: FileView) => void;
};

function openFile(fileUri: string, groupId: string, serverId: string) {
  router.push({ pathname: '/view', params: { fileUri, groupId, serverId } });
}

function FilePane({ initial, active, split, toggleSplit, drag, pane }: PaneProps) {
  const { t } = useTranslation();
  const focused = useIsFocused();
  const { openModal, currentModal } = useModal();
  const colors = useThemeColors();
  const list = useFileList({ enabled: focused, initial, onFileSelect: openFile });
  const search = useFileSearch(list.groupIdsByServer);
  const searching = Boolean(search.query.trim()) && !list.unavailable;
  const selection = useFileSelection(list, drag, pane, searching);
  const { servers } = useServerContext();

  const {
    canAdd,
    comparator,
    currentPath,
    findGroup,
    groups,
    handleToggleIncludedGroup,
    handleSort,
    handlePathClick,
    handleClearSelection,
    handleSelectAll,
    hasSelectedAll,
    hasSelectedItems,
    isGroupIncluded,
    listState,
    items,
    selectedItems,
    serverErrors,
    folder,
    sourceBadge,
  } = list;
  const folderSource = folder && sourceBadge(folder);
  const Direction = comparator.order === 1 ? Icon.ChevronUp : Icon.ChevronDown;
  const SplitIcon = !split && splitDirection() === 'row' ? Icon.Columns2 : Icon.Rows2;
  const canEditSelection =
    selectedItems.length > 0 &&
    selectedItems.every((item) => {
      const group = findGroup(item);
      return Boolean(group && canEditGroup(group));
    });
  const canTransferSelection =
    canEditSelection ||
    servers.some(
      (server) =>
        !server.hidden &&
        selectedItems.every((item) => {
          const group = findGroup(item);
          return group && (item.serverId !== server.id || canEditGroup(group));
        })
    );

  const navigate = (path: string) => {
    search.clearSearch();
    handlePathClick(path);
  };
  const goUp = useEffectEvent(() => {
    navigate(fileParentPath(currentPath));
    return true;
  });
  useEffect(() => {
    if (web || !focused || !active || currentModal || !currentPath) return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => goUp());
    return () => subscription.remove();
  }, [active, currentModal, currentPath, focused]);

  const handleSearchSelect = (file: FileSearchItem) => {
    if (file.isDirectory) {
      list.openFolder(file);
    } else {
      openFile(file.uri, file.groupId, file.serverId);
    }
    search.clearSearch();
  };

  const renderResult = ({ item: file }: { item: FileSearchItem }) => (
    <SearchResult
      ref={(view) => {
        if (view) pane.results.set(file, view);
        else pane.results.delete(file);
      }}
      onPress={() => handleSearchSelect(file)}
    >
      <FileItemDetails
        item={file}
        metadata={'/' + fileParentPath(file.uri)}
        group={findGroup(file)}
        source={folder ? undefined : sourceBadge(file)}
      />
    </SearchResult>
  );

  const toggleAllCheckbox = (
    <Checkbox
      hitSlop={10}
      label={t('files.selectAll')}
      hideLabel
      checked={hasSelectedAll}
      disabled={items.length === 0}
      onValueChange={(checked) => (checked ? handleSelectAll() : handleClearSelection())}
    />
  );

  const layout = (
    <BaseLayout
      refresh={{
        page: 'files',
        serverId: folder?.serverId,
        refetch: () => Promise.all([list.refetch(), search.refetch?.()]),
      }}
      refreshing={listState === 'refreshing'}
      renderList={(refreshControl) => (
        <>
          <View style={{ flex: 1, display: searching ? 'none' : 'flex' }}>
            <FileList
              list={list}
              selection={selection}
              onHome={() => navigate('')}
              refreshControl={searching ? undefined : refreshControl}
            />
          </View>
          {searching && (
            <FlatList
              ref={pane.searchRef}
              data={search.results}
              renderItem={renderResult}
              keyExtractor={getFileKey}
              keyboardShouldPersistTaps="handled"
              refreshControl={refreshControl}
              ListHeaderComponent={<ServerErrors errors={search.errors} />}
              ListEmptyComponent={
                search.isLoading ? (
                  <LoadingState label={t('loading')} />
                ) : !search.errors.length ? (
                  <EmptyState description={t('files.noMatches')} />
                ) : undefined
              }
            />
          )}
        </>
      )}
      header={(refreshButton) => (
        <>
          {hasSelectedItems ? (
            <BaseLayoutHeaderActions>
              {refreshButton}
              <Button isIcon variant="tertiary" onPress={handleClearSelection} accessibilityLabel={t('clearSelection')}>
                <Icon.X size={18} aria-hidden />
              </Button>
              <Text.S color={theme.colors.text.secondary}>
                {selectedItems.length} {t('count.items', { count: selectedItems.length })}
              </Text.S>
              <ArchiveButton source="files" items={selectedItems} />
              <Button
                onPress={() =>
                  openModal(
                    <FileMoveCopyModal
                      path={currentPath}
                      selectedItems={selectedItems}
                      onSuccess={handleClearSelection}
                    />
                  )
                }
                isIcon={split}
                variant="tertiary"
                disabled={!canTransferSelection}
                accessibilityLabel={t('files.moveCopy')}
              >
                <Icon.Copy size={18} />
                {!split && t('files.moveCopy')}
              </Button>
              {!canTransferSelection && <Text.S>{t('files.editRequired')}</Text.S>}
              <Button
                onPress={() => openModal(<FileRemoveModal files={selectedItems} onSuccess={handleClearSelection} />)}
                isIcon={split}
                variant="destructive"
                disabled={!canEditSelection}
                accessibilityLabel={t('trashActions.move')}
              >
                <Icon.Trash size={18} aria-hidden />
                {!split && t('trashActions.move')}
              </Button>
            </BaseLayoutHeaderActions>
          ) : (
            <>
              <SearchField>
                <Input
                  hideLabel
                  disabled={list.unavailable}
                  label={t('files.search')}
                  leftIcon={<Icon.Search size={16} color={colors.text.secondary} aria-hidden />}
                  value={search.query}
                  onChangeText={search.setQuery}
                  iconComponent={
                    search.query ? (
                      <InputIconButton accessibilityLabel={t('files.clearSearch')} onPress={search.clearSearch}>
                        <Icon.X size={16} aria-hidden />
                      </InputIconButton>
                    ) : undefined
                  }
                  placeholder={t('files.search')}
                />
              </SearchField>
              <PageOptionsDropdown
                groupFilter={folder ? undefined : { groups, servers, isGroupIncluded, handleToggleIncludedGroup }}
              >
                {({ close, closeAndRun }) => (
                  <>
                    <DropdownOption onPress={() => closeAndRun(() => openModal(<UploadDetailsModal />))}>
                      <Text.S>{t('uploads.queue')}</Text.S>
                    </DropdownOption>
                    <OptionSection
                      label={t('files.sort')}
                      options={fileSortFields.map((value) => ({ value, label: t(value) }))}
                      value={comparator.sort}
                      onChange={handleSort}
                      close={close}
                      selectedIcon={<Direction size={18} aria-hidden />}
                    />
                  </>
                )}
              </PageOptionsDropdown>
              <BaseLayoutHeaderActions>
                {refreshButton}
                <FileAddDropdown folder={folder} disabled={!canAdd} compact={split} />
              </BaseLayoutHeaderActions>
            </>
          )}
          <Controls>
            {!searching && toggleAllCheckbox}
            <TitleDetails>
              {folderSource && (
                <Row>
                  <GroupBadge group={findGroup(folder)} label={folderSource} />
                </Row>
              )}
              <View ref={pane.trail} collapsable={false}>
                <Breadcrumb
                  pathItems={currentPath.split('/')}
                  handlePathClick={navigate}
                  homeDirName={t('home')}
                  segmentRef={(path, view) => {
                    if (view) pane.crumbs.set(path, view);
                    else pane.crumbs.delete(path);
                  }}
                />
              </View>
            </TitleDetails>
            <Button
              isIcon
              variant="tertiary"
              accessibilityLabel={t(split ? 'files.closePane' : 'files.splitPane')}
              onPress={() => toggleSplit(list.view)}
            >
              {split ? <Icon.X size={18} aria-hidden /> : <SplitIcon size={18} aria-hidden />}
            </Button>
          </Controls>
          <ServerErrors disconnected="visible" serverId={folder?.serverId} errors={serverErrors} />
        </>
      )}
    />
  );
  return (
    <>
      {layout}
      {web && focused && !currentModal && <FilePaneUpload list={list} pane={pane} />}
    </>
  );
}
