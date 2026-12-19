import type { GroupBy } from '@/utils/dates';
import type { GalleryViewMode } from '@repo/shared/common';
import { Icon, Switch, theme } from '@repo/shared/native';
import { Fragment } from 'react';
import { useTranslation } from 'react-i18next';
import styled from 'styled-components/native';
import { Breadcrumb, type BreadcrumbItem } from '../breadcrumb';
import {
  MenuAction,
  OptionSection,
  PageOptionsDropdown,
  PageOptionsSection,
  PageOptionsSeparator,
  type LabelledOption,
  type PageOptionsGroupFilter,
} from '../dropdowns/PageOptions.dropdown';

type GalleryOptionsProps = {
  viewMode: GalleryViewMode;
  onViewModeChange: (value: GalleryViewMode) => void;
  groupBy: GroupBy;
  onGroupByChange: (value: GroupBy) => void;
  groupFilter: PageOptionsGroupFilter;
  showDeviceMediaToggle: boolean;
  showDeviceMedia: boolean;
  onShowDeviceMediaChange: (show: boolean) => void;
};

export function GalleryOptions({
  viewMode,
  onViewModeChange,
  groupBy,
  onGroupByChange,
  groupFilter,
  showDeviceMediaToggle,
  showDeviceMedia,
  onShowDeviceMediaChange,
}: GalleryOptionsProps) {
  const { t } = useTranslation();
  const groupByOptions: LabelledOption<GroupBy>[] = [
    { label: t('gallery.groupBy.day'), value: 'day' },
    { label: t('gallery.groupBy.week'), value: 'week' },
    { label: t('gallery.groupBy.month'), value: 'month' },
    { label: t('gallery.groupBy.year'), value: 'year' },
    { label: t('gallery.groupBy.none'), value: 'none' },
  ];
  const galleryViewModeOptions: LabelledOption<GalleryViewMode>[] = [
    { label: t('gallery.view.all'), value: 'photos-and-albums' },
    { label: t('gallery.view.photos'), value: 'photos-only' },
    { label: t('gallery.view.albums'), value: 'albums-only' },
    { label: t('gallery.view.loose'), value: 'photos-not-in-albums-only' },
  ];
  return (
    <PageOptionsDropdown
      label={t('nav.viewOptions')}
      active={viewMode !== 'photos-and-albums'}
      groupFilter={groupFilter}
    >
      {({ close, closeAndRun }) => (
        <>
          <OptionSection
            label={t('gallery.view.title')}
            options={galleryViewModeOptions}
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
          {showDeviceMediaToggle && (
            <Fragment key="camera-roll">
              <PageOptionsSeparator />
              <PageOptionsSection>
                <Switch
                  label={t('phone.toggle')}
                  checked={showDeviceMedia}
                  onValueChange={(show) => closeAndRun(() => onShowDeviceMediaChange(show))}
                />
              </PageOptionsSection>
            </Fragment>
          )}
        </>
      )}
    </PageOptionsDropdown>
  );
}

const Trail = styled.View`
  flex-direction: row;
  align-items: center;
  justify-content: space-between;
  padding: 0 ${theme.spacing[300]} ${theme.spacing[50]};
  gap: ${theme.spacing[200]};
`;

export function AlbumTrail({
  items,
  canEdit,
  onRename,
  onMove,
  onDelete,
}: {
  items: BreadcrumbItem[];
  canEdit: boolean;
  onRename: () => void;
  onMove: () => void;
  onDelete: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Trail>
      <Breadcrumb items={items} />
      {canEdit && (
        <PageOptionsDropdown kind="overflow" label={t('albums.actions')}>
          {({ closeAndRun }) => (
            <>
              <MenuAction icon={Icon.Pencil} label={t('albums.rename')} onPress={() => closeAndRun(onRename)} />
              <MenuAction icon={Icon.FolderInput} label={t('albums.move')} onPress={() => closeAndRun(onMove)} />
              <MenuAction
                icon={Icon.Trash}
                destructive
                label={t('albums.delete')}
                onPress={() => closeAndRun(onDelete)}
              />
            </>
          )}
        </PageOptionsDropdown>
      )}
    </Trail>
  );
}
