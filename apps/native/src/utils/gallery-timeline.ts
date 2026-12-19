import { compareText, GALLERY_PAGE_SIZE, type DeviceMediaStatus } from '@repo/shared/common';
import type { CameraRollPosition, DeviceMediaItem } from '@/lib/device-media-library';
import { galleryItemKey } from './gallery-feed-merge';

export type ServerPosition = {
  id: string;
  type: 'photo' | 'album';
  serverId: string;
  groupId: string;
  time: number;
  mainSize?: number;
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
  checks: string[];
  servers: Map<string, Pick<ServerPosition, 'id' | 'type'>[][]>;
};

export function cameraRollPositions(items: DeviceMediaItem[]): CameraRollPosition[] {
  return items.map((item) => ({
    id: item.id,
    assetId: item.platformAssetId,
    time: item.creationTime ?? item.modificationTime ?? 0,
    mainSize: item.size ?? undefined,
  }));
}

// Different sizes rule out a match even after a rename or date edit. Equal
// sizes only schedule verification. Never turn a hint into a pair or a badge.
export function galleryCandidates(
  local: CameraRollPosition[],
  items: DeviceMediaItem[],
  statuses: Record<string, DeviceMediaStatus>
) {
  const loaded = new Map(items.map((item) => [item.id, item]));
  const sizes = new Map<number, CameraRollPosition[]>();
  const names = new Map<string, CameraRollPosition[]>();
  const dates = new Map<number, CameraRollPosition[]>();
  const add = <K>(map: Map<K, CameraRollPosition[]>, key: K, row: CameraRollPosition) => {
    const group = map.get(key);
    if (group) group.push(row);
    else map.set(key, [row]);
  };
  for (const row of local) {
    const item = loaded.get(row.id);
    const status = statuses[row.id];
    if (item && item.availability !== 'available') continue;
    if (status && status !== 'unchecked' && status !== 'checking') continue;
    const size = row.mainSize ?? item?.size;
    if (size) add(sizes, size, row);
    else if (row.time) add(dates, row.time, row);
    if (item) add(names, item.filename.toLowerCase(), row);
  }
  return (size: number | undefined, time: number, name?: string) => {
    if (size && sizes.has(size)) return sizes.get(size)!;
    if (dates.has(time)) return dates.get(time)!;
    return name ? names.get(name.toLowerCase())?.filter((row) => !size || !row.mainSize) : undefined;
  };
}

// A hidden server row still needs a decision when its date enters the viewport,
// even if the local candidate is years away. Don't hash the whole prefetch window.
export function galleryChecks(
  candidates: ReadonlyMap<string, CameraRollPosition[]>,
  timeline?: GalleryTimeline,
  first = 0,
  last = first
) {
  const checks = new Map<string, string>();
  const pending = timeline?.pending ?? Array.from(candidates.keys(), (id) => ({ id, position: 0 }));
  for (const row of pending) {
    if (row.position < first) continue;
    if (row.position > last) break;
    for (const { id, assetId } of candidates.get(row.id) ?? []) {
      checks.set(id, assetId);
      if (checks.size === 12) return checks;
    }
  }
  return checks;
}

// Deferred server rows contribute neither a placeholder nor a date heading.
export function galleryTimeline(
  remote: ServerPosition[],
  local: CameraRollPosition[],
  target: string,
  pairs: ReadonlyMap<string, string>,
  format?: (date: Date) => { key: string; label: string },
  reserved?: ReadonlySet<string>
) {
  const sorted: TimelinePosition[] = [];
  const paired = new Set<string>();
  const allowed = pairs.size
    ? new Set(remote.filter((row) => row.type === 'photo' && row.serverId === target).map((row) => row.id))
    : undefined;
  for (const item of local) {
    const id = pairs.get(item.id);
    const pairedId = id && allowed?.has(id) && !paired.has(id) ? id : undefined;
    if (pairedId) paired.add(pairedId);
    sorted.push({ ...item, type: 'device-photo', serverId: 'device', pairedId });
  }
  for (const row of remote) {
    if (row.type !== 'photo' || row.serverId !== target || !paired.has(row.id)) sorted.push(row);
  }
  sorted.sort(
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
  const entries: TimelinePosition[] = [];
  const pending: { position: number; id: string }[] = [];
  let dayStart = Infinity;
  for (const entry of sorted) {
    const i = entries.length;
    if (entry.type === 'photo' && entry.serverId === target && reserved?.has(entry.id)) {
      pending.push({ position: i, id: entry.id });
      continue;
    }
    entries.push(entry);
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
  return { entries, groups, index, target, pending };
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
export function galleryDemand(
  timeline: GalleryTimeline,
  position: number,
  checks = new Map<string, string>()
): GalleryDemand {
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
  return { device: [...new Set([...device, ...checks.values()])], checks: [...checks.keys()], servers };
}
