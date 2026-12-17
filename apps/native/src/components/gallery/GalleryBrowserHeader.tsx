import { SearchField } from '../layout';
import { Breadcrumb, type BreadcrumbItem } from '@/components/breadcrumb';
import {
  PageOptionsDropdown,
  OptionSection,
  type LabelledOption,
  type PageOptionsGroupFilter,
  PageOptionsLabel,
  PageOptionsSection,
  PageOptionsSeparator,
} from '@/components/dropdowns/PageOptions.dropdown';
import { Search } from '@/components/search';
import { BaseLayoutHeaderActions } from '@/components/base-layout';
import { ServerErrors } from '@/components/ServerErrors';
import { UploadDetailsModal } from '@/components/modals/UploadDetails.modal';
import { type ServerQueryError } from '@/hooks/useServerQueries';
import { Button, DropdownOption, Icon, Switch, Text, theme, useModal, useThemeColors } from '@repo/shared/native';
import { type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import styled from 'styled-components/native';

const BreadcrumbField = styled.View`
  width: 100%;
  margin-top: ${theme.spacing[100]};
`;

type GalleryBrowserHeaderProps<GroupBy extends string, ViewMode extends string> = {
  refreshButton: ReactNode;
  readOnly?: boolean;
  title: string;
  breadcrumbItems: BreadcrumbItem[];
  showBreadcrumb: boolean;
  albumSearch?: {
    value: string;
    options: ReactNode[];
    errors: ServerQueryError[];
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
};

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
  const color = disabled ? colors.text.disabled : destructive ? colors.error.default : undefined;

  return (
    <DropdownOption disabled={disabled} onPress={() => close(onPress)}>
      {icon}
      <Text.S color={color}>{label}</Text.S>
    </DropdownOption>
  );
}

export function GalleryBrowserHeader<GroupBy extends string, ViewMode extends string>({
  refreshButton,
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
}: GalleryBrowserHeaderProps<GroupBy, ViewMode>) {
  const { t } = useTranslation();
  const colors = useThemeColors();
  const noServers = serverCount === 0;
  const { openModal } = useModal();

  return (
    <>
      {selectionControls ? (
        <BaseLayoutHeaderActions>
          {refreshButton}
          {selectionControls}
        </BaseLayoutHeaderActions>
      ) : (
        <>
          {albumSearch ? (
            <SearchField>
              <Search
                options={albumSearch.options}
                errors={albumSearch.errors}
                value={albumSearch.value}
                onChangeText={albumSearch.onChangeText}
                placeholder={albumSearch.placeholder}
              />
            </SearchField>
          ) : null}
          <PageOptionsDropdown groupFilter={groupFilter}>
            {({ close, closeAndRun }) => (
              <>
                {!readOnly && (
                  <DropdownOption onPress={() => closeAndRun(() => openModal(<UploadDetailsModal />))}>
                    <Text.S>{t('uploads.queue')}</Text.S>
                  </DropdownOption>
                )}
                <OptionSection
                  label={t('gallery.view.title')}
                  options={viewModeOptions}
                  value={viewMode}
                  onChange={onViewModeChange}
                  close={close}
                />
                <PageOptionsSeparator />
                <OptionSection
                  label={t('gallery.groupBy.title')}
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
                        label={t('phone.toggle')}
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
                      <PageOptionsLabel>{t('albums.actions')}</PageOptionsLabel>
                      <ActionOption
                        label={t('albums.rename')}
                        icon={<Icon.Pencil size={18} aria-hidden />}
                        onPress={onRenameAlbum}
                        close={closeAndRun}
                        disabled={!canEditAlbum}
                      />
                      <ActionOption
                        label={t('albums.move')}
                        icon={<Icon.FolderInput size={18} aria-hidden />}
                        onPress={onMoveAlbum}
                        close={closeAndRun}
                        disabled={!canEditAlbum}
                      />
                      <ActionOption
                        label={t('albums.delete')}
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
          <BaseLayoutHeaderActions>
            {refreshButton}
            {!readOnly ? (
              <>
                <Button variant="secondary" onPress={onCreateAlbum} disabled={noServers || !canCreateAlbum}>
                  <Icon.Folder size={18} aria-hidden />
                  {breadcrumbItems.length > 0 ? t('albums.newSub') : t('albums.new')}
                </Button>
                <Button onPress={onUpload} loading={isUploading} disabled={!canUpload}>
                  <Icon.Plus size={18} aria-hidden />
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
      <ServerErrors disconnected="visible" errors={serverErrors} />
    </>
  );
}
