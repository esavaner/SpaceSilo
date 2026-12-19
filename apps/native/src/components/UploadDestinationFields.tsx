import { SecondaryText } from './layout';
import { EmptyState, InputInfo, Text, theme } from '@repo/shared/native';
import { useTranslation } from 'react-i18next';
import { GalleryAlbumTreePicker } from '@/components/gallery/GalleryAlbumTreePicker';
import { ServerErrors } from '@/components/ServerErrors';
import { GroupDestinationFields } from './GroupDestinationFields';
import type { useUploadDestination } from '@/hooks/useUploadDestination';

type UploadDestinationFieldsProps = {
  destination: ReturnType<typeof useUploadDestination>;
  groupRequired: string;
  submitted: boolean;
};

export const UploadDestinationFields = ({ destination, groupRequired, submitted }: UploadDestinationFieldsProps) => {
  const { t } = useTranslation();
  const { deviceMedia, includeAlbums, showGroupSelect } = destination;
  return (
    <>
      <ServerErrors errors={destination.groupErrors} />
      <GroupDestinationFields destination={destination} showGroupSelect={showGroupSelect} />

      {destination.targetGroup && includeAlbums ? (
        <GalleryAlbumTreePicker
          albums={destination.albums}
          label={t('album')}
          value={destination.requestedAlbumId || null}
          onValueChange={(albumId) => destination.setRequestedAlbumId(albumId ?? '')}
          loading={destination.isAlbumsPending}
          rootOption={{
            label: t('albums.noneSelected'),
            description: t(deviceMedia ? 'phone.upload.noAlbum' : 'gallery.upload.noAlbum'),
          }}
          maxHeight={deviceMedia ? 260 : 220}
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

      {destination.albumsError && includeAlbums ? (
        <Text.S color={theme.colors.error.default}>
          {t(deviceMedia ? 'phone.upload.loadFailed' : 'gallery.upload.loadFailed')}
        </Text.S>
      ) : null}
    </>
  );
};
