import { SearchField, TitleDetails } from '@/components/layout';
import { Breadcrumb } from '@/components/breadcrumb';
import { FileList } from '@/components/FileList';
import { ArchiveButton } from '@/components/ArchiveButton';
import { useFilesContext } from '@/providers/FilesProvider';
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import styled from 'styled-components/native';
import { BaseLayout, BaseLayoutHeaderActions } from '@/components/base-layout';
import { FileMoveCopyModal } from '@/components/modals/FileMoveCopy.modal';
import { FileRemoveModal } from '@/components/modals/FileRemove.modal';
import { Search } from '@/components/search';
import { useFileSearch, type FileSearchItem } from '@/hooks/useFileSearch';
import { Button, Checkbox, Icon, Text, theme, useModal, useThemeColors } from '@repo/shared/native';
import { canEditGroup } from '@/hooks/useGroupList';
import { getFileKey } from '@/hooks/useFileList';
import { ServerBadge } from '@/components/ServerBadge';
import { useServerContext } from '@/providers/ServerProvider';
import { FileAddDropdown } from '@/components/dropdowns/FileAdd.dropdown';
import { OptionSection, PageOptionsDropdown } from '@/components/dropdowns/PageOptions.dropdown';
import { fileSortFields } from '@repo/shared/common';
import { ServerErrors } from '@/components/ServerErrors';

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
  gap: ${theme.spacing[200]};
  padding: ${theme.spacing[200]} ${theme.spacing[300]};
  cursor: pointer;
  &:hover,
  &:active {
    background-color: ${theme.colors.surface.medium};
  }
`;

export default function FilesPage() {
  const { t } = useTranslation();
  const { path } = useLocalSearchParams<{ path?: string }>();
  const { openModal } = useModal();
  const colors = useThemeColors();
  const { clearSearch, query, results, errors: searchErrors, setQuery: searchFiles } = useFileSearch();
  const { servers } = useServerContext();

  const {
    canAdd,
    comparator,
    currentPath,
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
    setCurrentPath,
  } = useFilesContext();
  const Direction = comparator.order === 1 ? Icon.ChevronUp : Icon.ChevronDown;
  const canEditSelection =
    selectedItems.length > 0 &&
    selectedItems.every((item) => {
      const group = groups.find((candidate) => candidate.serverId === item.serverId && candidate.id === item.groupId);
      return Boolean(group && canEditGroup(group));
    });

  useEffect(() => {
    setCurrentPath(path ?? '');
  }, [path, setCurrentPath]);

  const handleSearchSelect = (file: FileSearchItem) => {
    if (file.isDirectory) {
      handlePathClick(file.uri);
    } else {
      router.push({
        pathname: '/view',
        params: { serverId: file.serverId, groupId: file.groupId, fileUri: file.uri },
      });
    }
    clearSearch();
  };

  const searchOptions = results.map((file) => (
    <SearchResult key={getFileKey(file)} onPress={() => handleSearchSelect(file)}>
      {file.isDirectory ? <Icon.Folder color={colors.primary.default} size={18} /> : <Icon.FileText size={18} />}
      <TitleDetails>
        <Text numberOfLines={1}>{file.name}</Text>
        <Text.S color={theme.colors.text.secondary} numberOfLines={1}>
          /{file.uri}
        </Text.S>
        <ServerBadge serverId={file.serverId} />
      </TitleDetails>
    </SearchResult>
  ));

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

  return (
    <BaseLayout
      refresh={{ page: 'files', path: currentPath }}
      refreshing={listState === 'refreshing'}
      renderList={(refreshControl) => <FileList refreshControl={refreshControl} />}
      header={(refreshButton) => (
        <>
          {hasSelectedItems ? (
            <BaseLayoutHeaderActions>
              {refreshButton}
              <Button isIcon variant="tertiary" onPress={handleClearSelection} accessibilityLabel={t('clearSelection')}>
                <Icon.X size={18} aria-hidden />
              </Button>
              {toggleAllCheckbox}
              <Text.S color={theme.colors.text.secondary}>
                {selectedItems.length} {t('count.items')}
              </Text.S>
              <ArchiveButton source="files" items={selectedItems} />
              <Button
                onPress={() => openModal(<FileMoveCopyModal path={currentPath} selectedItems={selectedItems} />)}
                variant="tertiary"
                disabled={!canEditSelection}
                accessibilityLabel={t('files.moveCopy')}
              >
                <Icon.Copy size={18} />
                {t('files.moveCopy')}
              </Button>
              {!canEditSelection && <Text.S>{t('files.editRequired')}</Text.S>}
              <Button
                onPress={() => openModal(<FileRemoveModal files={selectedItems} />)}
                variant="destructive"
                disabled={!canEditSelection}
                accessibilityLabel={t('trashActions.move')}
              >
                <Icon.Trash size={18} aria-hidden />
                {t('trashActions.move')}
              </Button>
            </BaseLayoutHeaderActions>
          ) : (
            <>
              <SearchField>
                <Search
                  errors={searchErrors}
                  options={searchOptions}
                  value={query}
                  onChangeText={searchFiles}
                  placeholder={t('files.search')}
                />
              </SearchField>
              <PageOptionsDropdown groupFilter={{ groups, servers, isGroupIncluded, handleToggleIncludedGroup }}>
                {({ close }) => (
                  <OptionSection
                    label={t('files.sort')}
                    options={fileSortFields.map((value) => ({ value, label: t(value) }))}
                    value={comparator.sort}
                    onChange={handleSort}
                    close={close}
                    selectedIcon={<Direction size={18} aria-hidden />}
                  />
                )}
              </PageOptionsDropdown>
              <BaseLayoutHeaderActions>
                {refreshButton}
                <FileAddDropdown currentPath={currentPath} disabled={!canAdd} />
              </BaseLayoutHeaderActions>
              <Controls>
                {toggleAllCheckbox}
                <Breadcrumb
                  pathItems={currentPath.split(/\/|\\/)}
                  handlePathClick={handlePathClick}
                  homeDirName={t('home')}
                />
              </Controls>
            </>
          )}
          <ServerErrors disconnected="visible" errors={serverErrors} />
        </>
      )}
    />
  );
}
