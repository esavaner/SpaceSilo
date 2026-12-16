import { useIsFocused } from 'expo-router';
import { createRef, useLayoutEffect, useMemo } from 'react';
import {
  AppState,
  Platform,
  type FlatList,
  type GestureResponderEvent,
  type PointerEvent as RowPointerEvent,
  type ViewInstance,
} from 'react-native';
import { Gesture } from 'react-native-gesture-handler';
import type { FileListItem, useFileList } from './useFileList';

const HOLD_MS = 320;
const web = Platform.OS === 'web';
type Origin = { index: number; key: string; selected: boolean };

// Keep the recognizer and scroll loop on the pane. FlatList can recycle the
// pressed row long before the pointer is released.
function createSelection(add: (keys: string[]) => void) {
  const listRef = createRef<FlatList<FileListItem>>();
  const rows = new Map<number, { key: string; view: ViewInstance }>();
  let origin: Origin | undefined;
  let suppressPress = false;
  let stopPointer: (() => void) | undefined;
  let frame: number | undefined;
  let pointerY = 0;
  let moved = false;
  let index = 0;

  function stop() {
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
    if (keys.length) add(keys);
  }

  function move(y: number) {
    if (frame === undefined || pointerY === y) return;
    moved = true;
    pointerY = y;
    const bounds = listRef.current?.getNativeScrollRef()?.getBoundingClientRect();
    if (bounds) sweep(Math.max(bounds.top, Math.min(bounds.bottom, y)));
  }

  function activate(y: number) {
    const viewport = listRef.current?.getNativeScrollRef();
    if (!origin || !viewport || rows.get(origin.index)?.key !== origin.key) return cancel();
    suppressPress = true;
    // A hold that began on a selected item is reserved for moving.
    if (origin.selected) return;
    index = origin.index;
    pointerY = y;
    moved = false;
    add([origin.key]);
    let offset = viewport.scrollTop;
    let previous = performance.now();
    const tick = (now: number) => {
      const { top, bottom, height } = viewport.getBoundingClientRect();
      if (!height) return stop();
      const elapsed = Math.max(0, Math.min(32, now - previous));
      previous = now;
      const edge = Math.min(72, height / 3);
      const y = Math.max(top, Math.min(bottom, pointerY));
      // Showing the selection controls can shift rows under a still finger.
      if (moved) sweep(y);
      const speed = Math.max(0, 1 - (bottom - y) / edge) - Math.max(0, 1 - (y - top) / edge);
      const next = Math.max(0, Math.min(viewport.scrollHeight - height, offset + (speed * 720 * elapsed) / 1000));
      if (next !== offset) {
        moved = true;
        offset = next;
        listRef.current?.scrollToOffset({ animated: false, offset });
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
  }

  function begin(row?: Origin) {
    stop();
    suppressPress = false;
    origin = row;
  }

  function pointerDown(row: Origin, { nativeEvent }: RowPointerEvent) {
    const { button, isPrimary, pointerId, clientX, clientY, ctrlKey, metaKey } = nativeEvent;
    if (button !== 0 || !isPrimary) return;
    begin(ctrlKey || metaKey ? undefined : row);
    if (!origin) return;
    const controller = new AbortController();
    const options = { capture: true, signal: controller.signal };
    const viewport = listRef.current?.getNativeScrollRef();
    const timer = setTimeout(() => {
      viewport?.setPointerCapture(pointerId);
      activate(clientY);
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
        if (!suppressPress && Math.hypot(event.clientX - clientX, event.clientY - clientY) > 10) {
          cancel();
        } else {
          move(event.clientY);
        }
      },
      options
    );
    window.addEventListener(
      'pointerup',
      (event) => {
        if (event.pointerId !== pointerId) return;
        move(event.clientY);
        stop();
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
    document.addEventListener('visibilitychange', cancel, options);
    const preventDefault = (event: Event) => {
      if (suppressPress && event.cancelable) event.preventDefault();
    };
    document.addEventListener('touchmove', preventDefault, { ...options, passive: false });
    document.addEventListener('contextmenu', preventDefault, options);
  }

  const gesture =
    web || Platform.isTV
      ? undefined
      : Gesture.Pan()
          .runOnJS(true)
          .maxPointers(1)
          .activateAfterLongPress(HOLD_MS)
          .onStart((event) => activate(event.absoluteY))
          .onUpdate((event) => move(event.absoluteY))
          // Passing stop directly makes the worklets plugin snapshot the
          // initial frame and listener instead of cleaning up the live ones.
          .onFinalize(() => stop());

  return {
    listRef,
    gesture,
    cancel,
    register(index: number, key: string, view: ViewInstance | null) {
      if (view) rows.set(index, { key, view });
      else rows.delete(index);
    },
    target(row: Origin, click: (toggleOnly: boolean) => void) {
      return {
        onTouchStart: web ? undefined : () => begin(row),
        onPointerDown: web ? (event: RowPointerEvent) => pointerDown(row, event) : undefined,
        onLongPress: Platform.isTV ? () => click(true) : undefined,
        onPress({ nativeEvent }: GestureResponderEvent) {
          const mouse = nativeEvent as Partial<MouseEvent>;
          if (suppressPress && (!web || mouse.detail !== 0)) return;
          click(web && Boolean(mouse.ctrlKey || mouse.metaKey));
        },
      };
    },
  };
}

export function useFileSelection({ addToSelection, listKey }: ReturnType<typeof useFileList>) {
  const focused = useIsFocused();
  const selection = useMemo(() => createSelection(addToSelection), [addToSelection]);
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
  }, [selection, listKey, focused]);
  return selection;
}
