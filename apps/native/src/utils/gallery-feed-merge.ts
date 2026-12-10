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

const getItemDate = (item: DatedGalleryItem) => +new Date(item.capturedAt ?? item.createdAt);

export const compareGalleryItems = (left: DatedGalleryItem, right: DatedGalleryItem) =>
  getItemDate(right) - getItemDate(left) || right.id.localeCompare(left.id);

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
    if (!['checking', 'on-server'].includes(statuses[item.id]) || !mediaId) continue;
    const serverKey = `${serverId}:${mediaId}`;
    if (!serverKeys.has(serverKey)) continue;
    duplicateDeviceIds.add(item.id);
    if (!deviceByServerKey.has(serverKey)) deviceByServerKey.set(serverKey, item.id);
  }

  return { deviceByServerKey, duplicateDeviceIds };
};
