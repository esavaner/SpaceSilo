import { ActivityIndicator, FlatList, Platform, View, type ScrollViewProps } from 'react-native';
import { GestureDetector } from 'react-native-gesture-handler';
import styled, { css } from 'styled-components/native';
import { fileIcons } from '../utils/fileIcons';
import { fileSize } from '@/utils/common';
import { shortDateFormatter } from '@/utils/dates';
import { getCalendars } from 'expo-localization';
import { FileOptionsDropdown } from './dropdowns/FileOptions.dropdown';
import {
  Button,
  Checkbox,
  EmptyState,
  Icon,
  LoadingState,
  Text,
  theme,
  useModal,
  useThemeColors,
} from '@repo/shared/native';
import { getFileKey, type FileListItem, type useFileList } from '@/hooks/useFileList';
import type { useFileSelection } from '@/hooks/useFileSelection';
import { canEditGroup, type GroupListItem } from '@/hooks/useGroupList';
import { useTranslation } from 'react-i18next';
import { memo, useMemo, useState } from 'react';
import { UploadPickerModal } from './modals/UploadPicker.modal';
import { FileCreateFolderModal } from './modals/FileCreateFolder.modal';
import { GroupBadge } from './GroupBadge';

const EmptyActions = styled.View`
  flex-direction: row;
  flex-wrap: wrap;
  justify-content: center;
  gap: ${theme.spacing[200]};
`;

const FileEntry = styled.View<{ $selected: boolean; $menuOpen: boolean }>`
  position: relative;
  flex-direction: row;
  align-items: center;
  padding: ${theme.spacing[300]};
  margin-bottom: ${theme.spacing[100]};
  border-radius: ${theme.radius[300]};
  background-color: ${({ $selected }) => ($selected ? theme.colors.tertiary.hover : 'transparent')};
  z-index: ${({ $menuOpen }) => ($menuOpen ? theme.zIndex.raised : theme.zIndex.base)};
  ${
    Platform.OS === 'web' &&
    css<{ $selected: boolean }>`
      user-select: none;
      &:hover {
        background-color: ${({ $selected }) => ($selected ? theme.colors.tertiary.hover : theme.colors.surface.default)};
      }
    `
  }
`;

const FileTarget = styled.Pressable`
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  left: 0;
  border-radius: ${theme.radius[300]};
  cursor: pointer;
  &:active {
    background-color: ${theme.colors.surface.medium};
  }
`;

const SelectionSlot = styled.View<{ $visible: boolean }>`
  overflow: hidden;
  width: ${({ $visible }) => ($visible ? theme.spacing[1000] : '0px')};
  margin-right: ${({ $visible }) => ($visible ? theme.spacing[200] : '0px')};
`;

const SelectionPadding = styled.View`
  padding: ${theme.spacing[200]};
`;

const FileIcon = styled.View<{ $folder: boolean }>`
  width: ${theme.spacing[1000]};
  height: ${theme.spacing[1000]};
  border-radius: ${theme.radius[300]};
  background-color: ${({ $folder }) => ($folder ? theme.colors.tertiary.hover : theme.colors.surface.default)};
  align-items: center;
  justify-content: center;
  margin-right: ${theme.spacing[300]};
`;

const FileDetails = styled.View`
  flex: 1;
  min-width: 0;
  margin-right: ${theme.spacing[200]};
  gap: ${theme.spacing[100]};
`;

const Metadata = styled.View`
  flex-direction: row;
  flex-wrap: wrap;
  align-items: center;
  gap: ${theme.spacing[200]};
`;

type FileItemDetailsProps = {
  item: Pick<FileListItem, 'name' | 'isDirectory'>;
  metadata: string;
  source?: string;
  group?: GroupListItem;
};

export function FileItemDetails({ item, metadata, source, group }: FileItemDetailsProps) {
  const colors = useThemeColors();
  const extension = item.name.split('.').pop()?.toLowerCase() ?? '';
  const FileTypeIcon = item.isDirectory ? Icon.Folder : (fileIcons[extension] ?? Icon.FileText);
  return (
    <>
      <FileIcon $folder={item.isDirectory} pointerEvents="none">
        <FileTypeIcon
          size={22}
          color={item.isDirectory ? colors.primary.inverted : colors.text.secondary}
          aria-hidden
        />
      </FileIcon>
      <FileDetails pointerEvents="none">
        <Text.M weight={600}>{item.name}</Text.M>
        <Metadata>
          <Text.S numberOfLines={1} style={{ maxWidth: '100%' }} color={theme.colors.text.secondary}>
            {metadata}
          </Text.S>
          {source && <GroupBadge group={group} label={source} />}
        </Metadata>
      </FileDetails>
    </>
  );
}

type FileRowProps = {
  item: FileListItem;
  index: number;
  group?: GroupListItem;
  path: string;
  source?: string;
  dateFormatter: Intl.DateTimeFormat;
  selection: ReturnType<typeof useFileSelection>;
  selecting: boolean;
  selected: boolean;
  onClick: (item: FileListItem, toggleOnly: boolean) => void;
};

const FileRow = memo(function FileRow({
  item,
  index,
  group,
  path,
  source,
  dateFormatter,
  selection,
  selecting,
  selected,
  onClick,
}: FileRowProps) {
  const { t } = useTranslation();
  const [menuOpen, setMenuOpen] = useState(false);
  const key = getFileKey(item);
  const date = dateFormatter.format(new Date(item.modificationTime));

  return (
    <FileEntry ref={(view) => selection.register(index, key, view)} $selected={selected} $menuOpen={menuOpen}>
      <FileTarget
        accessibilityLabel={item.name}
        {...selection.target({ index, key, selected }, (toggleOnly) => onClick(item, toggleOnly))}
      />
      <SelectionSlot $visible={selecting} pointerEvents="box-none">
        {selecting && (
          <SelectionPadding pointerEvents="box-none">
            <Checkbox
              hitSlop={10}
              label={t('files.select', { name: item.name })}
              hideLabel
              checked={selected}
              onValueChange={() => onClick(item, true)}
            />
          </SelectionPadding>
        )}
      </SelectionSlot>
      <FileItemDetails
        item={item}
        metadata={item.isDirectory ? date : `${fileSize(item.size)} · ${date}`}
        source={source}
        group={group}
      />
      {!selecting && (
        <FileOptionsDropdown
          file={item}
          path={path}
          canEdit={Boolean(group && canEditGroup(group))}
          onOpenChange={setMenuOpen}
        />
      )}
    </FileEntry>
  );
});

type FileListProps = Pick<ScrollViewProps, 'refreshControl'> & {
  list: ReturnType<typeof useFileList>;
  selection: ReturnType<typeof useFileSelection>;
  onHome: () => void;
};

export const FileList = ({ list, selection, onHome, refreshControl }: FileListProps) => {
  const { t, i18n } = useTranslation();
  const colors = useThemeColors();
  const { openModal } = useModal();
  const timeZone = getCalendars()[0].timeZone || 'UTC';
  const dateFormatter = useMemo(() => shortDateFormatter(i18n.language, timeZone), [i18n.language, timeZone]);
  const {
    canAdd,
    folder,
    sourceBadge,
    unavailable,
    findGroup,
    items,
    handleItemClick,
    handleSelectItem,
    hasSelectedItems,
    listState,
    listKey,
    loadMore,
    selectedKeys,
    serverErrors,
  } = list;

  const content = (
    <FlatList
      ref={selection.listRef}
      key={listKey}
      data={items}
      windowSize={Platform.OS === 'web' ? 7 : undefined}
      keyExtractor={getFileKey}
      keyboardShouldPersistTaps="handled"
      refreshControl={refreshControl}
      onEndReached={loadMore}
      onEndReachedThreshold={0.75}
      contentContainerStyle={{ paddingBottom: 80 }}
      ListFooterComponent={
        listState === 'loadingMore' ? (
          <ActivityIndicator color={colors.primary.default} accessibilityLabel={t('loading')} />
        ) : undefined
      }
      ListEmptyComponent={
        unavailable ? (
          <EmptyState description={t('files.unavailable')} action={<Button onPress={onHome}>{t('home')}</Button>} />
        ) : listState === 'loading' ? (
          <LoadingState label={t('loading')} />
        ) : !serverErrors.length ? (
          <EmptyState
            description={t('files.empty')}
            action={
              canAdd && (
                <EmptyActions>
                  <Button onPress={() => openModal(<UploadPickerModal kind="file" folder={folder} />)}>
                    <Icon.Plus size={18} />
                    {t('files.upload.title')}
                  </Button>
                  <Button variant="secondary" onPress={() => openModal(<FileCreateFolderModal folder={folder} />)}>
                    <Icon.Folder size={18} />
                    {t('files.createFolder')}
                  </Button>
                </EmptyActions>
              )
            }
          />
        ) : undefined
      }
      renderItem={({ item, index }) => (
        <FileRow
          item={item}
          index={index}
          group={findGroup(item)}
          path={list.currentPath}
          source={folder ? undefined : sourceBadge(item)}
          dateFormatter={dateFormatter}
          selection={selection}
          selecting={hasSelectedItems}
          selected={selectedKeys.has(getFileKey(item))}
          onClick={hasSelectedItems ? handleSelectItem : handleItemClick}
        />
      )}
    />
  );

  if (!selection.gesture) return content;
  return (
    <GestureDetector gesture={selection.gesture}>
      <View style={{ flex: 1 }}>{content}</View>
    </GestureDetector>
  );
};
