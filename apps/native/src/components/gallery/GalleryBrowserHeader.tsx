import { Breadcrumb, type BreadcrumbItem } from '@/components/breadcrumb';
import {
  PageOptionsDropdown,
  type PageOptionsGroupFilter,
  PageOptionsLabel,
  PageOptionsSection,
  PageOptionsSeparator,
} from '@/components/dropdowns/PageOptions.dropdown';
import { Search } from '@/components/search';
import { BaseLayoutHeaderActions } from '@/components/base-layout';
import { Button, DropdownOption, Icon, Switch, Text, theme, useThemeColors } from '@repo/shared/native';
import { type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import styled from 'styled-components/native';

const SelectionCount = styled.View`
  flex-direction: row;
  align-items: center;
  gap: ${theme.spacing[100]};
`;

const SearchField = styled.View`
  flex: 1;
  min-width: 200px;
`;

type LabelledOption<T extends string> = {
  label: string;
  value: T;
};

type GalleryBrowserHeaderProps<GroupBy extends string, ViewMode extends string, PendingAction extends string> = {
  isTrashMode: boolean;
  title: string;
  breadcrumbItems: BreadcrumbItem[];
  albumSearch?: {
    value: string;
    options: ReactNode[];
    onChangeText: (value: string) => void;
    placeholder: string;
  };
  viewModeOptions: LabelledOption<ViewMode>[];
  viewMode: ViewMode;
  onViewModeChange: (value: ViewMode) => void;
  groupByOptions: LabelledOption<GroupBy>[];
  groupBy: GroupBy;
  onGroupByChange: (value: GroupBy) => void;
  groupFilter: PageOptionsGroupFilter;
  isSelectionMode: boolean;
  selectedItemCountLabel: string;
  hasSelectedGroup: boolean;
  showRemoveFromAlbum: boolean;
  canRemoveFromAlbum: boolean;
  canEditSelection: boolean;
  canAdminSelection: boolean;
  canTrashSelection: boolean;
  canUpload: boolean;
  canCreateAlbum: boolean;
  canEditAlbum: boolean;
  canDeleteAlbum: boolean;
  canRestoreAll: boolean;
  canDeleteAll: boolean;
  pendingAction: PendingAction | null;
  serverCount: number;
  isUploading: boolean;
  showDeviceMediaToggle?: boolean;
  showDeviceMedia?: boolean;
  onShowDeviceMediaChange?: (show: boolean) => void;
  onCreateAlbum: () => void;
  onRenameAlbum: () => void;
  onMoveAlbum: () => void;
  onDeleteAlbum: () => void;
  onUpload: () => void;
  onClearSelection: () => void;
  onAddToAlbum: () => void;
  onRemoveFromAlbum: () => void;
  onTrashSelected: () => void;
  onRestoreSelected: () => void;
  onDeleteSelectedPermanently: () => void;
  onRestoreAll: () => void;
  onDeleteAll: () => void;
};

function OptionSection<T extends string>({
  label,
  options,
  value,
  onChange,
  close,
}: {
  label: string;
  options: LabelledOption<T>[];
  value: T;
  onChange: (value: T) => void;
  close: () => void;
}) {
  const colors = useThemeColors();

  return (
    <PageOptionsSection>
      <PageOptionsLabel>{label}</PageOptionsLabel>
      {options.map((option) => (
        <DropdownOption
          key={option.value}
          role="menuitem"
          accessibilityState={{ checked: option.value === value }}
          aria-checked={option.value === value}
          $selected={option.value === value}
          onPress={() => {
            onChange(option.value);
            close();
          }}
        >
          <Text.S style={{ flex: 1 }}>{option.label}</Text.S>
          {option.value === value ? <Icon.Check size={18} color={colors.text.default} aria-hidden /> : null}
        </DropdownOption>
      ))}
    </PageOptionsSection>
  );
}

function ActionOption({
  label,
  icon,
  onPress,
  close,
  disabled = false,
  destructive = false,
}: {
  label: string;
  icon: ReactNode;
  onPress: () => void;
  close: (action: () => void) => void;
  disabled?: boolean;
  destructive?: boolean;
}) {
  const colors = useThemeColors();
  const color = disabled ? colors.text.disabled : destructive ? colors.text.danger : colors.text.default;

  return (
    <DropdownOption
      role="menuitem"
      disabled={disabled}
      $disabled={disabled}
      accessibilityState={{ disabled }}
      onPress={() => close(onPress)}
    >
      {icon}
      <Text.S color={color}>{label}</Text.S>
    </DropdownOption>
  );
}

export function GalleryBrowserHeader<GroupBy extends string, ViewMode extends string, PendingAction extends string>({
  isTrashMode,
  breadcrumbItems,
  albumSearch,
  viewModeOptions,
  viewMode,
  onViewModeChange,
  groupByOptions,
  groupBy,
  onGroupByChange,
  groupFilter,
  isSelectionMode,
  selectedItemCountLabel,
  hasSelectedGroup,
  showRemoveFromAlbum,
  canRemoveFromAlbum,
  canEditSelection,
  canAdminSelection,
  canTrashSelection,
  canUpload,
  canCreateAlbum,
  canEditAlbum,
  canDeleteAlbum,
  canRestoreAll,
  canDeleteAll,
  pendingAction,
  serverCount,
  isUploading,
  showDeviceMediaToggle = false,
  showDeviceMedia = false,
  onShowDeviceMediaChange,
  onCreateAlbum,
  onRenameAlbum,
  onMoveAlbum,
  onDeleteAlbum,
  onUpload,
  onClearSelection,
  onAddToAlbum,
  onRemoveFromAlbum,
  onTrashSelected,
  onRestoreSelected,
  onDeleteSelectedPermanently,
  onRestoreAll,
  onDeleteAll,
}: GalleryBrowserHeaderProps<GroupBy, ViewMode, PendingAction>) {
  const { t } = useTranslation();
  const colors = useThemeColors();
  const noServers = serverCount === 0;
  const selectionBlocksAlbumCreation = isSelectionMode && (!hasSelectedGroup || !canEditSelection);
  const actionPending = pendingAction !== null;

  return (
    <>
      {isSelectionMode ? (
        <SelectionCount>
          <Button
            variant="tertiary"
            size="small"
            onPress={onClearSelection}
            accessibilityLabel={t('gallery.actions.clearSelection')}
          >
            <Icon.X size={18} color={colors.text.default} aria-hidden />
          </Button>
          <Text.S color={theme.colors.text.secondary}>{selectedItemCountLabel}</Text.S>
        </SelectionCount>
      ) : null}
      {!isTrashMode && breadcrumbItems.length > 0 ? <Breadcrumb items={breadcrumbItems} /> : null}

      {albumSearch ? (
        <SearchField>
          <Search
            options={albumSearch.options}
            value={albumSearch.value}
            onChangeText={albumSearch.onChangeText}
            placeholder={albumSearch.placeholder}
          />
        </SearchField>
      ) : null}
      <BaseLayoutHeaderActions>
        {isTrashMode ? (
          isSelectionMode ? (
            <>
              <Button
                variant="secondary"
                onPress={onRestoreSelected}
                loading={pendingAction === 'restore'}
                disabled={!canEditSelection || actionPending}
              >
                <Icon.Check
                  size={18}
                  color={!canEditSelection || actionPending ? colors.text.disabled : colors.text.default}
                  aria-hidden
                />
                {t('gallery.actions.restoreSelected')}
              </Button>
              <Button
                variant="destructive"
                onPress={onDeleteSelectedPermanently}
                loading={pendingAction === 'delete-permanently'}
                disabled={!canAdminSelection || actionPending}
              >
                <Icon.Trash
                  size={18}
                  color={!canAdminSelection || actionPending ? colors.text.disabled : colors.text.inverted}
                  aria-hidden
                />
                {t('gallery.actions.deletePermanently')}
              </Button>
            </>
          ) : (
            <>
              <Button
                variant="secondary"
                onPress={onRestoreAll}
                loading={pendingAction === 'restore-all'}
                disabled={noServers || !canRestoreAll || actionPending}
              >
                <Icon.Check
                  size={18}
                  color={noServers || !canRestoreAll || actionPending ? colors.text.disabled : colors.text.default}
                  aria-hidden
                />
                {t('gallery.actions.restoreAll')}
              </Button>
              <Button
                variant="destructive"
                onPress={onDeleteAll}
                loading={pendingAction === 'delete-all'}
                disabled={noServers || !canDeleteAll || actionPending}
              >
                <Icon.Trash
                  size={18}
                  color={noServers || !canDeleteAll || actionPending ? colors.text.disabled : colors.text.inverted}
                  aria-hidden
                />
                {t('gallery.actions.deleteAll')}
              </Button>
            </>
          )
        ) : (
          <>
            <Button
              variant="secondary"
              onPress={onCreateAlbum}
              disabled={noServers || !canCreateAlbum || selectionBlocksAlbumCreation}
            >
              <Icon.Folder
                size={18}
                color={
                  noServers || !canCreateAlbum || selectionBlocksAlbumCreation
                    ? colors.text.disabled
                    : colors.text.default
                }
                aria-hidden
              />
              {breadcrumbItems.length > 0 ? t('gallery.actions.newSubalbum') : t('gallery.actions.newAlbum')}
            </Button>
            <Button onPress={onUpload} loading={isUploading} disabled={!canUpload}>
              <Icon.Plus size={18} color={!canUpload ? colors.text.disabled : colors.text.inverted} aria-hidden />
              {t('gallery.actions.upload')}
            </Button>
          </>
        )}

        <PageOptionsDropdown groupFilter={groupFilter}>
          {({ close, closeAndRun }) => (
            <>
              {isSelectionMode && !isTrashMode ? (
                <PageOptionsSection>
                  <PageOptionsLabel>{t('gallery.selected')}</PageOptionsLabel>
                  <ActionOption
                    label={t('gallery.actions.addToAlbum')}
                    icon={<Icon.Folder size={18} color={colors.text.default} aria-hidden />}
                    onPress={onAddToAlbum}
                    close={closeAndRun}
                    disabled={!hasSelectedGroup || !canEditSelection || actionPending}
                  />
                  {showRemoveFromAlbum ? (
                    <ActionOption
                      label={t('gallery.actions.removeFromAlbum')}
                      icon={<Icon.FolderInput size={18} color={colors.text.default} aria-hidden />}
                      onPress={onRemoveFromAlbum}
                      close={closeAndRun}
                      disabled={!canRemoveFromAlbum || actionPending}
                    />
                  ) : null}
                  <ActionOption
                    label={t('gallery.actions.trash')}
                    icon={<Icon.Trash size={18} color={colors.text.danger} aria-hidden />}
                    onPress={onTrashSelected}
                    close={closeAndRun}
                    disabled={!canTrashSelection || actionPending}
                    destructive
                  />
                  {!hasSelectedGroup || !canEditSelection ? (
                    <Text.S color={theme.colors.text.secondary}>{t('gallery.singleGroupRequired')}</Text.S>
                  ) : null}
                </PageOptionsSection>
              ) : null}

              {isSelectionMode && !isTrashMode ? <PageOptionsSeparator /> : null}

              {!isTrashMode ? (
                <>
                  <OptionSection
                    label={t('gallery.viewModes.label')}
                    options={viewModeOptions}
                    value={viewMode}
                    onChange={onViewModeChange}
                    close={close}
                  />
                  <PageOptionsSeparator />
                  <OptionSection
                    label={t('gallery.groupBy.label')}
                    options={groupByOptions}
                    value={groupBy}
                    onChange={onGroupByChange}
                    close={close}
                  />
                  {showDeviceMediaToggle ? (
                    <>
                      <PageOptionsSeparator />
                      <PageOptionsSection>
                        <Switch
                          label={t('deviceMedia.toggle')}
                          checked={showDeviceMedia}
                          onValueChange={onShowDeviceMediaChange}
                        />
                      </PageOptionsSection>
                    </>
                  ) : null}
                </>
              ) : null}

              {!isTrashMode && breadcrumbItems.length > 0 ? (
                <>
                  <PageOptionsSeparator />
                  <PageOptionsSection>
                    <PageOptionsLabel>{t('gallery.menu.albumActions')}</PageOptionsLabel>
                    <ActionOption
                      label={t('gallery.actions.renameAlbum')}
                      icon={<Icon.Pencil size={18} color={colors.text.default} aria-hidden />}
                      onPress={onRenameAlbum}
                      close={closeAndRun}
                      disabled={!canEditAlbum}
                    />
                    <ActionOption
                      label={t('gallery.actions.moveAlbum')}
                      icon={<Icon.FolderInput size={18} color={colors.text.default} aria-hidden />}
                      onPress={onMoveAlbum}
                      close={closeAndRun}
                      disabled={!canEditAlbum}
                    />
                    <ActionOption
                      label={t('gallery.actions.deleteAlbum')}
                      icon={<Icon.Trash size={18} color={colors.text.danger} aria-hidden />}
                      onPress={onDeleteAlbum}
                      close={closeAndRun}
                      disabled={!canDeleteAlbum}
                      destructive
                    />
                  </PageOptionsSection>
                </>
              ) : null}
            </>
          )}
        </PageOptionsDropdown>
      </BaseLayoutHeaderActions>
    </>
  );
}
