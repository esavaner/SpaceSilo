import { act, createElement } from 'react';
import { expect, it, vi } from 'vitest';
import { SwipeToRead } from '../src/components/SwipeToRead';
import { createTestRoot } from './react-root.mjs';

const gesture = {};
const offset = { value: 0 };
vi.mock('react-native', () => ({
  Platform: { OS: 'android' },
  StyleSheet: { create: (styles) => styles },
  View: ({ children }) => children,
}));
vi.mock('react-native-gesture-handler', () => ({
  PointerType: { MOUSE: 2 },
  GestureDetector: ({ children, touchAction }) => {
    gesture.touchAction = touchAction;
    return children;
  },
  Gesture: {
    Pan() {
      const pan = new Proxy(
        {},
        {
          get: (_, method) => (value) => {
            gesture[method] = value;
            return pan;
          },
        }
      );
      return pan;
    },
  },
}));
vi.mock('react-native-reanimated', () => ({
  default: { View: ({ children }) => children },
  useSharedValue: () => offset,
  useAnimatedStyle: (style) => style(),
  withTiming: (value) => value,
}));
vi.mock('react-native-worklets', () => ({ scheduleOnRN: (fn) => fn() }));
vi.mock('@repo/shared/native', () => ({
  Icon: { Check: () => null },
  useThemeColors: () => ({ primary: {}, text: {}, surface: {} }),
}));

async function mount(read = false) {
  const root = createTestRoot();
  const onRead = vi.fn();
  await act(async () => root.render(createElement(SwipeToRead, { read, onRead })));
  return onRead;
}

it.each([-100, 100])('marks read once on release after a horizontal swipe of %i', async (translationX) => {
  const onRead = await mount();
  const event = { translationX, translationY: 3 };
  gesture.onUpdate(event);
  expect(Math.sign(offset.value)).toBe(Math.sign(translationX));
  expect(onRead).not.toHaveBeenCalled();
  gesture.onFinalize(event, true);
  expect(onRead).toHaveBeenCalledOnce();
  expect(offset.value).toBe(0);
});

it('leaves vertical scrolling and taps alone, and dismisses short, diagonal and canceled swipes', async () => {
  const onRead = await mount();
  expect(gesture).toMatchObject({
    enabled: true,
    touchAction: 'pan-y',
    activeOffsetX: [-14, 14],
    failOffsetY: [-10, 10],
    cancelsTouchesInView: true,
  });
  gesture.onFinalize({ translationX: 0, translationY: 0 }, false);
  gesture.onFinalize({ translationX: -32, translationY: 2 }, true);
  gesture.onFinalize({ translationX: 90, translationY: -120 }, true);
  gesture.onUpdate({ translationX: 86 });
  gesture.onFinalize({ translationX: 86, translationY: 0 }, false);
  expect(onRead).not.toHaveBeenCalled();
  expect(offset.value).toBe(0);
});

it('ignores mouse drags even on touch devices', async () => {
  const onRead = await mount();
  const drag = { translationX: 120, translationY: 0, pointerType: 2 };
  gesture.onUpdate(drag);
  expect(offset.value).toBe(0);
  gesture.onFinalize(drag, true);
  expect(onRead).not.toHaveBeenCalled();
});

it('disables swiping once read', async () => {
  await mount(true);
  expect(gesture.enabled).toBe(false);
});
