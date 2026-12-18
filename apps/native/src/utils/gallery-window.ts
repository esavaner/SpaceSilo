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

export type GalleryGroupLayout = { y?: number; gridY: number; width: number };

type AnchorTile = { id: string; serverId: string; type: string; deviceId?: string };
export type GalleryLayout = {
  groups: { key: string; items: AnchorTile[] }[];
  layouts: Record<string, GalleryGroupLayout>;
  origin: number | null;
  columns: number;
};

const deviceId = (tile: AnchorTile) => (tile.type === 'device-photo' ? tile.id : tile.deviceId);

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
  for (const group of before.groups) {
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

export function getGalleryTilePosition(layout: GalleryLayout, tile: AnchorTile) {
  if (layout.origin === null) return;
  const local = deviceId(tile);
  for (const next of layout.groups) {
    const index = next.items.findIndex(
      (item) =>
        (tile.type === item.type && tile.serverId === item.serverId && tile.id === item.id) ||
        (local !== undefined && local === deviceId(item))
    );
    if (index < 0) continue;
    const measured = layout.layouts[next.key];
    if (measured?.y === undefined || !measured.width) return;
    const height = measured.width / layout.columns;
    const top = layout.origin + measured.y + measured.gridY + Math.floor(index / layout.columns) * height;
    return { top, height };
  }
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
      const id = item.type === 'device-photo' ? item.id : item.deviceId;
      if (id) ids.push(id);
    }
  }
  return ids;
}
