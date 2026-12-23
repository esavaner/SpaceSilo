import {
  compareGalleryItems,
  compareText,
  type DatedItem,
  type GalleryImagePageResponse,
  type GalleryImageResponse,
} from '@repo/shared/common';
import type { InfiniteData, QueryClient, QueryKey } from '@tanstack/react-query';

type GalleryFeedSource<T extends DatedItem> = {
  hasMore: boolean;
  id: string;
  items: T[];
  pending: boolean;
  showAllLoaded?: boolean;
  // A combined server feed can have older, already loaded rows on another server.
  boundary?: (DatedItem & { serverId: string }) | null;
};

// Server cursors use descending IDs to break ties. Camera Roll cursors do
// not. A stable sort preserves their provider order for equal timestamps.
export const compareMixedItems = (a: DatedItem & { serverId: string }, b: DatedItem & { serverId: string }) => {
  const localA = a.serverId === 'device';
  const localB = b.serverId === 'device';
  if (!localA && !localB) return compareGalleryItems(a, b);
  return (
    +new Date(b.capturedAt ?? b.createdAt) - +new Date(a.capturedAt ?? a.createdAt) || Number(localA) - Number(localB)
  );
};

// An empty page with a next cursor has no date yet. Try it first, subject
// to the same page budget as every other source.
export function newestGalleryBoundary<T extends { id: string; item: GalleryFeedSource<DatedItem>['boundary'] }>(
  candidates: T[]
): T | undefined {
  return candidates.sort((a, b) =>
    a.item && b.item
      ? compareMixedItems(a.item, b.item)
      : Number(!!a.item) - Number(!!b.item) || compareText(a.id, b.id)
  )[0];
}

const sameFields = (a: Record<string, unknown>, b: Record<string, unknown>) => {
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length && keys.every((key) => Object.hasOwn(b, key) && Object.is(a[key], b[key]))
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
  type Feed = InfiniteData<GalleryImagePageResponse> | GalleryImagePageResponse;
  const pages = (feed?: Feed) => (feed && 'pages' in feed ? feed.pages : feed ? [feed] : []);
  for (const [index, page] of pages(client.getQueryData<Feed>(key)).entries()) {
    const itemIds = [...new Set(page.items.filter((item) => item.thumbnailPending).map((item) => item.id))];
    if (!itemIds.length) continue;
    if (!isCurrent() || pages(client.getQueryData<Feed>(key))[index] !== page) return;
    const result = await load(itemIds).catch(() => null);
    if (!result || !isCurrent()) return;
    const updated = updateGalleryThumbnails(page, result.items);
    if (updated === page) continue;
    client.setQueryData<Feed>(key, (feed) => {
      if (!feed || pages(feed)[index] !== page) return;
      return 'pages' in feed ? { ...feed, pages: feed.pages.map((old, i) => (i === index ? updated : old)) } : updated;
    });
  }
}

// The poll requests every pending ID in this exact view. Drop rows no
// longer visible here without inferring a deletion from a filtered result.
export function updateGalleryThumbnails(page: GalleryImagePageResponse, refreshed: GalleryImageResponse[]) {
  const byId = new Map(refreshed.map((item) => [`${item.type}:${item.id}`, item]));
  const items = page.items.flatMap<GalleryImageResponse>((item) => {
    if (!item.thumbnailPending) return item;
    const next = byId.get(`${item.type}:${item.id}`);
    if (!next || next.type !== item.type || next.groupId !== item.groupId) return [];
    if (item.contentVersion !== next.contentVersion) return next;
    if (next.thumbnailPending) return item;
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
  return items.length !== page.items.length || items.some((item, index) => item !== page.items[index])
    ? { ...page, items }
    : page;
}

export function galleryItemKey(item: { id: string; serverId: string; type?: string }) {
  return item.type === 'album' ? `${item.serverId}:album:${item.id}` : `${item.serverId}:${item.id}`;
}

export function uniqueGalleryItems(seen = new Set<string>()) {
  return (item: Parameters<typeof galleryItemKey>[0]) => {
    const key = galleryItemKey(item);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  };
}

export function galleryTileKey(item: { id: string; serverId: string; type?: string; deviceId?: string }) {
  return item.deviceId ? `device:${item.deviceId}` : galleryItemKey(item);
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

// Do not scan years of displaced uploads to fill one screen. Once a server
// page is in flight or prefetched, let the phone fill its own window.
export function nextGalleryPage(source: string, phoneAvailable: boolean, serverBusy: boolean, serverPages: number) {
  return phoneAvailable && (serverBusy || serverPages >= 1) ? 'device' : source;
}

export const mergeGalleryFeedSources = <T extends DatedItem & { serverId: string }>(
  sources: Array<GalleryFeedSource<T>>
) => {
  const device = sources.find((source) => source.id === 'device');
  // Compare raw cursors before subtracting any pairs. An upload date may be
  // months newer than the phone date, even for an entire page of matches.
  const boundaries = sources
    .filter((source) => source.hasMore && !source.pending)
    .map((source) => ({ id: source.id, item: source.boundary === undefined ? source.items.at(-1) : source.boundary }));
  const boundary = newestGalleryBoundary(boundaries);
  const watermark = boundary?.item;
  const items = sources
    .flatMap((source) => source.items)
    .sort(compareMixedItems)
    .filter(
      (item) =>
        (device?.showAllLoaded && item.serverId === 'device') ||
        !boundary ||
        (watermark && compareMixedItems(item, watermark) <= 0)
    )
    .filter(uniqueGalleryItems());
  return {
    hasMore: sources.some((source) => source.hasMore),
    items,
    nextSourceId: boundary?.id,
  };
};

// The ledger supplies confirmed display identities. Only the current filtered
// response can supply server actions, even for photos below the paging boundary.
export function mergeGalleryPairs<T extends DatedItem & { serverId: string; type: string }>(
  items: T[],
  serverId: string,
  mediaIds: Record<string, string | undefined>,
  merge: (server: T, device: T) => T,
  deferred?: ReadonlySet<string>,
  loaded: T[] = items
) {
  const localByMedia = new Map<string, string>();
  for (const item of items) {
    if (item.type !== 'device-photo') continue;
    const id = mediaIds[item.id];
    // Two phone assets can have identical bytes. Keep both local slots.
    if (id && !localByMedia.has(id)) localByMedia.set(id, item.id);
  }
  if (!localByMedia.size && !deferred?.size) return items;
  const byDevice = new Map<string, T>();
  for (const photo of loaded) {
    if (photo.type !== 'photo' || photo.serverId !== serverId) continue;
    const id = localByMedia.get(photo.id);
    if (id) byDevice.set(id, photo);
  }
  return items.flatMap((item) => {
    if (item.type === 'photo' && item.serverId === serverId && (localByMedia.has(item.id) || deferred?.has(item.id)))
      return [];
    const server = item.type === 'device-photo' && byDevice.get(item.id);
    return server ? [merge(server, item)] : [item];
  });
}
