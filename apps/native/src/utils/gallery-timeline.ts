import { appendToGroup, compareGalleryTie, GALLERY_PAGE_SIZE, type DeviceMediaStatus } from '@repo/shared/common';
import type { CameraRollPosition, DeviceMediaItem } from '@/lib/device-media-library';
import { galleryItemKey, galleryTileKey } from './gallery-feed-merge';
import { partitionPoint } from './gallery-window';

export type ServerPosition = {
  id: string;
  type: 'photo' | 'album';
  serverId: string;
  shelfId: string;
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
  for (const row of local) {
    const item = loaded.get(row.id);
    const status = statuses[row.id];
    if (item && item.availability !== 'available') continue;
    if (status && status !== 'unchecked' && status !== 'checking') continue;
    const size = row.mainSize ?? item?.size;
    if (size) appendToGroup(sizes, size, row);
    else if (row.time) appendToGroup(dates, row.time, row);
    if (item) appendToGroup(names, item.filename.toLowerCase(), row);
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
  const start = first > 0 ? partitionPoint(pending, (row) => row.position < first) : 0;
  for (let i = start; i < pending.length; i++) {
    const row = pending[i];
    if (row.position > last) break;
    for (const { id, assetId } of candidates.get(row.id) ?? []) {
      checks.set(id, assetId);
      if (checks.size === 12) return checks;
    }
  }
  return checks;
}

// Sort and format the two indexes once. Verification updates can hide
// server copies or pair them with a phone row without moving other rows.
export function createGalleryTimeline(
  remote: ServerPosition[],
  local: CameraRollPosition[],
  target: string,
  format?: (date: Date) => { key: string; label: string }
) {
  const sorted: TimelinePosition[] = [...remote];
  for (const item of local) sorted.push({ ...item, type: 'device-photo', serverId: 'device', pairedId: undefined });
  sorted.sort((a, b) => b.time - a.time || compareGalleryTie(a, b));

  const allowed = new Set<string>();
  const keys = sorted.map(galleryItemKey);
  const headings: { key: string; label: string; start: number }[] = [];
  let dayStart = Infinity;
  for (const [i, entry] of sorted.entries()) {
    if (local.length && entry.type === 'photo' && entry.serverId === target) allowed.add(entry.id);
    if (!headings.length || (format && entry.time < dayStart)) {
      const date = new Date(entry.time);
      dayStart = date.setHours(0, 0, 0, 0);
      const heading = format?.(date) ?? { key: 'all', label: '' };
      if (heading.key !== headings.at(-1)?.key) headings.push({ ...heading, start: i });
    }
  }

  return (pairs: ReadonlyMap<string, string>, reserved?: ReadonlySet<string>) => {
    // When two originals have the same bytes, only the first owns the server row.
    const paired = new Map<string, string>();
    if (pairs.size) {
      for (const item of local) {
        const id = pairs.get(item.id);
        if (id && allowed.has(id) && !paired.has(id)) paired.set(id, item.id);
      }
    }

    const groups: { key: string; label: string; items: TimelinePosition[]; start: number }[] = [];
    const index = new Map<string, number>();
    const entries: TimelinePosition[] = [];
    const pending: { position: number; id: string }[] = [];
    for (const [g, heading] of headings.entries()) {
      const end = headings[g + 1]?.start ?? sorted.length;
      const start = entries.length;
      const items: TimelinePosition[] = [];
      for (let j = heading.start; j < end; j++) {
        let entry = sorted[j];
        const i = entries.length;
        if (entry.type === 'photo' && entry.serverId === target) {
          if (paired.has(entry.id)) continue;
          if (reserved?.has(entry.id)) {
            pending.push({ position: i, id: entry.id });
            continue;
          }
        } else if (entry.type === 'device-photo') {
          const pairedId = pairs.get(entry.id);
          if (pairedId && paired.get(pairedId) === entry.id) {
            entry = { ...entry, pairedId };
            index.set(`${target}:${pairedId}`, i);
          }
        }
        entries.push(entry);
        index.set(keys[j], i);
        items.push(entry);
      }
      // A date with only deferred or paired copies has no heading.
      if (items.length) groups.push({ ...heading, items, start });
    }
    return { entries, groups, index, target, pending };
  };
}

export type GalleryTimeline = ReturnType<ReturnType<typeof createGalleryTimeline>>;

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
    const i = timeline.index.get(galleryTileKey(photo));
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
