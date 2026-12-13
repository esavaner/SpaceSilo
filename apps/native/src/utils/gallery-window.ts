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
