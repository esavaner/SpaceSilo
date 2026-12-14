import { Breadcrumb } from '@/components/breadcrumb';
import { FileList } from '@/components/FileList';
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
import { canEditGroup, getGroupKey } from '@/hooks/useGroupList';
import { getFileKey } from '@/hooks/useFileList';
import { ServerBadge } from '@/components/ServerBadge';
import { useServerContext } from '@/providers/ServerProvider';
import { FileAddDropdown } from '@/components/dropdowns/FileAdd.dropdown';
import { PageOptionsDropdown, type PageOptionsGroupOption } from '@/components/dropdowns/PageOptions.dropdown';
import { FileFilterOptions } from '@/components/dropdowns/FileFilter.dropdown';
import { ServerErrors } from '@/components/ServerErrors';

const SearchField = styled.View`
  flex: 1;
  min-width: 200px;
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
  gap: ${theme.spacing[200]};
  padding: ${theme.spacing[200]} ${theme.spacing[300]};
  cursor: pointer;
  &:hover,
  &:active {
    background-color: ${theme.colors.surface.medium};
  }
`;

const SearchResultDetails = styled.View`
  flex: 1;
  gap: ${theme.spacing[50]};
`;

export default function FilesPage() {
  const { t } = useTranslation();
  const { path } = useLocalSearchParams<{ path?: string }>();
  const { openModal } = useModal();
  const colors = useThemeColors();
  const { clearSearch, query, results, setQuery: searchFiles } = useFileSearch();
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
  const canEditSelection =
    selectedItems.length > 0 &&
    selectedItems.every((item) => {
      const group = groups.find((candidate) => candidate.serverId === item.serverId && candidate.id === item.groupId);
      return Boolean(group && canEditGroup(group));
    });
  const groupFilterOptions: PageOptionsGroupOption[] = groups.map((group) => ({
    key: getGroupKey(group),
    label: group.name,
    serverId: group.serverId,
    serverLabel: servers.find((server) => server.id === group.serverId)?.label ?? t('common.messages.connectedServer'),
  }));
  const includedGroupKeys = groups.filter((group) => isGroupIncluded(group)).map(getGroupKey);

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
      <SearchResultDetails>
        <Text numberOfLines={1}>{file.name}</Text>
        <Text.S color={theme.colors.text.secondary} numberOfLines={1}>
          /{file.uri}
        </Text.S>
        <ServerBadge serverId={file.serverId} />
      </SearchResultDetails>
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
              <Button variant="tertiary" onPress={handleClearSelection} accessibilityLabel={t('clearSelection')}>
                <Icon.X size={18} aria-hidden />
              </Button>
              {toggleAllCheckbox}
              <Text.S color={theme.colors.text.secondary}>
                {selectedItems.length} {t('common.nouns.items')}
              </Text.S>
              <Button
                onPress={() => openModal(<FileMoveCopyModal path={currentPath} selectedItems={selectedItems} />)}
                variant="tertiary"
                disabled={!canEditSelection}
                accessibilityLabel={t('files.moveCopy.title')}
              >
                <Icon.Copy size={18} />
                {t('files.moveCopy.title')}
              </Button>
              <Button
                onPress={() => openModal(<FileRemoveModal files={selectedItems} />)}
                variant="destructive"
                disabled={!canEditSelection}
                accessibilityLabel={t('remove')}
              >
                <Icon.Trash size={18} aria-hidden />
                {t('remove')}
              </Button>
            </BaseLayoutHeaderActions>
          ) : (
            <>
              <SearchField>
                <Search
                  options={searchOptions}
                  value={query}
                  onChangeText={searchFiles}
                  placeholder={t('files.searchPlaceholder')}
                />
              </SearchField>
              <PageOptionsDropdown
                groupFilter={{
                  options: groupFilterOptions,
                  includedKeys: includedGroupKeys,
                  includeLabel: t('includedGroups'),
                  emptyLabel: t('noGroupsAvailable'),
                  onToggleIncluded: (key) => {
                    const group = groups.find((candidate) => `${candidate.serverId}:${candidate.id}` === key);
                    if (group) handleToggleIncludedGroup(group);
                  },
                }}
              >
                {({ close }) => <FileFilterOptions handleSort={handleSort} comparator={comparator} close={close} />}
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
          <ServerErrors errors={serverErrors} />
        </>
      )}
    />
  );
}
