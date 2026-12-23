import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Platform, type ViewInstance } from 'react-native';
import { Gesture, type GestureTouchEvent, type LegacyGestureStateManager } from 'react-native-gesture-handler';
import {
  cancelAnimation,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

type Size = { width: number; height: number };
type Transform = { scale: number; x: number; y: number };
const fit = { scale: 1, x: 0, y: 0 };

export function requireSingleTouch(event: GestureTouchEvent, manager: LegacyGestureStateManager) {
  'worklet';
  if (event.numberOfTouches > 1) manager.fail();
}

// The transform applies to the whole viewport. Only the contained photo can be panned.
function move(width: number, height: number, aspect: number, scale: number, x: number, y: number): Transform {
  'worklet';
  if (scale <= 1 || !aspect) return fit;
  const maxX = (Math.min(width, height * aspect) * scale - width) / 2;
  const maxY = (Math.min(height, width / aspect) * scale - height) / 2;
  return {
    scale,
    x: maxX > 0 ? Math.max(-maxX, Math.min(maxX, x)) : 0,
    y: maxY > 0 ? Math.max(-maxY, Math.min(maxY, y)) : 0,
  };
}

function zoomAt(
  width: number,
  height: number,
  aspect: number,
  from: Transform,
  targetScale: number,
  x: number,
  y: number,
  startX = x,
  startY = y
) {
  'worklet';
  const scale = Math.min(5, Math.max(1, targetScale));
  const factor = scale / from.scale;
  // Keep the same point under the fingers as their midpoint moves.
  return move(
    width,
    height,
    aspect,
    scale,
    x - width / 2 - (startX - width / 2 - from.x) * factor,
    y - height / 2 - (startY - height / 2 - from.y) * factor
  );
}

export const PhotoZoomContext = createContext<{
  transform: SharedValue<Transform>;
  aspect: SharedValue<number>;
  zoomed: boolean;
} | null>(null);

// Neighbors may finish loading before they become active. Retain their own dimensions.
export function usePhotoPreview() {
  const zoom = useContext(PhotoZoomContext);
  const [ratio, setRatio] = useState(0);
  const aspect = zoom?.aspect;
  useLayoutEffect(() => {
    if (aspect) aspect.value = ratio;
  }, [aspect, ratio]);
  const transform = zoom?.transform;
  const style = useAnimatedStyle(() => {
    const { x, y, scale } = transform?.value ?? fit;
    return { transform: [{ translateX: x }, { translateY: y }, { scale }] };
  });
  const onSize = ({ width, height }: Size) => {
    if (width > 0 && height > 0) setRatio(width / height);
  };
  return { style, onSize, onLoad: ({ source }: { source: Size }) => onSize(source), detail: zoom?.zoomed };
}

export function usePhotoZoom(
  activeKey: string,
  imageActive: boolean,
  slideshow: boolean,
  { width, height }: Size,
  onImagePress: () => void
) {
  const stage = useRef<ViewInstance>(null);
  const enabled = imageActive && !slideshow && width > 0 && height > 0;
  const transform = useSharedValue(fit);
  const aspect = useSharedValue(0);
  const start = useSharedValue({ transform: fit, x: 0, y: 0 });
  const [zoomedKey, setZoomedKey] = useState<string>();
  const zoomed = zoomedKey === activeKey;
  const setZoomed = useCallback((enlarged: boolean) => setZoomedKey(enlarged ? activeKey : undefined), [activeKey]);

  useLayoutEffect(() => {
    transform.value = fit;
    setZoomedKey(undefined);
  }, [activeKey, width, height, slideshow, transform]);

  const pinch = useMemo(
    () =>
      Gesture.Pinch()
        .enabled(enabled)
        .onStart((event) => {
          cancelAnimation(transform);
          start.value = { transform: transform.value, x: event.focalX, y: event.focalY };
        })
        .onUpdate((event) => {
          if (event.numberOfPointers < 2) return;
          const initial = start.value;
          transform.value = zoomAt(
            width,
            height,
            aspect.value,
            initial.transform,
            initial.transform.scale * event.scale,
            event.focalX,
            event.focalY,
            initial.x,
            initial.y
          );
        })
        .onEnd(() => {
          const enlarged = transform.value.scale > 1.03;
          if (!enlarged) transform.value = withTiming(fit, { duration: 120 });
          scheduleOnRN(setZoomed, enlarged);
        }),
    [aspect, enabled, height, setZoomed, start, transform, width]
  );
  const pan = useMemo(
    () =>
      Gesture.Pan()
        .enabled(enabled && zoomed)
        .maxPointers(1)
        .onTouchesDown(requireSingleTouch)
        .onChange(({ changeX, changeY }) => {
          const { scale, x, y } = transform.value;
          transform.value = move(width, height, aspect.value, scale, x + changeX, y + changeY);
        }),
    [aspect, enabled, height, transform, width, zoomed]
  );
  const taps = useMemo(() => {
    const double = Gesture.Tap()
      .enabled(enabled)
      .numberOfTaps(2)
      .maxDelay(250)
      .maxDistance(10)
      .onTouchesDown(requireSingleTouch)
      .onEnd(({ x, y }, success) => {
        if (!success || !aspect.value) return;
        const target = zoomed ? fit : zoomAt(width, height, aspect.value, fit, 2.5, x, y);
        transform.value = withTiming(target, { duration: 180 });
        scheduleOnRN(setZoomed, !zoomed);
      });
    const single = Gesture.Tap()
      .enabled(imageActive)
      .maxDistance(10)
      .onTouchesDown(requireSingleTouch)
      .onEnd((_, success) => {
        if (success) scheduleOnRN(onImagePress);
      });
    return Gesture.Exclusive(double, single);
  }, [aspect, enabled, height, imageActive, onImagePress, setZoomed, transform, width, zoomed]);

  useEffect(() => {
    const element = stage.current;
    if (Platform.OS !== 'web' || !enabled || !element || !(element instanceof HTMLElement)) return;
    // Trackpad pinches arrive as wheel events. Keep browser zoom outside the photo untouched.
    const wheel = (event: WheelEvent) => {
      if (!aspect.value || !event.deltaY) return;
      event.preventDefault();
      const { left, top } = element.getBoundingClientRect();
      const delta = event.deltaMode === 0 ? event.deltaY : event.deltaY * 16;
      const scale = transform.value.scale * Math.exp(-delta * (event.ctrlKey ? 0.01 : 0.002));
      transform.value = zoomAt(
        width,
        height,
        aspect.value,
        transform.value,
        scale,
        event.clientX - left,
        event.clientY - top
      );
      setZoomed(transform.value.scale > 1);
    };
    element.addEventListener('wheel', wheel, { passive: false });
    return () => element.removeEventListener('wheel', wheel);
  }, [aspect, enabled, height, setZoomed, transform, width]);

  const photo = useMemo(() => ({ aspect, transform, zoomed }), [aspect, transform, zoomed]);
  return { stage, enabled, pinch, pan, taps, photo };
}
