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
import { ServerErrors } from '@/components/ServerErrors';
import { type ServerQueryError } from '@/hooks/useServerQueries';
import { Button, DropdownOption, Icon, Switch, Text, theme, useThemeColors } from '@repo/shared/native';
import { type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import styled from 'styled-components/native';

const SearchField = styled.View`
  flex: 1;
  min-width: 200px;
`;

const BreadcrumbField = styled.View`
  width: 100%;
  margin-top: ${theme.spacing[100]};
`;

type LabelledOption<T extends string> = {
  label: string;
  value: T;
};

type GalleryBrowserHeaderProps<GroupBy extends string, ViewMode extends string, PendingAction extends string> = {
  isTrashMode: boolean;
  readOnly?: boolean;
  title: string;
  breadcrumbItems: BreadcrumbItem[];
  showBreadcrumb: boolean;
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
  canUpload: boolean;
  canCreateAlbum: boolean;
  canEditAlbum: boolean;
  canDeleteAlbum: boolean;
  canRestoreAll: boolean;
  canDeleteAll: boolean;
  showAllTrashActions: boolean;
  pendingAction: PendingAction | null;
  serverCount: number;
  isUploading: boolean;
  uploadLabel: string;
  showDeviceMediaToggle?: boolean;
  showDeviceMedia?: boolean;
  onShowDeviceMediaChange?: (show: boolean) => void;
  selectionControls?: ReactNode;
  serverErrors: ServerQueryError[];
  onCreateAlbum: () => void;
  onRenameAlbum: () => void;
  onMoveAlbum: () => void;
  onDeleteAlbum: () => void;
  onUpload: () => void;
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
  const color = disabled ? colors.text.disabled : destructive ? colors.error.default : colors.text.default;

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
  readOnly = false,
  breadcrumbItems,
  showBreadcrumb,
  albumSearch,
  viewModeOptions,
  viewMode,
  onViewModeChange,
  groupByOptions,
  groupBy,
  onGroupByChange,
  groupFilter,
  canUpload,
  canCreateAlbum,
  canEditAlbum,
  canDeleteAlbum,
  canRestoreAll,
  canDeleteAll,
  showAllTrashActions,
  pendingAction,
  serverCount,
  isUploading,
  uploadLabel,
  showDeviceMediaToggle = false,
  showDeviceMedia = false,
  onShowDeviceMediaChange,
  selectionControls,
  serverErrors,
  onCreateAlbum,
  onRenameAlbum,
  onMoveAlbum,
  onDeleteAlbum,
  onUpload,
  onRestoreAll,
  onDeleteAll,
}: GalleryBrowserHeaderProps<GroupBy, ViewMode, PendingAction>) {
  const { t } = useTranslation();
  const colors = useThemeColors();
  const noServers = serverCount === 0;
  const actionPending = pendingAction !== null;

  return (
    <>
      {selectionControls ? (
        <BaseLayoutHeaderActions>{selectionControls}</BaseLayoutHeaderActions>
      ) : (
        <>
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
          {!isTrashMode ? (
            <PageOptionsDropdown groupFilter={groupFilter}>
              {({ close, closeAndRun }) => (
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
                  {showDeviceMediaToggle && !readOnly ? (
                    <>
                      <PageOptionsSeparator />
                      <PageOptionsSection>
                        <Switch
                          label={t('deviceMedia.toggle')}
                          checked={showDeviceMedia}
                          onValueChange={(show) => closeAndRun(() => onShowDeviceMediaChange?.(show))}
                        />
                      </PageOptionsSection>
                    </>
                  ) : null}

                  {breadcrumbItems.length > 0 && !readOnly ? (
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
                          icon={<Icon.Trash size={18} color={colors.error.default} aria-hidden />}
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
          ) : null}
          <BaseLayoutHeaderActions>
            {isTrashMode && !readOnly ? (
              <>
                <Button
                  variant="secondary"
                  onPress={onRestoreAll}
                  loading={pendingAction === 'restore-all'}
                  disabled={noServers || !canRestoreAll || actionPending || !showAllTrashActions}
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
                  disabled={noServers || !canDeleteAll || actionPending || !showAllTrashActions}
                >
                  <Icon.Trash
                    size={18}
                    color={noServers || !canDeleteAll || actionPending ? colors.text.disabled : colors.text.inverted}
                    aria-hidden
                  />
                  {t('gallery.actions.deleteAll')}
                </Button>
              </>
            ) : !readOnly ? (
              <>
                <Button variant="secondary" onPress={onCreateAlbum} disabled={noServers || !canCreateAlbum}>
                  <Icon.Folder
                    size={18}
                    color={noServers || !canCreateAlbum ? colors.text.disabled : colors.text.default}
                    aria-hidden
                  />
                  {breadcrumbItems.length > 0 ? t('gallery.actions.newSubalbum') : t('gallery.actions.newAlbum')}
                </Button>
                <Button onPress={onUpload} loading={isUploading} disabled={!canUpload}>
                  <Icon.Plus size={18} color={!canUpload ? colors.text.disabled : colors.text.inverted} aria-hidden />
                  {uploadLabel}
                </Button>
              </>
            ) : null}
          </BaseLayoutHeaderActions>
          {showBreadcrumb && breadcrumbItems.length > 0 ? (
            <BreadcrumbField>
              <Breadcrumb items={breadcrumbItems} />
            </BreadcrumbField>
          ) : null}
        </>
      )}
      <ServerErrors errors={serverErrors} />
    </>
  );
}
