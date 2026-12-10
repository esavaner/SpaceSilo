import { EmptyState, Select, Text, theme } from '@repo/shared/native';
import { useTranslation } from 'react-i18next';
import styled from 'styled-components/native';
import { GalleryAlbumTreePicker } from '@/components/gallery/GalleryAlbumTreePicker';
import { ServerErrors } from '@/components/ServerErrors';
import { getGroupKey } from '@/hooks/useGroupList';
import { useUploadDestination } from '@/hooks/useUploadDestination';

const Description = styled(Text.S)`
  color: ${theme.colors.text.secondary};
`;

type UploadDestinationFieldsProps = {
  albumLabel?: string;
  albumLoadFailed?: string;
  albumMaxHeight?: number;
  destination: ReturnType<typeof useUploadDestination>;
  groupPlaceholder?: string;
  groupRequired: string;
  includeAlbums?: boolean;
  noAlbum?: string;
  noAlbumDescription?: string;
  showGroupSelect?: boolean;
};

export const UploadDestinationFields = ({
  albumLabel,
  albumLoadFailed,
  albumMaxHeight = 220,
  destination,
  groupPlaceholder,
  groupRequired,
  includeAlbums = false,
  noAlbum,
  noAlbumDescription,
  showGroupSelect = true,
}: UploadDestinationFieldsProps) => {
  const { t } = useTranslation();
  return (
    <>
      <ServerErrors errors={destination.groupErrors} />
      {destination.availableServers.length > 1 ? (
        <Select
          label={t('common.labels.server')}
          closeLabel={t('common.actions.close')}
          options={destination.availableServers.map((server) => ({ value: server.id, label: server.label }))}
          value={destination.selectedServerId}
          onValueChange={destination.selectServer}
        />
      ) : null}

      {showGroupSelect && destination.serverGroups.length > 0 ? (
        <Select
          label={t('common.labels.belongsTo')}
          placeholder={groupPlaceholder}
          closeLabel={t('common.actions.close')}
          options={destination.serverGroups.map((group) => ({
            value: getGroupKey(group),
            label: group.personal ? `${group.name} · ${t('common.labels.personal')}` : group.name,
          }))}
          value={destination.targetGroup ? getGroupKey(destination.targetGroup) : ''}
          onValueChange={destination.selectGroup}
        />
      ) : null}

      {destination.targetGroup && includeAlbums ? (
        <>
          <Text.Label>{albumLabel}</Text.Label>
          <GalleryAlbumTreePicker
            albums={destination.albums}
            value={destination.requestedAlbumId || null}
            onValueChange={(albumId) => destination.setRequestedAlbumId(albumId ?? '')}
            loading={destination.isAlbumsPending}
            rootOption={{
              label: noAlbum ?? '',
              description: noAlbumDescription ?? '',
            }}
            accessibilityContext={albumLabel ?? t('common.labels.belongsTo')}
            maxHeight={albumMaxHeight}
          />
        </>
      ) : null}

      {!destination.targetGroup ? (
        destination.isGroupsLoading ? (
          <Description>{t('common.status.loading')}</Description>
        ) : (
          <EmptyState description={groupRequired} />
        )
      ) : null}

      {destination.albumsError && albumLoadFailed ? (
        <Text.S color={theme.colors.error.default}>{albumLoadFailed}</Text.S>
      ) : null}
    </>
  );
};
