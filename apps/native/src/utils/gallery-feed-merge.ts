import {
  compareNewest,
  type DatedItem,
  type GalleryImagePageResponse,
  type GalleryImageResponse,
} from '@repo/shared/common';
import type { QueryClient, QueryKey } from '@tanstack/react-query';

export type GalleryFeedSource<T extends DatedItem> = {
  hasMore: boolean;
  id: string;
  items: T[];
  pending: boolean;
  showAllLoaded?: boolean;
};

// Server cursors use descending IDs to break ties. Camera Roll cursors do
// not. A stable sort preserves their provider order for equal timestamps.
const compareMixedItems = <T extends DatedItem & { serverId: string }>(a: T, b: T) => {
  const localA = a.serverId === 'device';
  const localB = b.serverId === 'device';
  if (!localA && !localB) return compareNewest(a, b);
  return (
    +new Date(b.capturedAt ?? b.createdAt) - +new Date(a.capturedAt ?? a.createdAt) || Number(localA) - Number(localB)
  );
};

const sameFields = (a: Record<string, unknown>, b: Record<string, unknown>) => {
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => Object.prototype.hasOwnProperty.call(b, key) && Object.is(a[key], b[key]))
  );
};

// Server items and auth headers are rebuilt on every badge update. Compare all
// their fields so a new credential, thumbnail or pair still reaches the tile.
type TileProps = { item: { type: string; headers?: Record<string, string> } };
export function sameGalleryTileProps<T extends TileProps>(before: T, after: T) {
  const { item: left, ...previous } = before;
  const { item: right, ...next } = after;
  if (!sameFields(previous, next)) return false;
  if (left === right) return true;
  if (left.type === 'device-photo' || right.type === 'device-photo') return false;
  const { headers: oldHeaders, ...a } = left;
  const { headers: newHeaders, ...b } = right;
  return sameFields(a, b) && sameFields(oldHeaders ?? {}, newHeaders ?? {});
}

export function groupGalleryItems<T extends DatedItem>(
  items: T[],
  formatGroup?: (date: Date) => { key: string; label: string }
) {
  if (!formatGroup) return [{ key: 'all', label: '', items }];

  type Group = { key: string; label: string; items: T[] };
  const groups = new Map<string, Group>();
  // A badge update rebuilds the mixed feed. Format each local day only once per pass.
  const days = new Map<string, Group>();
  for (const item of items) {
    const date = new Date(item.capturedAt ?? item.createdAt);
    const day = date.toDateString();
    let group = days.get(day);
    if (!group) {
      const { key, label } = formatGroup(date);
      group = groups.get(key) ?? { key, label, items: [] };
      groups.set(key, group);
      days.set(day, group);
    }
    group.items.push(item);
  }
  return [...groups.values()];
}

export function galleryThumbnailUri(item: GalleryImageResponse & { baseUrl: string }) {
  return !item.thumbnailPending && item.thumbnailPath && item.displayable !== false
    ? `${item.baseUrl}${item.thumbnailPath}`
    : null;
}

export async function refreshPendingThumbnails(
  client: QueryClient,
  key: QueryKey,
  isCurrent: () => boolean,
  load: (itemIds: string[]) => Promise<GalleryImagePageResponse>
) {
  const page = client.getQueryData<GalleryImagePageResponse>(key);
  const itemIds = page?.items.filter((item) => item.thumbnailPending).map((item) => item.id);
  if (!page || !itemIds?.length || !isCurrent()) return;
  const result = await load(itemIds).catch(() => null);
  if (!result || !isCurrent() || client.getQueryData(key) !== page) return;
  const updated = updateGalleryThumbnails(page, result.items);
  if (updated !== page) client.setQueryData(key, updated);
}

// Keep pagination, ordering and non-thumbnail fields from the current page.
export function updateGalleryThumbnails(page: GalleryImagePageResponse, refreshed: GalleryImageResponse[]) {
  const byId = new Map(refreshed.map((item) => [item.id, item]));
  const items = page.items.map((item) => {
    const next = byId.get(item.id);
    if (!item.thumbnailPending || next?.thumbnailPending) {
      return item;
    }
    if (!next || next.type !== item.type || next.groupId !== item.groupId) return { ...item, thumbnailPending: false };
    return {
      ...item,
      thumbnailPending: false,
      thumbnailPath: next.thumbnailPath,
      thumbnailVersion: next.thumbnailVersion,
      thumbHash: next.thumbHash,
      displayable: next.displayable,
      duration: next.duration,
    };
  });
  return items.some((item, index) => item !== page.items[index]) ? { ...page, items } : page;
}

// A selection or open viewer can predate the match. Both keys must reach the same photo.
export function indexGalleryPhotos(photos: { id: string; serverId: string; deviceId?: string }[]) {
  const index = new Map<string, number>();
  photos.forEach((photo, position) => {
    index.set(`${photo.serverId}:${photo.id}`, position);
    if (photo.deviceId) index.set(`device:${photo.deviceId}`, position);
  });
  return index;
}

export const mergeGalleryFeedSources = <T extends DatedItem & { serverId: string }>(
  sources: Array<GalleryFeedSource<T>>,
  pairedServerCount = 0
) => {
  const device = sources.find((source) => source.id === 'device');
  if (sources.some((source) => source.pending)) {
    // The local page is useful before either the network or local pair checks finish.
    return {
      hasMore: sources.some((source) => source.hasMore),
      items: device?.items ?? [],
      nextSourceId: device?.hasMore ? device.id : undefined,
    };
  }

  const blockers = sources.filter((source) => source.hasMore && source.items.length > 0);
  const emptyBlocker = sources.find((source) => source.hasMore && source.items.length === 0);
  if (emptyBlocker) {
    return { hasMore: true, items: device?.items ?? [], nextSourceId: emptyBlocker.id };
  }
  // An entire upload can have today's server date and older local dates.
  // Let each displaced server slot admit one Camera Roll slot. Otherwise a
  // warm library can exhaust the page budget before displaying a single row.
  const boundaries = blockers.map((source) => {
    let item = source.items[source.items.length - 1];
    if (source.id === 'server' && pairedServerCount && device?.items.length) {
      const local = device.items[Math.min(device.items.length, pairedServerCount) - 1];
      if (compareMixedItems(local, item) > 0) item = local;
    }
    return { item, id: source.id };
  });
  const boundary = boundaries.sort(
    (a, b) => compareMixedItems(a.item, b.item) || Number(b.id === 'device') - Number(a.id === 'device')
  )[0];
  const watermark = boundary?.item;
  const seen = new Set<string>();
  const items = sources
    .flatMap((source) => source.items)
    .sort(compareMixedItems)
    .filter(
      (item) =>
        (device?.showAllLoaded && item.serverId === 'device') || !watermark || compareMixedItems(item, watermark) <= 0
    )
    .filter((item) => {
      const key = `${item.serverId}:${item.id}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  return {
    hasMore: sources.some((source) => source.hasMore),
    items,
    nextSourceId: boundary?.id,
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

// The server copy can cross the date boundary long before its device slot.
// Only reserve space for matches in the current Camera Roll scope.
export function mergeGalleryPairs<T extends DatedItem & { serverId: string; type: string }>(
  items: T[],
  serverId: string,
  statuses: Record<string, string>,
  mediaIds: Record<string, string | undefined>,
  merge: (server: T, device: T) => T,
  deferred?: ReadonlySet<string>
) {
  const devices = items.filter((item) => item.type === 'device-photo');
  if (!devices.length && !deferred?.size) return items;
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
    if (
      item.type === 'photo' &&
      (deviceByServerKey.has(`${item.serverId}:${item.id}`) || (item.serverId === serverId && deferred?.has(item.id)))
    )
      return [];
    if (item.type !== 'device-photo' || !duplicateDeviceIds.has(item.id)) return [item];
    const server = byDevice.get(item.id);
    return server ? [merge(server, item)] : [];
  });
}
