import { SecondaryText } from './layout';
import { EmptyState, InputInfo, Text, theme } from '@repo/shared/native';
import { useTranslation } from 'react-i18next';
import { GalleryAlbumTreePicker } from '@/components/gallery/GalleryAlbumTreePicker';
import { ServerErrors } from '@/components/ServerErrors';
import { GroupDestinationFields } from './GroupDestinationFields';
import { useUploadDestination } from '@/hooks/useUploadDestination';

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
  submitted: boolean;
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
  submitted,
}: UploadDestinationFieldsProps) => {
  const { t } = useTranslation();
  return (
    <>
      <ServerErrors errors={destination.groupErrors} />
      <GroupDestinationFields
        destination={destination}
        groupPlaceholder={groupPlaceholder}
        showGroupSelect={showGroupSelect}
      />

      {destination.targetGroup && includeAlbums ? (
        <GalleryAlbumTreePicker
          albums={destination.albums}
          label={albumLabel}
          value={destination.requestedAlbumId || null}
          onValueChange={(albumId) => destination.setRequestedAlbumId(albumId ?? '')}
          loading={destination.isAlbumsPending}
          rootOption={{
            label: noAlbum ?? '',
            description: noAlbumDescription ?? '',
          }}
          maxHeight={albumMaxHeight}
        />
      ) : null}

      {!destination.targetGroup ? (
        destination.isGroupsLoading ? (
          <SecondaryText>{t('loading')}</SecondaryText>
        ) : submitted ? (
          <InputInfo error>{groupRequired}</InputInfo>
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
