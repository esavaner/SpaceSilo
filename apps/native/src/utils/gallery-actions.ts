import type { GalleryImageResponse } from '@repo/shared/common';
import type { CoreApiClient } from '@/api/core.client';
import type { QueryClient } from '@tanstack/react-query';
import type { TFunction } from 'i18next';

export function formatAlbumCounts(
  t: TFunction,
  { subalbumCount, photoCount }: Pick<GalleryImageResponse, 'subalbumCount' | 'photoCount'>
) {
  return [
    subalbumCount && t('count.album', { count: subalbumCount }),
    photoCount && t('count.photo', { count: photoCount }),
  ]
    .filter(Boolean)
    .join(' / ');
}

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

type SelectionIds = { photoIds?: string[]; albumIds?: string[] };
export type GallerySelectionTask = SelectionIds & { run: () => Promise<unknown> };

export async function runGallerySelectionTasks(tasks: GallerySelectionTask[], completed: SelectionIds = {}) {
  const saved = { photos: new Set(completed.photoIds), albums: new Set(completed.albumIds) };
  const failed = { photos: new Set<string>(), albums: new Set<string>() };
  const errors: unknown[] = [];
  const settled = await Promise.allSettled(tasks.map(async (task) => task.run()));

  settled.forEach((result, index) => {
    const outcome = result.status === 'fulfilled' ? saved : failed;
    tasks[index].photoIds?.forEach((id) => outcome.photos.add(id));
    tasks[index].albumIds?.forEach((id) => outcome.albums.add(id));
    if (result.status === 'rejected') errors.push(result.reason);
  });

  return {
    completedPhotoIds: [...saved.photos],
    completedAlbumIds: [...saved.albums],
    failedPhotos: failed.photos.size,
    failedAlbums: failed.albums.size,
    errors,
  };
}

export type GallerySelectionActionResult = Awaited<ReturnType<typeof runGallerySelectionTasks>>;

export function placeInAlbum(
  client: Pick<CoreApiClient['album'], 'addPhotos' | 'update'>,
  albumId: string,
  albums: { id: string; parentAlbumId?: string | null }[],
  photoIds: string[],
  mode: 'create' | 'add'
) {
  const tasks: GallerySelectionTask[] = [];
  // Creating an album already places the photos. Only its subalbums need a second request.
  if (mode === 'add' && photoIds.length) {
    tasks.push({ photoIds, run: () => client.addPhotos(albumId, { photoIds }) });
  }
  const albumIds = [];
  for (const album of albums) {
    if (album.parentAlbumId === albumId) albumIds.push(album.id);
    else tasks.push({ albumIds: [album.id], run: () => client.update(album.id, { parentId: albumId }) });
  }
  return runGallerySelectionTasks(tasks, { albumIds, photoIds: mode === 'create' ? photoIds : [] });
}
