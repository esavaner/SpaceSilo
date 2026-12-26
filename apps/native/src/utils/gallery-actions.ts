import {
  appendToGroup,
  buildAlbumPath,
  type AlbumChildDeletionAction,
  type GalleryImageResponse,
} from '@repo/shared/common';
import type { CoreApiClient } from '@/api/core.client';
import type { TFunction } from 'i18next';

const countLabel = (t: TFunction, noun: 'album' | 'photo', count?: number) =>
  count ? `${count} ${t(`count.${noun}`, { count })}` : '';

export function formatAlbumCounts(
  t: TFunction,
  { subalbumCount, photoCount }: Pick<GalleryImageResponse, 'subalbumCount' | 'photoCount'>
) {
  return [countLabel(t, 'album', subalbumCount), countLabel(t, 'photo', photoCount)].filter(Boolean).join(' / ');
}

export const formatSelectionCount = (t: TFunction, photos: number, albums = 0) => {
  const photoCount = countLabel(t, 'photo', photos);
  const albumCount = countLabel(t, 'album', albums);
  return photoCount && albumCount ? t('gallery.mixed', { photoCount, albumCount }) : photoCount || albumCount;
};

type SelectionIds = { photoIds?: string[]; albumIds?: string[] };
type GallerySelectionTask = SelectionIds & { run: () => Promise<unknown> };

async function runGallerySelectionTasks(tasks: GallerySelectionTask[], completed: SelectionIds = {}) {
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

export async function trashGallerySelection(
  client: {
    album: Pick<CoreApiClient['album'], 'findAll' | 'remove'>;
    photo: Pick<CoreApiClient['photo'], 'trashMany'>;
  },
  shelfId: string,
  albumIds: string[],
  photoIds: string[],
  childAction: AlbumChildDeletionAction
) {
  // Read the tree at confirmation. A selected album may have moved since the grid or picker loaded.
  const selected = new Set(albumIds);
  const albums =
    childAction === 'delete-recursively' && selected.size > 1 ? await client.album.findAll({ shelfId }) : [];
  const byId = new Map(albums.map((album) => [album.id, album]));
  const grouped = new Map<string, string[]>();
  for (const id of selected) {
    const root = buildAlbumPath(byId, id).find((album) => selected.has(album.id));
    appendToGroup(grouped, root?.id ?? id, id);
  }
  const tasks: GallerySelectionTask[] = [];
  for (const [id, albumIds] of grouped) {
    tasks.push({ albumIds, run: () => client.album.remove(id, { childAction }) });
  }
  if (photoIds.length) tasks.push({ photoIds, run: () => client.photo.trashMany({ photoIds }) });
  return runGallerySelectionTasks(tasks);
}
