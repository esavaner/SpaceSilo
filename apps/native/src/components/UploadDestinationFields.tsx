import { ErrorMessage } from '@repo/shared/native';
import { useTranslation } from 'react-i18next';
import { albumTree, GalleryAlbumTreePicker } from '@/components/gallery/GalleryAlbumTreePicker';
import { ServerErrors } from '@/components/ServerErrors';
import { ShelfDestinationFields, ShelfDestinationStatus } from './ShelfDestinationFields';
import type { useUploadDestination } from '@/hooks/useUploadDestination';

type UploadDestinationFieldsProps = {
  destination: ReturnType<typeof useUploadDestination>;
  shelfRequired: string;
  submitted: boolean;
  disabled?: boolean;
};

export const UploadDestinationFields = ({
  destination,
  shelfRequired,
  submitted,
  disabled,
}: UploadDestinationFieldsProps) => {
  const { t } = useTranslation();
  const { deviceMedia, includeAlbums, showShelfSelect } = destination;
  return (
    <>
      <ServerErrors errors={destination.shelfErrors} />
      <ShelfDestinationFields destination={destination} showShelfSelect={showShelfSelect} disabled={disabled} />

      {destination.targetShelf && includeAlbums ? (
        <GalleryAlbumTreePicker
          disabled={disabled}
          tree={albumTree(destination.albums)}
          label={t('album')}
          value={destination.requestedAlbumId}
          onValueChange={destination.setRequestedAlbumId}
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
        <ErrorMessage>{t(deviceMedia ? 'phone.upload.loadFailed' : 'gallery.upload.loadFailed')}</ErrorMessage>
      ) : null}
    </>
  );
};
