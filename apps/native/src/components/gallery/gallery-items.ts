import type { GalleryImageResponse } from '@repo/shared/common';
import { theme } from '@repo/shared/native';
import type { ServerConnectionWithClient } from '@/providers/ServerProvider';
import type { GalleryAlbumItem, GalleryPhotoItem } from './GalleryBrowserGrid';

export const galleryColumnCount = (width: number) =>
  Math.max(3, Math.floor(width / (width > theme.breakpointNumbers.md ? 250 : 190)));

export const hydrateGalleryItem = (
  item: GalleryImageResponse,
  server: ServerConnectionWithClient
): (GalleryPhotoItem | GalleryAlbumItem)[] => {
  const base = {
    ...item,
    serverId: server.id,
    accountId: server.client.account?.id,
    baseUrl: server.baseUrl,
    label: server.label,
    headers: server.client.getAuthHeaders(),
  };

  if (item.type === 'album') {
    return item.name ? [{ ...base, type: 'album', name: item.name }] : [];
  }

  return item.imagePath && item.previewPath
    ? [
        {
          ...base,
          type: 'photo',
          imagePath: item.imagePath,
          previewPath: item.previewPath,
        },
      ]
    : [];
};
