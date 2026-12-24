import type { GalleryImageResponse } from '@repo/shared/common';
import { theme } from '@repo/shared/native';
import type { ServerConnectionWithClient } from '@/providers/ServerProvider';
import type { GalleryAlbumItem, GalleryPhotoItem } from './GalleryBrowserGrid';

export const galleryColumnCount = (width: number) =>
  Math.max(3, Math.floor(width / (width > theme.breakpointNumbers.sm ? 250 : 190)));

// Read credentials once per server per render, including after a token rotation.
export function createGalleryItemResolver(servers: ServerConnectionWithClient[]) {
  const sources = new Map(
    servers.map(({ id, client, baseUrl, label }) => [
      id,
      { serverId: id, accountId: client.account?.id, baseUrl, label, headers: client.getAuthHeaders() },
    ])
  );

  return (item: GalleryImageResponse, serverId: string): GalleryPhotoItem | GalleryAlbumItem | undefined => {
    const source = sources.get(serverId);
    if (!source) return;
    const { name, imagePath, previewPath } = item;
    if (item.type === 'album') return name ? { ...item, ...source, type: 'album', name } : undefined;
    if (imagePath && previewPath) return { ...item, ...source, type: 'photo', imagePath, previewPath };
  };
}
