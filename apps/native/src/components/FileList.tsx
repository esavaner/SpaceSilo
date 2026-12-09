import { Platform } from 'react-native';
import styled, { css } from 'styled-components/native';
import { fileIcons } from '../utils/fileIcons';
import { fileSize } from '@/utils/common';
import { formatInTimeZone } from 'date-fns-tz';
import { getCalendars } from 'expo-localization';
import { FileOptionsDropdown } from './dropdowns/FileOptions.dropdown';
import { useFilesContext } from '@/providers/FilesProvider';
import { Button, Checkbox, EmptyState, Icon, Text, theme, useModal, useThemeColors } from '@repo/shared/native';
import { type FileListItem } from '@/hooks/useFileList';
import { canEditGroup } from '@/hooks/useGroupList';
import { ServerErrors } from './ServerErrors';
import { ServerBadge } from './ServerBadge';
import { useTranslation } from 'react-i18next';
import { useState } from 'react';
import { UploadPickerModal } from './modals/UploadPicker.modal';

const List = styled.ScrollView`
  flex: 1;
  width: 100%;
  z-index: ${theme.zIndex.base};
`;

const ListContent = styled.View`
  padding-right: ${theme.spacing[200]};
  padding-bottom: 80px;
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

type Props = {
  currentPath?: string;
};

export const FileList = ({ currentPath = '' }: Props) => {
  const { t } = useTranslation();
  const colors = useThemeColors();
  const { openModal } = useModal();
  const [openMenu, setOpenMenu] = useState<string | null>(null);
  const { groups, items, handleItemClick, handleSelectItem, hasSelectedItems, isLoading, selectedItems, serverErrors } =
    useFilesContext();

  const getIcon = (item: FileListItem) => {
    const extension = item.name.split('.').pop()?.toLowerCase() ?? '';
    const FileTypeIcon = item.isDirectory ? Icon.Folder : (fileIcons[extension] ?? Icon.FileText);
    return (
      <FileTypeIcon
        size={item.isDirectory ? 28 : 18}
        color={item.isDirectory ? colors.text.brand : colors.text.default}
      />
    );
  };

  const getItemTime = (time: string | Date) => {
    const date = new Date(time);
    const timeZone = getCalendars()[0].timeZone || 'UTC';
    return formatInTimeZone(date, timeZone, 'd MMM yyyy');
  };

  return (
    <List keyboardShouldPersistTaps="handled">
      <ListContent>
        <ServerErrors errors={serverErrors} />
        {items.length === 0 && !isLoading && (
          <EmptyState
            description={t('files.empty')}
            action={
              <Button
                onPress={() => openModal(<UploadPickerModal kind="file" currentPath={currentPath} />)}
                style={{ alignSelf: 'flex-start' }}
              >
                <Icon.Plus size={18} color={colors.text.inverted} />
                <Text.S color={colors.text.inverted}>{t('files.upload.title')}</Text.S>
              </Button>
            }
          />
        )}
        {items.map((item) => {
          const itemKey = `${item.serverId}:${item.groupId}:${item.uri}`;
          const isSelected = selectedItems.some(
            (selected) =>
              selected.serverId === item.serverId && selected.groupId === item.groupId && selected.uri === item.uri
          );
          const itemGroup = groups.find((group) => group.serverId === item.serverId && group.id === item.groupId);
          return (
            <FileEntry key={itemKey} $selected={!!isSelected} $menuOpen={openMenu === itemKey}>
              <FileTarget onPress={() => handleItemClick(item)} onLongPress={() => handleSelectItem(item)}>
                <SelectionSlot $visible={hasSelectedItems}>
                  {hasSelectedItems && (
                    <SelectionToggle
                      checked={!!isSelected}
                      label={t('files.selectItem', { name: item.name })}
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
                    <ServerBadge serverId={item.serverId} />
                  </Metadata>
                </FileDetails>
              </FileTarget>

              {!hasSelectedItems && (
                <FileOptionsDropdown
                  file={item}
                  canEdit={Boolean(itemGroup && canEditGroup(itemGroup))}
                  onOpenChange={(open) => setOpenMenu(open ? itemKey : null)}
                />
              )}

              <GroupMarker $color={itemGroup?.color} pointerEvents="none" />
            </FileEntry>
          );
        })}
      </ListContent>
    </List>
  );
};
