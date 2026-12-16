import { ActivityIndicator, FlatList, Platform, type ScrollViewProps } from 'react-native';
import styled, { css } from 'styled-components/native';
import { fileIcons } from '../utils/fileIcons';
import { fileSize } from '@/utils/common';
import { formatInTimeZone } from 'date-fns-tz';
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
import { canEditGroup } from '@/hooks/useGroupList';
import { useTranslation } from 'react-i18next';
import { useState } from 'react';
import { UploadPickerModal } from './modals/UploadPicker.modal';
import { FileCreateFolderModal } from './modals/FileCreateFolder.modal';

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
  padding: ${theme.spacing[200]} ${theme.spacing[400]};
  margin-bottom: ${theme.spacing[200]};
  border-radius: ${theme.radius[150]};
  background-color: ${({ $selected }) => ($selected ? theme.colors.surface.stronger : 'transparent')};
  z-index: ${({ $menuOpen }) => ($menuOpen ? theme.zIndex.raised : theme.zIndex.base)};
  ${
    Platform.OS === 'web' &&
    css`
      &:hover {
        background-color: ${theme.colors.surface.medium};
      }
    `
  }
`;

const FileTarget = styled.Pressable`
  flex: 1;
  flex-direction: row;
  align-items: center;
  border-radius: ${theme.radius[150]};
  cursor: pointer;
  &:active {
    background-color: ${theme.colors.surface.medium};
  }
`;

const SelectionSlot = styled.View<{ $visible: boolean }>`
  overflow: hidden;
  width: ${({ $visible }) => ($visible ? theme.spacing[1200] : '0px')};
  margin-right: ${({ $visible }) => ($visible ? theme.spacing[200] : '0px')};
`;

const SelectionPadding = styled.View`
  padding: ${theme.spacing[300]};
`;

const FileIcon = styled.View`
  width: 28px;
  align-items: center;
  justify-content: center;
  margin-right: ${theme.spacing[400]};
`;

const FileDetails = styled.View`
  flex: 1;
`;

const Metadata = styled.View`
  flex-direction: row;
  flex-wrap: wrap;
  gap: ${theme.spacing[100]};
`;

const GroupMarker = styled.View<{ $color?: string | null }>`
  position: absolute;
  left: 0;
  width: ${theme.spacing[100]};
  height: 28px;
  border-radius: ${theme.radius[150]};
  background-color: ${({ $color }) => $color ?? 'transparent'};
`;

type SelectionToggleProps = {
  checked: boolean;
  onPress: () => void;
  label: string;
};

const SelectionToggle = ({ checked, onPress, label }: SelectionToggleProps) => (
  <SelectionPadding>
    <Checkbox
      hitSlop={10}
      label={label}
      hideLabel
      checked={checked}
      onValueChange={onPress}
      onPress={(event) => event.stopPropagation()}
    />
  </SelectionPadding>
);

type FileListProps = Pick<ScrollViewProps, 'refreshControl'> & {
  list: ReturnType<typeof useFileList>;
  onHome: () => void;
};

export const FileList = ({ list, onHome, refreshControl }: FileListProps) => {
  const { t } = useTranslation();
  const colors = useThemeColors();
  const { openModal } = useModal();
  const [openMenu, setOpenMenu] = useState<string | null>(null);
  const {
    canAdd,
    folder,
    sourceLabel,
    unavailable,
    groups,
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

  const getIcon = (item: FileListItem) => {
    const extension = item.name.split('.').pop()?.toLowerCase() ?? '';
    const FileTypeIcon = item.isDirectory ? Icon.Folder : (fileIcons[extension] ?? Icon.FileText);
    return (
      <FileTypeIcon size={item.isDirectory ? 28 : 18} color={item.isDirectory ? colors.primary.default : undefined} />
    );
  };

  const getItemTime = (time: string | Date) => {
    const date = new Date(time);
    const timeZone = getCalendars()[0].timeZone || 'UTC';
    return formatInTimeZone(date, timeZone, 'd MMM yyyy');
  };

  return (
    <FlatList
      key={listKey}
      data={items}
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
      renderItem={({ item }) => {
        const itemKey = getFileKey(item);
        const isSelected = selectedKeys.has(itemKey);
        const itemGroup = groups.find((group) => group.serverId === item.serverId && group.id === item.groupId);
        return (
          <FileEntry $selected={isSelected} $menuOpen={openMenu === itemKey}>
            <FileTarget onPress={() => handleItemClick(item)} onLongPress={() => handleSelectItem(item)}>
              <SelectionSlot $visible={hasSelectedItems}>
                {hasSelectedItems && (
                  <SelectionToggle
                    checked={isSelected}
                    label={t('files.select', { name: item.name })}
                    onPress={() => handleSelectItem(item)}
                  />
                )}
              </SelectionSlot>

              <FileIcon>{getIcon(item)}</FileIcon>
              <FileDetails>
                <Text.L>{item.name}</Text.L>
                <Metadata>
                  {!item.isDirectory && <Text.S color={theme.colors.text.assistive}>{fileSize(item.size)},</Text.S>}
                  <Text.S color={theme.colors.text.assistive}>{getItemTime(item.modificationTime)}</Text.S>
                </Metadata>
                {!folder && (
                  <Text.S numberOfLines={1} color={theme.colors.text.secondary}>
                    {sourceLabel(item)}
                  </Text.S>
                )}
              </FileDetails>
            </FileTarget>

            {!hasSelectedItems && (
              <FileOptionsDropdown
                file={item}
                path={list.currentPath}
                canEdit={Boolean(itemGroup && canEditGroup(itemGroup))}
                onOpenChange={(open) => setOpenMenu(open ? itemKey : null)}
              />
            )}

            <GroupMarker $color={itemGroup?.color} pointerEvents="none" />
          </FileEntry>
        );
      }}
    />
  );
};
