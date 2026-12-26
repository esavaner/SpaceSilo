import { Text, theme } from '@repo/shared/native';
import { useTranslation } from 'react-i18next';
import { GalleryAlbumTreePicker } from '@/components/gallery/GalleryAlbumTreePicker';
import { ServerErrors } from '@/components/ServerErrors';
import { ShelfDestinationFields, ShelfDestinationStatus } from './ShelfDestinationFields';
import type { useUploadDestination } from '@/hooks/useUploadDestination';

type UploadDestinationFieldsProps = {
  destination: ReturnType<typeof useUploadDestination>;
  shelfRequired: string;
  submitted: boolean;
};

export const UploadDestinationFields = ({ destination, shelfRequired, submitted }: UploadDestinationFieldsProps) => {
  const { t } = useTranslation();
  const { deviceMedia, includeAlbums, showShelfSelect } = destination;
  return (
    <>
      <ServerErrors errors={destination.shelfErrors} />
      <ShelfDestinationFields destination={destination} showShelfSelect={showShelfSelect} />

      {destination.targetShelf && includeAlbums ? (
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

      <ShelfDestinationStatus destination={destination} submitted={submitted} shelfRequired={shelfRequired} />

      {destination.albumsError && includeAlbums ? (
        <Text.S color={theme.colors.error.default}>
          {t(deviceMedia ? 'phone.upload.loadFailed' : 'gallery.upload.loadFailed')}
        </Text.S>
      ) : null}
    </>
  );
};
