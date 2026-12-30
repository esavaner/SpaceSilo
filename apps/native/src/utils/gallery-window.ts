import { galleryItemKey, galleryTileKey } from './gallery-feed-merge';
import type { GalleryTimeline } from './gallery-timeline';

// Extra rows mounted above and below the viewport so fast flings don't reveal empty rows.
const OVERSCAN_ROWS = 4;

export function getGalleryRowWindow(
  itemCount: number,
  columnCount: number,
  rowHeight: number,
  gridTop: number,
  offsetY: number,
  viewportHeight: number,
  overscan = OVERSCAN_ROWS
) {
  const rowCount = Math.ceil(itemCount / columnCount);
  if (rowHeight <= 0 || viewportHeight <= 0) {
    return { start: 0, end: 0, height: rowCount * rowHeight };
  }

  const start = Math.min(rowCount, Math.max(0, Math.floor((offsetY - gridTop) / rowHeight) - overscan));
  const end = Math.max(
    start,
    Math.min(rowCount, Math.max(0, Math.ceil((offsetY + viewportHeight - gridTop) / rowHeight) + overscan))
  );
  return { start, end, height: rowCount * rowHeight };
}

type GalleryGroupLayout = { y?: number; gridY: number; width: number };

type AnchorTile = { id: string; serverId: string; type: string; deviceId?: string };
export type GalleryLayout = {
  timeline?: GalleryTimeline;
  groups: { key: string; items: AnchorTile[] }[];
  layouts: Record<string, GalleryGroupLayout>;
  origin: number | null;
  columns: number;
};

// Find the first row after a sorted prefix without visiting every earlier date or photo.
export function partitionPoint<T>(rows: T[], before: (row: T) => boolean) {
  let low = 0;
  let high = rows.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (before(rows[mid])) low = mid + 1;
    else high = mid;
  }
  return low;
}

// Find the date that owns this pixel, including its heading and following gap.
export function galleryGroupAt(
  { groups, layouts, origin }: Pick<GalleryLayout, 'groups' | 'layouts' | 'origin'>,
  offset: number
) {
  const end = partitionPoint(groups, ({ key }) => (layouts[key]?.y ?? 0) + (origin ?? 0) <= offset);
  return Math.max(0, end - 1);
}

export function galleryPositionAt(layout: GalleryLayout, offset: number) {
  const index = galleryGroupAt(layout, offset);
  const group = layout.groups[index];
  if (!group || layout.origin === null || !group.items.length) return;
  const { y = 0, gridY, width } = layout.layouts[group.key];
  if (!width) return;
  const within = offset - layout.origin - y;
  const row = Math.max(0, Math.floor((within - gridY) / (width / layout.columns)));
  const tile = Math.min(group.items.length - 1, row * layout.columns);
  const next = layout.groups[index + 1];
  const untilNext = next ? (layout.layouts[next.key].y ?? 0) - y - within : Infinity;
  return { index, tile, sticky: within > 0 && gridY > 0, push: Math.min(0, untilNext - gridY) };
}

// The heading sticks to the top, but the date bubble follows the thumb.
// A sparse final month may never reach the top of the viewport.
export function galleryDatePosition(layout: GalleryLayout, offset: number, content: number, viewport: number) {
  const range = content - viewport;
  const progress = range > 0 ? Math.min(1, Math.max(0, offset / range)) : 0;
  return galleryPositionAt(layout, offset + progress * viewport);
}

export function galleryDragOffset(start: number, translation: number, track: number, max: number) {
  'worklet';
  return track > 0 && max > 0 ? Math.min(max, Math.max(0, start + (translation * max) / track)) : 0;
}

const deviceId = (tile: Omit<AnchorTile, 'serverId'>) => (tile.type === 'device-photo' ? tile.id : tile.deviceId);

// The grid sets its own height. Reflow all dates in the same commit as the rows,
// instead of combining the new rows with the previous native group positions.
export function layoutGalleryGroups(
  groups: { key: string; label: string; items: AnchorTile[] }[],
  width: number,
  columns: number,
  headings: Record<string, number>,
  gap: number
) {
  const layouts: GalleryLayout['layouts'] = {};
  const defaultHeading = Object.values(headings)[0] ?? 0;
  let y = 0;
  for (const { key, label, items } of groups) {
    const gridY = label ? (headings[key] ?? defaultHeading) : 0;
    layouts[key] = { y, gridY, width };
    y += gridY + Math.ceil(items.length / columns) * (width / columns) + gap;
  }
  return { layouts, height: Math.max(0, y - gap) };
}

export function getGalleryAnchor(before: GalleryLayout, offset: number) {
  if (before.origin === null || offset <= before.origin) return;
  for (let i = galleryGroupAt(before, offset); i < before.groups.length; i++) {
    const group = before.groups[i];
    const layout = before.layouts[group.key];
    if (layout?.y === undefined || !layout.width) continue;
    const height = layout.width / before.columns;
    const top = before.origin + layout.y + layout.gridY;
    const row = Math.max(0, Math.floor((offset - top) / height));
    if (row * before.columns >= group.items.length) continue;
    return {
      withinRow: offset - (top + row * height),
      tiles: group.items.slice(row * before.columns, (row + 1) * before.columns),
    };
  }
}

export function galleryTileLocation({ groups, timeline }: GalleryLayout, tile: AnchorTile) {
  if (timeline) {
    const index = timeline.index.get(galleryTileKey(tile)) ?? timeline.index.get(galleryItemKey(tile));
    if (index === undefined) return;
    const group = partitionPoint(timeline.groups, (group) => group.start <= index) - 1;
    return { group, index: index - timeline.groups[group].start };
  }
  const local = deviceId(tile);
  for (const [group, next] of groups.entries()) {
    const index = next.items.findIndex(
      (item) =>
        (tile.type === item.type && tile.serverId === item.serverId && tile.id === item.id) ||
        (local !== undefined && local === deviceId(item))
    );
    if (index >= 0) return { group, index };
  }
}

export function getGalleryTilePosition(layout: GalleryLayout, tile: AnchorTile) {
  if (layout.origin === null) return;
  const at = galleryTileLocation(layout, tile);
  if (!at) return;
  const measured = layout.layouts[layout.groups[at.group].key];
  if (measured?.y === undefined || !measured.width) return;
  const height = measured.width / layout.columns;
  const top = layout.origin + measured.y + measured.gridY + Math.floor(at.index / layout.columns) * height;
  return { top, height };
}

export function getAnchoredGalleryOffset(
  before: GalleryLayout,
  after: GalleryLayout,
  offset: number,
  anchor = getGalleryAnchor(before, offset)
) {
  if (!anchor || after.origin === null) return offset;
  for (const tile of anchor.tiles) {
    const position = getGalleryTilePosition(after, tile);
    if (position) return Math.max(0, position.top + anchor.withinRow);
  }
  // The old row may have disappeared entirely, e.g. after changing accounts.
  return undefined;
}

export function getVisibleDeviceIds(
  groups: { key: string; items: { type: string; id: string; deviceId?: string }[] }[],
  layouts: Record<string, GalleryGroupLayout>,
  columns: number,
  origin: number | null,
  { offsetY, viewportHeight }: { offsetY: number; viewportHeight: number }
) {
  const ids: string[] = [];
  if (origin === null || columns <= 0) return ids;
  for (const { key, items } of groups) {
    const layout = layouts[key];
    if (layout?.y === undefined || !layout.width) continue;
    const top = origin + layout.y + layout.gridY;
    const { start, end } = getGalleryRowWindow(
      items.length,
      columns,
      layout.width / columns,
      top,
      offsetY,
      viewportHeight,
      0
    );
    for (const item of items.slice(start * columns, end * columns)) {
      const id = deviceId(item);
      if (id) ids.push(id);
    }
  }
  return ids;
}
