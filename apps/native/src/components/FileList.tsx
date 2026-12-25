import { ActivityIndicator, FlatList, Platform, View, type ScrollViewProps } from 'react-native';
import { GestureDetector } from 'react-native-gesture-handler';
import { fileBasename, filenameExtension } from '@repo/shared/common';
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
import type { RowSelection, useFileSelection } from '@/hooks/useFileSelection';
import { fileParentPath } from '@/utils/file-pages';
import { trashKey, type TrashEntry } from '@/utils/trash';
import { canEditGroup, type GroupListItem } from '@/hooks/useGroupList';
import { useTranslation } from 'react-i18next';
import { memo, useMemo, useState, type ReactElement } from 'react';
import { UploadPickerModal } from './modals/UploadPicker.modal';
import { FileCreateFolderModal } from './modals/FileName.modal';
import { GroupBadge } from './GroupBadge';
import { WrappingRow } from './layout';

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
  inset: 0;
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

type FileItemDetailsProps = {
  item: Pick<FileListItem, 'name' | 'isDirectory'>;
  metadata: string;
  source?: string;
  group?: GroupListItem;
  folder?: string;
  note?: boolean;
};

export function FileItemDetails({ item, metadata, source, group, folder, note }: FileItemDetailsProps) {
  const colors = useThemeColors();
  const extension = note ? '' : filenameExtension(item.name).slice(1);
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
        <Text.M weight={600} numberOfLines={note ? 2 : undefined}>
          {item.name}
        </Text.M>
        <WrappingRow>
          {source && <GroupBadge group={group} label={source} />}
          {folder && (
            <Text.S style={{ maxWidth: '100%' }} color={theme.colors.text.secondary}>
              {folder}
            </Text.S>
          )}
          <Text.S style={{ maxWidth: '100%' }} color={theme.colors.text.secondary}>
            {metadata}
          </Text.S>
        </WrappingRow>
      </FileDetails>
    </>
  );
}

type FileRowProps = {
  index: number;
  group?: GroupListItem;
  source?: string;
  dateFormatter: Intl.DateTimeFormat;
  selection: RowSelection;
  selecting: boolean;
  selected: boolean;
} & (
  | {
      trash?: false;
      item: FileListItem;
      path: string;
      onClick: (item: FileListItem, toggleOnly: boolean) => void;
    }
  | {
      trash: true;
      item: TrashEntry;
      disabled: boolean;
      onRestore?: () => void;
      onOpen: () => void;
      onToggle: () => void;
    }
);

export const FileRow = memo(function FileRow(props: FileRowProps) {
  const { item, index, group, source, dateFormatter, selection, selecting, selected } = props;
  const { t } = useTranslation();
  const [menuOpen, setMenuOpen] = useState(false);
  const key = props.trash ? trashKey(props.item) : getFileKey(props.item);
  const date = dateFormatter.format(new Date(props.trash ? props.item.deletedAt : props.item.modificationTime));
  const note = props.trash && props.item.kind === 'note';
  const folder = props.trash && !note ? '/' + fileParentPath(item.name) : undefined;
  const name = folder ? fileBasename(item.name) : item.name;
  const label = [item.name, source, date].filter(Boolean).join(', ');
  const selectable = !props.trash || !!props.onRestore;
  const disabled = props.trash && props.disabled;
  const showCheckbox = props.trash || selecting;
  const preview = props.trash && !item.isDirectory && (!selecting || !selectable);
  const click = (toggleOnly: boolean) => {
    if (!props.trash) return props.onClick(props.item, toggleOnly);
    if (selectable && (selecting || toggleOnly || item.isDirectory)) return props.onToggle();
    if (!item.isDirectory) props.onOpen();
  };

  return (
    <FileEntry ref={(view) => selection.register(index, key, view)} $selected={selected} $menuOpen={menuOpen}>
      <FileTarget
        accessibilityRole="button"
        accessibilityLabel={preview ? t('trash.preview', { name: label }) : label}
        disabled={disabled || (!selectable && item.isDirectory)}
        {...(selectable ? selection.target({ index, key, selected }, click) : { onPress: () => click(false) })}
      />
      <SelectionSlot $visible={showCheckbox} pointerEvents="box-none">
        {showCheckbox && (
          <SelectionPadding pointerEvents="box-none">
            <Checkbox
              hitSlop={10}
              label={t('files.select', { name: label })}
              hideLabel
              checked={selected}
              disabled={disabled || !selectable}
              onValueChange={() => click(true)}
            />
          </SelectionPadding>
        )}
      </SelectionSlot>
      <FileItemDetails
        item={{ name, isDirectory: item.isDirectory }}
        metadata={item.isDirectory || item.size === undefined ? date : `${fileSize(item.size)} · ${date}`}
        source={source}
        group={group}
        folder={folder}
        note={note}
      />
      {props.trash
        ? props.onRestore && (
            <Button
              isIcon
              size="small"
              variant="tertiary"
              accessibilityLabel={t('trash.restoreItem', { name: label })}
              disabled={disabled}
              onPress={props.onRestore}
            >
              <Icon.Undo2 size={18} aria-hidden />
            </Button>
          )
        : !selecting && (
            <FileOptionsDropdown
              file={props.item}
              path={props.path}
              canEdit={canEditGroup(group)}
              onOpenChange={setMenuOpen}
            />
          )}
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
          group={findGroup(item)}
          path={list.currentPath}
          source={sourceLabel(item)}
          dateFormatter={dateFormatter}
          selection={selection}
          selecting={hasSelectedItems}
          selected={selectedKeys.has(getFileKey(item))}
          onClick={hasSelectedItems ? handleSelectItem : handleItemClick}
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
