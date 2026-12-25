import { useIsFocused } from 'expo-router';
import { useLayoutEffect, useMemo, useRef, type RefObject } from 'react';
import {
  AppState,
  Platform,
  type GestureResponderEvent,
  type PointerEvent as RowPointerEvent,
  type ScrollViewInstance,
  type ViewInstance,
} from 'react-native';
import { Gesture, PointerType } from 'react-native-gesture-handler';
import type { useFileList } from './useFileList';
import type { useTrashSection } from './useTrashSection';
import { createEdgeScroll, startFileMove, type FileDrag, type PaneTargets } from './file-drag';

const HOLD_MS = 320;
const DRAG_DISTANCE = 10;
const web = Platform.OS === 'web';
type Origin = { index: number; key: string; selected: boolean };
type SelectRows = (keys: string[], intent?: 'add') => void;

// Keep the recognizer and scroll loop on the pane. FlatList can recycle the
// pressed row long before the pointer is released.
function createSelection(
  listRef: PaneTargets['listRef'] | RefObject<ScrollViewInstance | null>,
  select: SelectRows,
  transfer?: { drag: FileDrag; pane: PaneTargets }
) {
  const rows: PaneTargets['rows'] = transfer?.pane.rows ?? new Map();
  let moving: ReturnType<typeof startFileMove>;
  let origin: Origin | undefined;
  let suppressPress = false;
  let stopPointer: (() => void) | undefined;
  let frame: number | undefined;
  let point = { x: 0, y: 0 };
  let moved = false;
  let index = 0;

  function stop() {
    moving?.stop();
    moving = undefined;
    stopPointer?.();
    stopPointer = undefined;
    origin = undefined;
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = undefined;
  }

  function cancel() {
    if (origin) suppressPress = true;
    stop();
  }

  // Walk adjacent, variable-height rows so a fast move can cross several
  // between events. Recheck even a stationary pointer as new pages mount.
  function sweep(y: number) {
    const keys: string[] = [];
    for (const step of [-1, 1]) {
      let row = rows.get(index + step);
      while (row) {
        const { top, bottom, height } = row.view.getBoundingClientRect();
        if (!height || (step < 0 ? bottom <= y : top >= y)) break;
        keys.push(row.key);
        index += step;
        row = rows.get(index + step);
      }
    }
    if (keys.length) select(keys, 'add');
  }

  function move(x: number, y: number) {
    if (frame === undefined || (point.y === y && point.x === x)) return;
    point = { x, y };
    moved = true;
    if (moving) return;
    const bounds = listRef.current?.getNativeScrollRef()?.getBoundingClientRect();
    if (bounds) sweep(Math.max(bounds.top, Math.min(bounds.bottom, y)));
  }

  function release(x: number, y: number) {
    move(x, y);
    if (moved) moving?.drop(point);
    stop();
  }

  function activate(x: number, y: number, direct = false) {
    const viewport = listRef.current?.getNativeScrollRef();
    if (!origin || !viewport || rows.get(origin.index)?.key !== origin.key) return cancel();
    suppressPress = true;
    point = { x, y };
    moved = direct;
    if (transfer && (direct || origin.selected)) {
      moving = startFileMove(transfer.drag, transfer.pane, origin);
      if (!moving) return cancel();
    } else {
      index = origin.index;
      select([origin.key], 'add');
    }
    const scroll = createEdgeScroll();
    let previous = performance.now();
    const tick = (now: number) => {
      const elapsed = Math.max(0, Math.min(32, now - previous));
      previous = now;
      if (moving) {
        moving.update(point, moved ? elapsed : 0);
      } else {
        const { top, bottom, height } = viewport.getBoundingClientRect();
        if (!height) return stop();
        // Showing the selection controls can shift rows under a still finger.
        if (moved) sweep(Math.max(top, Math.min(bottom, point.y)));
        if (scroll(listRef.current, point.y, elapsed)) moved = true;
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
  }

  function begin(row: Origin) {
    stop();
    suppressPress = false;
    origin = row;
  }

  function pointerDown(row: Origin, { nativeEvent }: RowPointerEvent) {
    const { button, isPrimary, pointerId, pointerType, clientX, clientY, ctrlKey, metaKey } = nativeEvent;
    if (button !== 0 || !isPrimary) return;
    begin(row);
    const controller = new AbortController();
    const options = { capture: true, signal: controller.signal };
    const viewport = listRef.current?.getNativeScrollRef();
    // Modifier clicks toggle selection without arming a hold. A mouse drag
    // still belongs to the row if the modifier is held after selecting it.
    const timer =
      ctrlKey || metaKey
        ? undefined
        : setTimeout(() => {
            viewport?.setPointerCapture(pointerId);
            activate(clientX, clientY);
          }, HOLD_MS);
    stopPointer = () => {
      clearTimeout(timer);
      controller.abort();
      if (viewport?.hasPointerCapture(pointerId)) viewport.releasePointerCapture(pointerId);
    };
    window.addEventListener(
      'pointermove',
      (event) => {
        if (event.pointerId !== pointerId) return;
        if (!(event.buttons & 1)) return cancel();
        if (!suppressPress && Math.hypot(event.clientX - clientX, event.clientY - clientY) > DRAG_DISTANCE) {
          if (pointerType !== 'mouse') return cancel();
          clearTimeout(timer);
          viewport?.setPointerCapture(pointerId);
          activate(event.clientX, event.clientY, true);
        } else {
          move(event.clientX, event.clientY);
        }
      },
      options
    );
    window.addEventListener(
      'pointerup',
      (event) => {
        if (event.pointerId !== pointerId) return;
        release(event.clientX, event.clientY);
      },
      options
    );
    window.addEventListener(
      'pointercancel',
      (event) => {
        if (event.pointerId === pointerId) cancel();
      },
      options
    );
    window.addEventListener(
      'lostpointercapture',
      (event) => {
        // Touch transfers implicit capture from the pressed child to the list.
        if (event.pointerId === pointerId && !viewport?.hasPointerCapture(pointerId)) cancel();
      },
      options
    );
    window.addEventListener('blur', cancel, { signal: controller.signal });
    window.addEventListener(
      'keydown',
      (event) => {
        if (event.key === 'Escape') cancel();
      },
      options
    );
    document.addEventListener('visibilitychange', cancel, options);
    // The browser can start dragging a selection before our movement threshold.
    const preventBrowserDrag = (event: Event) => event.preventDefault();
    document.addEventListener('dragstart', preventBrowserDrag, options);
    document.addEventListener('selectstart', preventBrowserDrag, options);
    const preventDefault = (event: Event) => {
      if (suppressPress && event.cancelable) event.preventDefault();
    };
    document.addEventListener('touchmove', preventDefault, { ...options, passive: false });
    document.addEventListener('contextmenu', preventDefault, options);
  }

  function nativeGesture() {
    const pending = new Set<number>();
    let startX = 0;
    let startY = 0;
    const pan = (direct: boolean) =>
      Gesture.Pan()
        .runOnJS(true)
        .maxPointers(1)
        .onBegin((event) => {
          pending.add(event.handlerTag);
          startX = event.absoluteX;
          startY = event.absoluteY;
        })
        .onStart((event) => activate(event.absoluteX, event.absoluteY, direct))
        .onUpdate((event) => move(event.absoluteX, event.absoluteY))
        .onFinalize((event, success) => {
          // The losing recognizer can finalize before the winner starts.
          pending.delete(event.handlerTag);
          if (success) release(event.absoluteX, event.absoluteY);
          else if (!pending.size) stop();
        });
    const mouse = pan(true)
      .manualActivation(true)
      .onTouchesMove((event, manager) => {
        if (event.pointerType !== PointerType.MOUSE) return manager.fail();
        const pointer = event.changedTouches[0];
        if (pointer && Math.hypot(pointer.absoluteX - startX, pointer.absoluteY - startY) > DRAG_DISTANCE)
          manager.activate();
      });
    return Gesture.Race(pan(false).activateAfterLongPress(HOLD_MS), mouse);
  }

  const toggle = (key: string) => select([key]);
  return {
    gesture: web || Platform.isTV ? undefined : nativeGesture(),
    toggle,
    cancel,
    register(index: number, key: string, view: ViewInstance | null) {
      if (view) rows.set(index, { key, view });
      else rows.delete(index);
    },
    target(row: Origin, open?: () => void) {
      return {
        onTouchStart: web ? undefined : () => begin(row),
        onPointerDown: web ? (event: RowPointerEvent) => pointerDown(row, event) : undefined,
        onLongPress: Platform.isTV ? () => toggle(row.key) : undefined,
        onPress({ nativeEvent }: GestureResponderEvent) {
          const mouse = nativeEvent as Partial<MouseEvent>;
          if (suppressPress && (!web || mouse.detail !== 0)) return;
          if (!open || (web && (mouse.ctrlKey || mouse.metaKey))) toggle(row.key);
          else open();
        },
      };
    },
  };
}

export type RowSelection = ReturnType<typeof createSelection>;

export function useFileSelection(
  list: ReturnType<typeof useFileList>,
  drag: FileDrag,
  pane: PaneTargets,
  searching: boolean
) {
  const { select, listKey } = list;
  const selection = useMemo(
    () => ({ ...createSelection(pane.listRef, select, { drag, pane }), listRef: pane.listRef, pane }),
    [select, drag, pane]
  );
  useLayoutEffect(() => {
    drag.panes.set(pane, { list, searching });
    return () => {
      drag.panes.delete(pane);
    };
  }, [drag, list, searching, pane]);
  useCancelSelection(selection, listKey, searching);
  return selection;
}

export function useTrashRowSelection(
  scroller: RefObject<ScrollViewInstance | null>,
  section: ReturnType<typeof useTrashSection>,
  pending: boolean,
  select: SelectRows
) {
  // Keep the gesture alive across selection changes, using the current page and permissions.
  const latest = useRef(select);
  useLayoutEffect(() => {
    latest.current = select;
  });
  const selection = useMemo(
    () => createSelection(scroller, (keys, intent) => latest.current(keys, intent)),
    [scroller]
  );
  useCancelSelection(selection, section.pagination.currentPage, pending || section.isLoading);
  return selection;
}

function useCancelSelection(selection: RowSelection, listKey: string | number, disabled: boolean) {
  const focused = useIsFocused();
  useLayoutEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active') selection.cancel();
    });
    const blur = Platform.OS === 'android' ? AppState.addEventListener('blur', selection.cancel) : undefined;
    return () => {
      selection.cancel();
      subscription.remove();
      blur?.remove();
    };
  }, [selection, listKey, focused, disabled]);
}
