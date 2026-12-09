// Extra rows mounted above and below the viewport so fast flings don't reveal empty rows.
const OVERSCAN_ROWS = 4;

export function getGalleryRowWindow(
  itemCount: number,
  columnCount: number,
  rowHeight: number,
  gridTop: number,
  offsetY: number,
  viewportHeight: number
) {
  const rowCount = Math.ceil(itemCount / columnCount);
  if (rowHeight <= 0 || viewportHeight <= 0) {
    return { start: 0, end: 0, height: rowCount * rowHeight };
  }

  const start = Math.min(rowCount, Math.max(0, Math.floor((offsetY - gridTop) / rowHeight) - OVERSCAN_ROWS));
  const end = Math.max(
    start,
    Math.min(rowCount, Math.max(0, Math.ceil((offsetY + viewportHeight - gridTop) / rowHeight) + OVERSCAN_ROWS))
  );
  return { start, end, height: rowCount * rowHeight };
}
