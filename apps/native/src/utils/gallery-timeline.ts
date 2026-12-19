import { compareText, GALLERY_PAGE_SIZE } from '@repo/shared/common';
import type { CameraRollPosition } from '@/lib/device-media-library';
import { galleryItemKey } from './gallery-feed-merge';

export type ServerPosition = {
  id: string;
  type: 'photo' | 'album';
  serverId: string;
  groupId: string;
  time: number;
};
export type TimelinePosition =
  | ServerPosition
  | (CameraRollPosition & {
      type: 'device-photo';
      serverId: 'device';
      pairedId?: string;
    });

export type GalleryDemand = {
  device: string[];
  servers: Map<string, Pick<ServerPosition, 'id' | 'type'>[][]>;
};

// Keep only sort keys here. Hydration never changes the number, order or size of rows.
export function galleryTimeline(
  remote: ServerPosition[],
  local: CameraRollPosition[],
  target: string,
  pairs: ReadonlyMap<string, string>,
  format?: (date: Date) => { key: string; label: string }
) {
  const entries: TimelinePosition[] = [];
  const paired = new Set<string>();
  const allowed = pairs.size
    ? new Set(remote.filter((row) => row.type === 'photo' && row.serverId === target).map((row) => row.id))
    : undefined;
  for (const item of local) {
    const id = pairs.get(item.id);
    const pairedId = id && allowed?.has(id) && !paired.has(id) ? id : undefined;
    if (pairedId) paired.add(pairedId);
    entries.push({ ...item, type: 'device-photo', serverId: 'device', pairedId });
  }
  for (const row of remote) {
    if (row.type !== 'photo' || row.serverId !== target || !paired.has(row.id)) entries.push(row);
  }
  entries.sort(
    (a, b) =>
      b.time - a.time ||
      (a.type === 'device-photo' || b.type === 'device-photo'
        ? Number(a.type === 'device-photo') - Number(b.type === 'device-photo')
        : compareText(b.id, a.id) ||
          Number(a.type === 'album') - Number(b.type === 'album') ||
          compareText(a.serverId, b.serverId))
  );

  const groups: { key: string; label: string; items: TimelinePosition[]; start: number }[] = [];
  const index = new Map<string, number>();
  let dayStart = Infinity;
  for (const [i, entry] of entries.entries()) {
    index.set(galleryItemKey(entry), i);
    if (entry.type === 'device-photo' && entry.pairedId) index.set(`${target}:${entry.pairedId}`, i);
    if (!groups.length || (format && entry.time < dayStart)) {
      const date = new Date(entry.time);
      dayStart = date.setHours(0, 0, 0, 0);
      const heading = format?.(date) ?? { key: 'all', label: '' };
      if (heading.key !== groups.at(-1)?.key) groups.push({ ...heading, items: [], start: i });
    }
    groups[groups.length - 1].items.push(entry);
  }
  return { entries, groups, index, target };
}

export type GalleryTimeline = ReturnType<typeof galleryTimeline>;

// Keep the viewer on a contiguous run of photos. A retained head page and
// a deep window are not adjacent, even when both are already in memory.
export function viewerWindow<T extends { id: string; serverId: string; deviceId?: string }>(
  timeline: GalleryTimeline,
  photos: T[],
  key: string
) {
  const center = timeline.index.get(key);
  if (center === undefined) return [];
  const loaded = new Map<number, T>();
  for (const photo of photos) {
    const i = timeline.index.get(photo.deviceId ? `device:${photo.deviceId}` : galleryItemKey(photo));
    if (i !== undefined) loaded.set(i, photo);
  }
  const available = (i: number) => loaded.has(i) || timeline.entries[i]?.type === 'album';
  let start = center;
  while (start && available(start - 1)) start--;
  const visible: T[] = [];
  for (let i = start; available(i); i++) {
    const photo = loaded.get(i);
    if (photo) visible.push(photo);
  }
  return visible;
}

// Align demand to blocks for cache reuse on reversals. These boundaries never
// enter the scroll calculation. Include the neighbors on both sides.
export function galleryDemand(timeline: GalleryTimeline, position: number): GalleryDemand {
  const start = Math.floor(position / GALLERY_PAGE_SIZE) * GALLERY_PAGE_SIZE;
  const device: string[] = [];
  const servers: GalleryDemand['servers'] = new Map();
  // Split before separating sources, so changing the preceding block's
  // device count never discards the next block's already loaded thumbnails.
  for (
    let first = Math.max(0, start - GALLERY_PAGE_SIZE);
    first < start + 2 * GALLERY_PAGE_SIZE;
    first += GALLERY_PAGE_SIZE
  ) {
    const seen = new Set<string>();
    for (const row of timeline.entries.slice(first, first + GALLERY_PAGE_SIZE)) {
      const local = row.type === 'device-photo';
      if (local) device.push(row.assetId);
      const id = local ? row.pairedId : row.id;
      if (!id) continue;
      const server = local ? timeline.target : row.serverId;
      const pages = servers.get(server) ?? [];
      if (!seen.has(server)) pages.push([]);
      seen.add(server);
      pages[pages.length - 1].push({ id, type: local ? 'photo' : row.type });
      servers.set(server, pages);
    }
  }
  return { device, servers };
}
