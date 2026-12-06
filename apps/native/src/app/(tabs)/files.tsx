import { Breadcrumb } from '@/components/breadcrumb';
import { FileList } from '@/components/FileList';
import { useFilesContext } from '@/providers/FilesProvider';
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useWindowDimensions } from 'react-native';
import styled from 'styled-components/native';
import { BaseLayout } from '@/components/base-layout';
import { FileMoveCopyModal } from '@/components/modals/FileMoveCopy.modal';
import { FileRemoveModal } from '@/components/modals/FileRemove.modal';
import { Search } from '@/components/search';
import { useFileSearch, type FileSearchItem } from '@/hooks/useFileSearch';
import { Button, Icon, Text, theme, useModal, useThemeColors } from '@repo/shared/native';
import { canEditGroup } from '@/hooks/useGroupList';
import { ServerBadge } from '@/components/ServerBadge';

const HeadingRow = styled.View`
  flex-direction: row;
  flex-wrap: wrap;
  align-items: center;
  gap: ${theme.spacing[400]};
  z-index: ${theme.zIndex.raised};
`;

const SearchField = styled.View<{ $wide: boolean }>`
  width: ${({ $wide }) => ($wide ? '320px' : '100%')};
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

const SelectionBar = styled.View<{ $active: boolean }>`
  flex-direction: row;
  min-height: ${theme.spacing[1200]};
  align-items: center;
  background-color: ${({ $active }) => ($active ? theme.colors.surface.medium : theme.colors.surface.default)};
`;

const SelectionActions = styled.View`
  flex-direction: row;
  width: 100%;
  align-items: center;
  gap: ${theme.spacing[200]};
`;

const SelectionCount = styled(Text)`
  flex: 1;
`;

export default function FilesPage() {
  const { t } = useTranslation();
  const { path } = useLocalSearchParams<{ path?: string }>();
  const { openModal } = useModal();
  const colors = useThemeColors();
  const { width } = useWindowDimensions();
  const { clearSearch, query, results, searchFiles } = useFileSearch();

  const {
    currentPath,
    groups,
    handlePathClick,
    handleClearSelection,
    hasSelectedItems,
    selectedItems,
    setInitialPath,
  } = useFilesContext();
  const canEditSelection =
    selectedItems.length > 0 &&
    selectedItems.every((item) => {
      const group = groups.find((candidate) => candidate.serverId === item.serverId && candidate.id === item.groupId);
      return Boolean(group && canEditGroup(group));
    });

  useEffect(() => {
    if (path) {
      setInitialPath(path);
    }
  }, []);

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
    <SearchResult key={`${file.serverId}:${file.groupId}:${file.uri}`} onPress={() => handleSearchSelect(file)}>
      {file.isDirectory ? (
        <Icon.Folder color={colors.text.brand} size={18} />
      ) : (
        <Icon.FileText color={colors.text.default} size={18} />
      )}
      <SearchResultDetails>
        <Text numberOfLines={1}>{file.name}</Text>
        <Text.S color={theme.colors.text.secondary} numberOfLines={1}>
          /{file.uri}
        </Text.S>
        <ServerBadge serverId={file.serverId} />
      </SearchResultDetails>
    </SearchResult>
  ));

  const header = (
    <>
      <HeadingRow>
        <Text.H1>{t('navigation.files')}</Text.H1>
        <SearchField $wide={width >= theme.breakpointNumbers.md}>
          <Search
            options={searchOptions}
            value={query}
            onChangeText={searchFiles}
            placeholder={t('files.searchPlaceholder')}
          />
        </SearchField>
      </HeadingRow>
      <SelectionBar $active={hasSelectedItems}>
        {hasSelectedItems ? (
          <SelectionActions>
            <Button
              variant="tertiary"
              size="small"
              onPress={handleClearSelection}
              accessibilityLabel={t('files.clearSelection')}
            >
              <Icon.X size={18} color={colors.text.brand} />
            </Button>
            <SelectionCount>
              {selectedItems.length} {t('common.nouns.items')}
            </SelectionCount>
            <Button
              onPress={() => openModal(<FileMoveCopyModal path={currentPath} selectedItems={selectedItems} />)}
              variant="tertiary"
              size="small"
              disabled={!canEditSelection}
              accessibilityLabel={t('files.moveCopy.title')}
            >
              <Icon.Copy size={18} color={colors.text.brand} />
            </Button>
            <Button
              onPress={() => openModal(<FileRemoveModal files={selectedItems} />)}
              variant="tertiary"
              size="small"
              disabled={!canEditSelection}
              accessibilityLabel={t('common.actions.remove')}
            >
              <Icon.Trash size={18} color={colors.text.danger} />
            </Button>
          </SelectionActions>
        ) : (
          <Breadcrumb
            pathItems={currentPath.split(/\/|\\/)}
            handlePathClick={handlePathClick}
            homeDirName={t('files.homeDir')}
          />
        )}
      </SelectionBar>
    </>
  );

  return (
    <BaseLayout header={header} scrollable={false}>
      <FileList />
    </BaseLayout>
  );
}
