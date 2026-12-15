import type { QueryClient } from '@tanstack/react-query';
import type { TFunction } from 'i18next';

export const formatSelectionCount = (t: TFunction, photoCount: number, albumCount: number) => {
  const photoLabel = photoCount ? t('count.photo', { count: photoCount }) : '';
  const albumLabel = albumCount ? t('count.album', { count: albumCount }) : '';

  if (photoLabel && albumLabel) {
    return t('gallery.mixed', { photoCount: photoLabel, albumCount: albumLabel });
  }

  return photoLabel || albumLabel;
};

export const invalidateGalleryQueries = (
  queryClient: QueryClient,
  albumsKey: readonly unknown[] = ['albums'],
  includeSearchAndStats = true
) => {
  queryClient.invalidateQueries({ queryKey: ['gallery'] });
  queryClient.invalidateQueries({ queryKey: albumsKey });
  if (includeSearchAndStats) {
    queryClient.invalidateQueries({ queryKey: ['album-search'] });
    // The mounted server tab does not refetch stats on its own.
    queryClient.invalidateQueries({ queryKey: ['server-gallery-stats'] });
  }
  return queryClient.invalidateQueries({ queryKey: ['trash'] });
};
