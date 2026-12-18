import { act, createElement, useLayoutEffect } from 'react';
import { expect, it, vi } from 'vitest';
import { createTestRoot } from './react-root.mjs';

async function mountViewer({ os = 'android', isTV = os !== 'web', presentation = 'modal' } = {}) {
  const root = createTestRoot(() => vi.resetModules());
  if (os === 'web') {
    vi.stubGlobal('window', Object.assign(new EventTarget(), window));
    vi.stubGlobal('document', new EventTarget());
  }
  const Container = ({ children }) => children;
  const Empty = () => null;
  const buttons = new Map();
  let remote;
  const media = { kind: 'image', name: 'image.jpg', getHeaders: () => ({}) };
  const query = { data: media };
  const loader = vi.fn(() => null);
  const image = vi.fn(() => null);
  const enabledQueries = vi.fn();
  vi.doMock('@repo/shared/native', () => ({
    Loader: loader,
    theme: {
      baseColors: { base: {} },
      spacing: {},
      radius: {},
      zIndex: {},
      borderWeight: {},
      colors: { surface: {}, neutral: {}, text: {} },
      breakpointNumbers: {},
    },
    Icon: {
      ChevronLeft: Empty,
      ChevronRight: Empty,
      Play: Empty,
      Pause: Empty,
      Info: Empty,
      Share: Empty,
      Download: Empty,
    },
    SideDrawer: Empty,
    Button({ accessibilityLabel, onPress }) {
      useLayoutEffect(() => {
        buttons.set(accessibilityLabel, onPress);
        return () => buttons.delete(accessibilityLabel);
      });
      return null;
    },
    Text: { S: Empty },
  }));
  vi.doMock('styled-components/native', () => ({ default: { View: () => Container, ScrollView: () => Container } }));
  vi.doMock('react-native', () => ({
    Platform: { OS: os, isTV },
    Modal: Container,
    TVFocusGuideView: Container,
    useTVEventHandler: (handler) => {
      remote = handler;
    },
    useWindowDimensions: () => ({ width: 1200 }),
    BackHandler: { addEventListener: () => ({ remove() {} }) },
  }));
  const gestures = {};
  const gesture = (name) => {
    const chain = new Proxy(
      {},
      {
        get: (_, method) => (value) => {
          if (method === 'onEnd') gestures[name] = value;
          return chain;
        },
      }
    );
    return chain;
  };
  vi.doMock('react-native-gesture-handler', () => ({
    Gesture: { Pan: () => gesture('pan'), Tap: () => gesture('tap'), Race: vi.fn() },
    GestureDetector: Container,
    GestureHandlerRootView: Container,
  }));
  vi.doMock('react-native-worklets', () => ({ scheduleOnRN: (fn, ...args) => fn(...args) }));
  vi.doMock('react-native-reanimated', () => ({
    default: { View: Container },
    useSharedValue: (value) => ({ value }),
    useAnimatedStyle: () => ({}),
    cancelAnimation: vi.fn(),
    withTiming: (value) => value,
    Easing: { out: vi.fn() },
  }));
  vi.doMock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({}) }));
  vi.doMock('react-i18next', () => ({ useTranslation: () => ({ t: (key) => key }) }));
  vi.doMock('@tanstack/react-query', () => ({
    useQuery: ({ queryKey, enabled }) => {
      if (enabled !== false) enabledQueries(queryKey);
      return queryKey[0] === 'viewer-text' ? { isLoading: true } : query;
    },
    useMutation: () => ({}),
  }));
  const client = {
    account: { id: 'a' },
    getAuthHeaders: () => ({ Authorization: 'Bearer session' }),
    photo: { info: vi.fn() },
  };
  vi.doMock('@/providers/ServerProvider', () => ({ useServerContext: () => ({ servers: [{ id: 's', client }] }) }));
  vi.doMock('@/utils/gallery-feed-merge', () => vi.importActual('../src/utils/gallery-feed-merge'));
  vi.doMock('expo-image', () => ({ Image: image }));
  vi.doMock('@/utils/viewer-slideshow', () => vi.importActual('../src/utils/viewer-slideshow'));
  vi.doMock('@/utils/viewer-slideshow-settings', () => ({ getSlideshowDurationSeconds: () => 5 }));
  vi.doMock('expo-keep-awake', () => ({ activateKeepAwakeAsync: async () => {}, deactivateKeepAwake: async () => {} }));
  for (const name of [
    '@/components/MarkdownContent',
    '@/lib/device-media-library',
    '@/utils/common',
    '@repo/shared/native/toast',
    'expo',
    'expo-file-system',
    'expo-video',
    '../src/components/layout',
  ])
    vi.doMock(name, () => ({}));
  vi.doMock('../src/components/media/MediaViewerInfo', () => ({ MediaViewerInfo: Empty }));
  const { MediaViewer } = await import('../src/components/media/MediaViewer');
  const onIndexChange = vi.fn();
  const press = (eventType) => act(() => remote({ eventType, eventKeyAction: 1 }));
  const render = (items, index, onLoadMore) =>
    act(() =>
      root.render(
        createElement(MediaViewer, {
          items,
          index,
          onLoadMore,
          onIndexChange,
          presentation,
        })
      )
    );
  return {
    buttons,
    client,
    enabledQueries,
    image,
    loader,
    query,
    onIndexChange,
    press,
    render,
    tapImage: () => act(() => gestures.tap()),
    swipeLeft: () => act(() => gestures.pan({ translationX: -600, velocityX: 0 })),
  };
}

const photos = ['one', 'two', 'three'].map((mediaId) => ({ kind: 'media', serverId: 's', mediaId }));

const gallery = {
  type: 'photo',
  id: 'one',
  name: 'one.jpg',
  serverId: 's',
  accountId: 'a',
  baseUrl: 'https://example.test',
  imagePath: '/image',
  previewPath: '/preview?v=4',
  thumbnailPath: '/thumbnail',
  displayable: true,
  headers: { Authorization: 'Bearer session' },
  version: 'transfer-1',
  contentVersion: 'version-1',
  thumbnailVersion: 'tile-1',
};

it('renders a verified phone photo without querying the server, including when a remote neighbor exists', async () => {
  const { render, image, enabledQueries, client } = await mountViewer({ isTV: false });
  const deviceItem = { id: 'local', uri: 'content://one', type: 'photo', modificationTime: 1 };
  const pair = { ...photos[0], gallery: { ...gallery, deviceId: 'local', deviceItem } };
  render([{ kind: 'device-media', id: 'local', name: 'one.jpg', uri: deviceItem.uri, deviceItem }, photos[1]], 0);
  const first = image.mock.lastCall[0];
  render([pair, photos[1]], 0);
  expect(image.mock.lastCall[0].source).toBe(first.source);
  expect(first.source.headers).toBeUndefined();
  expect(image.mock.calls.every(([{ source }]) => source.uri === 'content://one')).toBe(true);
  expect(enabledQueries).not.toHaveBeenCalled();
  act(() => first.onError());
  expect(image.mock.lastCall[0].source).toMatchObject({
    uri: 'https://example.test/preview?v=4',
    headers: gallery.headers,
  });
  expect(client.photo.info).not.toHaveBeenCalled();
});

it.each(['android', 'web'])(
  'starts the authorized Gallery preview directly and keeps the tile until display on %s',
  async (os) => {
    const { render, image, enabledQueries } = await mountViewer({ os, isTV: false });
    render([{ ...photos[0], gallery }], 0);
    const [tile, preview] = image.mock.calls.map(([props]) => props);
    expect(tile.source).toMatchObject({ uri: 'https://example.test/thumbnail', headers: gallery.headers });
    expect(preview.source).toMatchObject({ uri: 'https://example.test/preview?v=4', headers: gallery.headers });
    expect(preview.source.cacheKey).toContain('version-1');
    expect(preview.source.cacheKey).not.toContain('transfer-1');
    expect(enabledQueries).not.toHaveBeenCalled();
    image.mockClear();
    act(() => preview.onDisplay());
    expect(image.mock.calls.map(([{ source }]) => source.uri)).toEqual([preview.source.uri]);
  }
);

it('uses the same block spinner for metadata, image loading and text previews', async () => {
  const { image, loader, query, render } = await mountViewer();
  const media = query.data;
  const spinner = { block: true, accessibilityLabel: 'loading', pointerEvents: 'none' };
  query.data = undefined;
  query.isLoading = true;
  render([photos[0]], 0);
  expect(loader.mock.lastCall[0]).toMatchObject(spinner);

  loader.mockClear();
  query.data = media;
  query.isLoading = false;
  render([photos[0]], 0);
  expect(loader.mock.lastCall[0]).toMatchObject(spinner);
  act(() => image.mock.lastCall[0].onLoadEnd());

  loader.mockClear();
  query.data = { kind: 'text', size: 12, name: 'notes.txt' };
  render([photos[1]], 0);
  expect(loader.mock.lastCall[0]).toMatchObject(spinner);
});

it.each([
  ['web', 'download'],
  ['android', 'saveShare'],
  ['ios', 'saveShare'],
])('shows the %s viewer action for a single file or photo', async (os, label) => {
  const viewer = await mountViewer({ os, isTV: false });
  for (const item of [photos[0], { kind: 'file', serverId: 's', groupId: 'g', fileUri: 'photo.jpg' }]) {
    viewer.render([item], 0);
    expect(viewer.buttons.has(label)).toBe(true);
  }
});

it('waits for more photos in a slideshow and only loops at the actual end', async () => {
  const viewer = await mountViewer();
  const load = vi.fn();
  vi.useFakeTimers();
  try {
    viewer.render(photos.slice(0, 2), 1, load);
    act(() => viewer.buttons.get('viewer.play')());
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(load).toHaveBeenCalledOnce();
    expect(viewer.onIndexChange).not.toHaveBeenCalled();
    viewer.render(photos, 1);
    expect(viewer.onIndexChange).toHaveBeenCalledExactlyOnceWith(2);
    viewer.render(photos, 2);
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(viewer.onIndexChange).toHaveBeenLastCalledWith(0);
  } finally {
    vi.useRealTimers();
  }
});

it('toggles TV controls on a file image and leaves focused buttons in charge of Select', async () => {
  const viewer = await mountViewer({ presentation: 'screen' });
  viewer.render(
    photos.map(({ mediaId }) => ({ kind: 'file', serverId: 's', groupId: 'g', fileUri: mediaId })),
    1
  );
  expect(viewer.buttons.has('viewer.next')).toBe(true);
  viewer.press('select');
  expect(viewer.buttons.size).toBe(0);
  viewer.press('select');
  expect(viewer.buttons.has('viewer.next')).toBe(true);
  viewer.press('down');
  viewer.press('select');
  expect(viewer.buttons.has('viewer.next')).toBe(true);
});

it('keeps TV controls hidden through next and previous until the user requests them', async () => {
  const viewer = await mountViewer();
  viewer.render(photos, 1);
  viewer.press('select');
  for (const [direction, index] of [
    ['right', 2],
    ['left', 1],
  ]) {
    viewer.press(direction);
    expect(viewer.onIndexChange).toHaveBeenLastCalledWith(index);
    viewer.render(photos, index);
    expect(viewer.buttons.size).toBe(0);
  }
  viewer.press('up');
  expect(viewer.buttons.has('viewer.next')).toBe(true);
});

it('keeps web controls hidden through arrow navigation and reveals them on Escape', async () => {
  const viewer = await mountViewer({ os: 'web' });
  const press = (key) =>
    act(() => {
      window.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key }));
    });
  viewer.render(photos, 1);
  viewer.tapImage();
  expect(viewer.buttons.size).toBe(0);
  for (const [key, index] of [
    ['ArrowRight', 2],
    ['ArrowLeft', 1],
  ]) {
    press(key);
    expect(viewer.onIndexChange).toHaveBeenLastCalledWith(index);
    viewer.render(photos, index);
    expect(viewer.buttons.size).toBe(0);
  }
  press('Escape');
  expect(viewer.buttons.has('viewer.next')).toBe(true);
});

it('keeps a swipe past a single loaded photo until the next photo arrives', async () => {
  const viewer = await mountViewer({ isTV: false });
  const load = vi.fn();
  viewer.render(photos.slice(0, 1), 0, load);
  viewer.swipeLeft();
  expect(load).toHaveBeenCalledOnce();
  expect(viewer.onIndexChange).not.toHaveBeenCalled();
  viewer.render(photos, 0);
  expect(viewer.onIndexChange).toHaveBeenCalledExactlyOnceWith(1);
});

it('continues once after a slow page arrives and cancels that move when going back', async () => {
  const viewer = await mountViewer();
  const load = vi.fn();
  viewer.render(photos.slice(0, 2), 1, load);
  viewer.press('right');
  expect(load).toHaveBeenCalledOnce();
  expect(viewer.onIndexChange).not.toHaveBeenCalled();
  viewer.press('left');
  viewer.render(photos, 0);
  expect(viewer.onIndexChange).toHaveBeenCalledExactlyOnceWith(0);
  viewer.onIndexChange.mockClear();
  viewer.render(photos.slice(0, 2), 1, load);
  viewer.press('right');
  viewer.render(photos, 1);
  expect(viewer.onIndexChange).toHaveBeenCalledExactlyOnceWith(2);
});
