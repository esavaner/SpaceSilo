import { createRef } from 'react';
import type { FlatList, ViewInstance } from 'react-native';
import { getFileKey, type FileFolder, type FileListItem, type useFileList } from './useFileList';
import type { FileSearchItem } from './useFileSearch';
import { canEditGroup } from './useGroupList';
import { moveProblem, transferSource, type MoveTarget } from '../utils/file-transfers';

type List = ReturnType<typeof useFileList>;
type Bounds = Pick<ReturnType<ViewInstance['getBoundingClientRect']>, 'left' | 'right' | 'top' | 'bottom'>;
type Point = { x: number; y: number };
type Hit = { bounds: Bounds; targets: MoveTarget[] };
export type Preview = Point & { count: number; bounds?: Bounds; problem?: string };
export type FileDrop = { items: FileListItem[]; targets: MoveTarget[]; onSuccess?: () => void };

export function createPaneTargets() {
  return {
    listRef: createRef<FlatList<FileListItem>>(),
    searchRef: createRef<FlatList<FileSearchItem>>(),
    rows: new Map<number, { key: string; view: ViewInstance }>(),
    results: new Map<FileSearchItem, ViewInstance>(),
    container: createRef<ViewInstance>(),
    trail: createRef<ViewInstance>(),
    crumbs: new Map<string, ViewInstance>(),
  };
}
export type PaneTargets = ReturnType<typeof createPaneTargets>;

export function createFileDrag() {
  return {
    panes: new Map<PaneTargets, { list: List; searching: boolean }>(),
    overlay: createRef<{
      show: (preview?: Preview) => void;
      drop: (drop: FileDrop) => void;
      reject: (key: string) => void;
    }>(),
  };
}
export type FileDrag = ReturnType<typeof createFileDrag>;

function contains(bounds: Bounds | undefined, { x, y }: Point) {
  return bounds && x >= bounds.left && x < bounds.right && y >= bounds.top && y < bounds.bottom;
}

function clip(a: Bounds, b: Bounds) {
  return {
    left: Math.max(a.left, b.left),
    right: Math.min(a.right, b.right),
    top: Math.max(a.top, b.top),
    bottom: Math.min(a.bottom, b.bottom),
  };
}

// Keep fractional offsets between frames even when the native scroll view rounds them.
export function createEdgeScroll() {
  let active: FlatList<FileSearchItem> | FlatList<FileListItem> | null = null;
  let offset = 0;
  return (list: typeof active, pointerY: number, elapsed: number) => {
    const viewport = list?.getNativeScrollRef();
    if (!viewport) {
      active = null;
      return false;
    }
    if (active !== list) offset = viewport.scrollTop;
    active = list;
    const { top, bottom, height } = viewport.getBoundingClientRect();
    if (!height) return false;
    const edge = Math.min(72, height / 3);
    const y = Math.max(top, Math.min(bottom, pointerY));
    const speed = Math.max(0, 1 - (bottom - y) / edge) - Math.max(0, 1 - (y - top) / edge);
    const next = Math.max(0, Math.min(viewport.scrollHeight - height, offset + (speed * 720 * elapsed) / 1000));
    if (next === offset) return false;
    offset = next;
    list?.scrollToOffset({ animated: false, offset });
    return true;
  };
}

function availableGroup(list: List, { serverId, groupId }: Pick<FileFolder, 'serverId' | 'groupId'>) {
  if (list.unavailable || list.serverErrors.some((error) => error.serverId === serverId)) return;
  return list.groups.find((group) => group.serverId === serverId && group.id === groupId);
}

export function destinations(list: List, folder?: FileFolder): MoveTarget[] {
  if (folder) {
    const group = availableGroup(list, folder);
    return group ? [{ ...folder, writable: canEditGroup(group), label: list.sourceLabel(folder) }] : [];
  }
  // Home is the filtered union. Never infer the destination from the dragged source.
  if (list.isLoading) return [];
  return list.groups.filter(list.isGroupIncluded).flatMap((group) => {
    const { serverId, id: groupId } = group;
    if (list.serverErrors.some((error) => error.serverId === serverId)) return [];
    return [
      { serverId, groupId, path: '', writable: canEditGroup(group), label: list.sourceLabel({ serverId, groupId }) },
    ];
  });
}

function hitTest(
  drag: FileDrag,
  source: PaneTargets,
  point: Point,
  scroll: ReturnType<typeof createEdgeScroll>,
  elapsed: number
): Hit | undefined {
  for (const [pane, { list, searching }] of drag.panes) {
    const container = pane.container.current?.getBoundingClientRect();
    if (!container || !contains(container, point)) continue;
    const background = () =>
      pane !== source ? { bounds: container, targets: destinations(list, list.folder) } : undefined;
    const trail = pane.trail.current?.getBoundingClientRect();
    if (trail && contains(trail, point)) {
      for (const [path, view] of pane.crumbs) {
        const bounds = clip(view.getBoundingClientRect(), trail);
        if (contains(bounds, point))
          return { bounds, targets: destinations(list, list.folder && { ...list.folder, path }) };
      }
    }
    const flatList = searching ? pane.searchRef.current : pane.listRef.current;
    const viewport = flatList?.getNativeScrollRef()?.getBoundingClientRect();
    if (!viewport || !contains(viewport, point)) return background();
    if (elapsed) scroll(flatList, point.y, elapsed);
    const row = (item: FileSearchItem, bounds: Bounds) =>
      item.isDirectory
        ? {
            bounds: clip(bounds, viewport),
            targets: destinations(list, { serverId: item.serverId, groupId: item.groupId, path: item.uri }),
          }
        : background();
    if (searching) {
      for (const [item, view] of pane.results) {
        const bounds = view.getBoundingClientRect();
        if (contains(bounds, point)) return row(item, bounds);
      }
    } else {
      for (const [index, { key, view }] of pane.rows) {
        const bounds = view.getBoundingClientRect();
        if (!contains(bounds, point)) continue;
        const item = list.items[index];
        return item && getFileKey(item) === key ? row(item, bounds) : undefined;
      }
    }
    return background();
  }
}

export function startFileMove(
  drag: FileDrag,
  pane: PaneTargets,
  origin: { index: number; key: string; selected: boolean }
) {
  const list = drag.panes.get(pane)?.list;
  const item = list?.items[origin.index];
  if (!list || !item || getFileKey(item) !== origin.key) return;
  if (origin.selected && !list.selectedKeys.has(origin.key)) return;
  const items = origin.selected ? list.selectedItems : [item];
  const source = transferSource(items);
  const sources = [...new Map(items.map((item) => [item.groupId, item])).values()];
  const scroll = createEdgeScroll();

  function problem(hit: Hit | undefined, targets: MoveTarget[]) {
    if (typeof source === 'string') return source;
    const current = drag.panes.get(pane)?.list;
    for (const item of sources) {
      const group = current && availableGroup(current, item);
      if (!group || !canEditGroup(group)) return 'files.editRequired';
    }
    if (!hit) return;
    if (!targets.length) return 'files.destinationUnavailable';
    if (targets.length === 1) return moveProblem(items, targets[0]);
    if (!targets.some((target) => target.writable)) return 'files.noWritableDestination';
  }

  function resolve(point: Point, elapsed = 0) {
    const hit = hitTest(drag, pane, point, scroll, elapsed);
    const candidates = hit?.targets ?? [];
    const writable = candidates.filter((target) => target.writable);
    const targets = writable.length === 1 ? writable : candidates;
    return { bounds: hit?.bounds, targets, problem: problem(hit, targets) };
  }

  let previous: Preview | undefined;
  return {
    update(point: Point, elapsed: number) {
      const { bounds, problem } = resolve(point, elapsed);
      if (
        previous &&
        previous.x === point.x &&
        previous.y === point.y &&
        previous.problem === problem &&
        previous.bounds?.top === bounds?.top &&
        previous.bounds?.bottom === bounds?.bottom &&
        previous.bounds?.left === bounds?.left &&
        previous.bounds?.right === bounds?.right
      )
        return;
      previous = { ...point, count: items.length, bounds, problem };
      drag.overlay.current?.show(previous);
    },
    drop(point: Point) {
      const { bounds, targets, problem } = resolve(point);
      if (!bounds || problem === 'files.sameDirectory') return;
      if (problem) return drag.overlay.current?.reject(problem);
      drag.overlay.current?.drop({
        items,
        targets,
        onSuccess: origin.selected ? list.handleClearSelection : undefined,
      });
    },
    stop() {
      drag.overlay.current?.show();
    },
  };
}
