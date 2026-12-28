import { FlatList, Platform, View, type ScrollViewProps, type ViewInstance } from 'react-native';
import { GestureDetector } from 'react-native-gesture-handler';
import { fileBasename, fileExtensionLabel } from '@repo/shared/common';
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
  IconButton,
  ListRow,
  Loader,
  LoadingState,
  Text,
  focusOutline,
  theme,
  useModal,
  useThemeColors,
} from '@repo/shared/native';
import { getFileKey, type FileListItem, type useFileList } from '@/hooks/useFileList';
import type { RowSelection, useFileSelection } from '@/hooks/useFileSelection';
import { fileParentPath } from '@/utils/file-pages';
import { trashKey, type TrashEntry } from '@/utils/trash';
import { canEditShelf, type ShelfListItem } from '@/hooks/useShelfList';
import { useTranslation } from 'react-i18next';
import { memo, useMemo, useState, type ReactElement, type Ref } from 'react';
import { UploadPickerModal } from './modals/UploadPicker.modal';
import { FileCreateFolderModal } from './modals/FileName.modal';
import { ShelfBadge } from './ShelfBadge';
import { ActionRow, searchResultStyle, WrappingRow } from './layout';

const EmptyActions = styled(ActionRow)`
  justify-content: center;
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
  inset: 0;
  border-radius: ${theme.radius[300]};
  cursor: pointer;
  &:active {
    background-color: ${theme.colors.surface.medium};
  }
  ${focusOutline('-2px')}
`;

const SelectionSlot = styled.View`
  overflow: hidden;
  width: ${theme.spacing[1000]};
  margin-right: ${theme.spacing[200]};
  padding: ${theme.spacing[200]};
`;

const FileIcon = styled.View<{ $folder: boolean }>`
  width: ${theme.spacing[1000]};
  height: ${theme.spacing[1000]};
  border-radius: ${theme.radius[300]};
  background-color: ${({ $folder }) => ($folder ? theme.colors.tertiary.hover : theme.colors.surface.default)};
  align-items: center;
  justify-content: center;
`;

type FileItemDetailsProps = {
  item: Pick<FileListItem, 'name' | 'isDirectory'> | TrashEntry;
  metadata: string;
  source?: string;
  shelf?: ShelfListItem;
  ref?: Ref<ViewInstance>;
  onPress?: () => void;
};

export function FileItemDetails({ item, metadata, source, shelf, ref, onPress }: FileItemDetailsProps) {
  const colors = useThemeColors();
  const note = 'kind' in item && item.kind === 'note';
  const folder = 'kind' in item && item.kind === 'file' ? '/' + fileParentPath(item.name) : undefined;
  const name = folder ? fileBasename(item.name) : item.name;
  const extension = note ? '' : fileExtensionLabel(name);
  const FileTypeIcon = item.isDirectory ? Icon.Folder : (fileIcons[extension] ?? Icon.FileText);
  return (
    <ListRow
      ref={ref}
      padded={false}
      onPress={onPress}
      pointerEvents={onPress ? 'auto' : 'none'}
      style={onPress ? searchResultStyle : { flex: 1, marginRight: 8 }}
      leading={
        <FileIcon $folder={item.isDirectory}>
          <FileTypeIcon
            size={22}
            color={item.isDirectory ? colors.primary.inverted : colors.text.secondary}
            aria-hidden
          />
        </FileIcon>
      }
      title={
        <Text.M weight={600} numberOfLines={note ? 2 : undefined}>
          {name}
        </Text.M>
      }
      description={
        <WrappingRow>
          {source && <ShelfBadge shelf={shelf} label={source} />}
          {folder && (
            <Text.S style={{ maxWidth: '100%' }} color={theme.colors.text.secondary}>
              {folder}
            </Text.S>
          )}
          <Text.S style={{ maxWidth: '100%' }} color={theme.colors.text.secondary}>
            {metadata}
          </Text.S>
        </WrappingRow>
      }
    />
  );
}

type FileRowProps = {
  item: FileListItem | TrashEntry;
  index: number;
  shelf?: ShelfListItem;
  source?: string;
  dateFormatter: Intl.DateTimeFormat;
  selection: RowSelection;
  selected: boolean;
  disabled?: boolean;
  onOpen?: () => void;
  onRestore?: () => void;
};

export const FileRow = memo(function FileRow({
  item,
  index,
  shelf,
  source,
  dateFormatter,
  selection,
  selected,
  disabled,
  onOpen,
  onRestore,
}: FileRowProps) {
  const { t } = useTranslation();
  const [menuOpen, setMenuOpen] = useState(false);
  const trash = 'kind' in item;
  const key = trash ? trashKey(item) : getFileKey(item);
  const date = dateFormatter.format(new Date(trash ? item.deletedAt : item.modificationTime));
  const label = [item.name, source, date].filter(Boolean).join(', ');
  const showCheckbox = trash || !onOpen;
  const selectable = !trash || !!onRestore;
  return (
    <FileEntry ref={(view) => selection.register(index, key, view)} $selected={selected} $menuOpen={menuOpen}>
      <FileTarget
        accessibilityRole="button"
        accessibilityLabel={trash && onOpen ? t('trash.preview', { name: label }) : label}
        disabled={disabled || (!onOpen && !selectable)}
        {...(selectable ? selection.target({ index, key, selected }, onOpen) : { onPress: onOpen })}
      />
      {showCheckbox && (
        <SelectionSlot pointerEvents="box-none">
          <Checkbox
            hitSlop={10}
            label={t('files.select', { name: label })}
            hideLabel
            checked={selected}
            disabled={disabled || !selectable}
            onValueChange={() => selection.toggle(key)}
          />
        </SelectionSlot>
      )}
      <FileItemDetails
        item={item}
        metadata={item.isDirectory || item.size === undefined ? date : `${fileSize(item.size)} · ${date}`}
        source={source}
        shelf={shelf}
      />
      {onRestore && (
        <IconButton
          icon={Icon.Undo2}
          size="small"
          accessibilityLabel={t('trash.restoreItem', { name: label })}
          disabled={disabled}
          onPress={onRestore}
        />
      )}
      {!trash && onOpen && <FileOptionsDropdown file={item} canEdit={canEditShelf(shelf)} onOpenChange={setMenuOpen} />}
    </FileEntry>
  );
});

export function FileRows({ selection, children }: { selection: RowSelection; children: ReactElement }) {
  if (!selection.gesture) return children;
  return <GestureDetector gesture={selection.gesture}>{children}</GestureDetector>;
}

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
    sourceLabel,
    unavailable,
    findShelf,
    items,
    openItem,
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
          <Loader style={{ alignSelf: 'center' }} color={colors.primary.default} accessibilityLabel={t('loading')} />
        ) : undefined
      }
      ListEmptyComponent={
        unavailable ? (
          <EmptyState description={t('files.unavailable')} action={<Button onPress={onHome}>{t('home')}</Button>} />
        ) : listState === 'loading' ? (
          <LoadingState label={t('loading')} />
        ) : !serverErrors.length ? (
          <EmptyState
            title={t('files.empty')}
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
          shelf={findShelf(item)}
          source={sourceLabel(item)}
          dateFormatter={dateFormatter}
          selection={selection}
          selected={selectedKeys.has(getFileKey(item))}
          onOpen={hasSelectedItems ? undefined : () => openItem(item)}
        />
      )}
    />
  );

  return (
    <FileRows selection={selection}>
      <View style={{ flex: 1 }}>{content}</View>
    </FileRows>
  );
};
