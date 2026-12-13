import { compareNewest } from '@repo/shared/common';

type DatedGalleryItem = {
  capturedAt?: Date | string | null;
  createdAt: Date | string;
  id: string;
};

export type GalleryFeedSource<T extends DatedGalleryItem> = {
  hasMore: boolean;
  id: string;
  items: T[];
  pending: boolean;
};

export const compareGalleryItems = compareNewest;

// A selection or open viewer can predate the match. Both keys must reach the same photo.
export function indexGalleryPhotos(photos: { id: string; serverId: string; deviceId?: string }[]) {
  const index = new Map<string, number>();
  photos.forEach((photo, position) => {
    index.set(`${photo.serverId}:${photo.id}`, position);
    if (photo.deviceId) index.set(`device:${photo.deviceId}`, position);
  });
  return index;
}

export const mergeGalleryFeedSources = <T extends DatedGalleryItem & { serverId: string }>(
  sources: Array<GalleryFeedSource<T>>
) => {
  const pending = sources.some((source) => source.pending);
  if (pending) {
    return { hasMore: sources.some((source) => source.hasMore), items: [] as T[], nextSourceId: undefined };
  }

  const blockers = sources.filter((source) => source.hasMore && source.items.length > 0);
  const emptyBlocker = sources.find((source) => source.hasMore && source.items.length === 0);
  if (emptyBlocker) {
    return { hasMore: true, items: [] as T[], nextSourceId: emptyBlocker.id };
  }
  const boundaries = blockers
    .map((source) => source.items[source.items.length - 1])
    .filter((item): item is T => Boolean(item))
    .sort(compareGalleryItems);
  const watermark = boundaries[0];
  const seen = new Set<string>();
  const items = sources
    .flatMap((source) => source.items)
    .sort(compareGalleryItems)
    .filter((item) => !watermark || compareGalleryItems(item, watermark) <= 0)
    .filter((item) => {
      const key = `${item.serverId}:${item.id}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  const nextSourceId = watermark
    ? blockers.find((source) => source.items[source.items.length - 1] === watermark)?.id
    : undefined;

  return {
    hasMore: sources.some((source) => source.hasMore),
    items,
    nextSourceId,
  };
};

export const matchDeviceMediaToServerGallery = <T extends { id: string; serverId: string }>(
  serverItems: T[],
  deviceItems: Array<{ id: string }>,
  serverId: string,
  statuses: Record<string, string>,
  mediaIds: Record<string, string | undefined>
) => {
  const serverKeys = new Set(serverItems.map((item) => `${item.serverId}:${item.id}`));
  const deviceByServerKey = new Map<string, string>();
  const duplicateDeviceIds = new Set<string>();

  for (const item of deviceItems) {
    const mediaId = mediaIds[item.id];
    if (statuses[item.id] !== 'on-server' || !mediaId) continue;
    const serverKey = `${serverId}:${mediaId}`;
    if (!serverKeys.has(serverKey)) continue;
    duplicateDeviceIds.add(item.id);
    if (!deviceByServerKey.has(serverKey)) deviceByServerKey.set(serverKey, item.id);
  }

  return { deviceByServerKey, duplicateDeviceIds };
};

// Keep the device slot, date and thumbnail when the server sorts its copy elsewhere.
// Only collapse rows inside the current pagination watermark.
export function mergeGalleryPairs<T extends DatedGalleryItem & { serverId: string; type: string }>(
  items: T[],
  serverId: string,
  statuses: Record<string, string>,
  mediaIds: Record<string, string | undefined>,
  merge: (server: T, device: T) => T
) {
  const devices = items.filter((item) => item.type === 'device-photo');
  if (!devices.length) return items;
  const photos = items.filter((item) => item.type === 'photo');
  const { deviceByServerKey, duplicateDeviceIds } = matchDeviceMediaToServerGallery(
    photos,
    devices,
    serverId,
    statuses,
    mediaIds
  );
  const byDevice = new Map<string, T>();
  for (const photo of photos) {
    const id = deviceByServerKey.get(`${photo.serverId}:${photo.id}`);
    if (id) byDevice.set(id, photo);
  }
  return items.flatMap((item) => {
    if (item.type === 'photo' && deviceByServerKey.has(`${item.serverId}:${item.id}`)) return [];
    if (item.type !== 'device-photo' || !duplicateDeviceIds.has(item.id)) return [item];
    const server = byDevice.get(item.id);
    return server ? [merge(server, item)] : [];
  });
}
