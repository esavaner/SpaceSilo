import { act, createElement, useImperativeHandle, useLayoutEffect, useRef } from 'react';
import { expect, it, vi } from 'vitest';
import { darkColors } from '../../shared/src/config/colors';
import { theme } from './theme.mjs';
import { createTestRoot } from './react-root.mjs';

async function mountViewer({
  os = 'android',
  version,
  isTV = os !== 'web',
  presentation = 'modal',
  saved = new Map(),
} = {}) {
  const root = createTestRoot(() => vi.resetModules());
  let stage;
  if (os === 'web') {
    vi.stubGlobal('window', Object.assign(new EventTarget(), window));
    vi.stubGlobal('document', new EventTarget());
    vi.stubGlobal('HTMLElement', class extends EventTarget {});
    vi.stubGlobal('HTMLImageElement', class extends HTMLElement {});
    stage = Object.assign(new HTMLElement(), { getBoundingClientRect: () => ({ top: 20, left: 40 }) });
  }
  const Container = ({ children, ref }) => {
    useImperativeHandle(ref, () => stage, []);
    return children;
  };
  const Empty = () => null;
  const buttons = new Map();
  const buttonVariants = new Map();
  const toggle = vi.fn(() => null);
  const storage = {
    getSync: (key) => saved.get(key) ?? null,
    set: vi.fn(async (key, value) => saved.set(key, value)),
  };
  vi.doMock('@/utils/storage', () => ({ storage }));
  let remote;
  let back;
  const onClose = vi.fn();
  const media = { kind: 'image', name: 'image.jpg', getHeaders: () => ({}) };
  const query = { data: media };
  const loader = vi.fn(() => null);
  const requests = [];
  const image = vi.fn(({ source, ref }) => {
    useImperativeHandle(ref, () => ({ nativeViewRef: { current: os === 'web' ? new HTMLImageElement() : null } }), []);
    // Expo web fetches authenticated sources on mount or when their identity changes.
    useLayoutEffect(() => {
      if (source?.headers) requests.push(source.uri);
    }, [source]);
    return null;
  });
  image.readFromCacheAsync = vi.fn().mockResolvedValue(null);
  const phoneImage = vi.fn(() => null);
  const video = vi.fn(() => null);
  const player = {
    currentTime: 0,
    duration: 24,
    status: 'readyToPlay',
    availableVideoTracks: [{ isSupported: true }],
    play: vi.fn(),
    pause: vi.fn(),
    replay: vi.fn(),
    seekBy: vi.fn(),
    addListener: vi.fn(() => ({ remove() {} })),
  };
  const listeners = {};
  const enabledQueries = vi.fn();
  const smallText = vi.fn(() => null);
  vi.doMock('@repo/shared/native', () => ({
    Loader: loader,
    theme: { ...theme, colors: darkColors },
    useThemeColors: () => darkColors,
    Icon: {
      ChevronLeft: Empty,
      ChevronRight: Empty,
      Play: Empty,
      Pause: Empty,
      Info: Empty,
      Share: Empty,
      Download: Empty,
      FileText: Empty,
    },
    SideDrawer: ({ panel }) => panel,
    Switch: toggle,
    Button({ accessibilityLabel, onPress, variant }) {
      useLayoutEffect(() => {
        buttons.set(accessibilityLabel, onPress);
        buttonVariants.set(accessibilityLabel, variant);
        return () => {
          buttons.delete(accessibilityLabel);
          buttonVariants.delete(accessibilityLabel);
        };
      });
      return null;
    },
    Text: Object.assign(Empty, { S: smallText, H3: Empty }),
  }));
  vi.doMock('styled-components/native', () => ({ default: { View: () => Container, ScrollView: () => Container } }));
  vi.doMock('react-native', () => ({
    Platform: { OS: os, Version: version, isTV },
    Modal: ({ children, onRequestClose }) => {
      back = onRequestClose;
      return children;
    },
    TVFocusGuideView: Container,
    useTVEventHandler: (handler) => {
      remote = handler;
    },
    useWindowDimensions: () => ({ width: 1200, height: 800 }),
    BackHandler: { addEventListener: () => ({ remove() {} }) },
  }));
  const gestures = {};
  const gesture = (name) => {
    const callbacks = { enabled: true };
    if (name !== 'pan') gestures[name] = callbacks;
    const chain = new Proxy(
      {},
      {
        get: (_, method) => (value) => {
          if (method === 'numberOfTaps' && value === 2) gestures.doubleTap = callbacks;
          if (method === 'activeOffsetX') gestures.swipe = callbacks;
          if (method === 'onChange') gestures.pan = callbacks;
          callbacks[method] = value;
          return chain;
        },
      }
    );
    return chain;
  };
  vi.doMock('react-native-gesture-handler', () => ({
    Gesture: {
      Pan: () => gesture('pan'),
      Pinch: () => gesture('pinch'),
      Tap: () => gesture('tap'),
      Race: vi.fn(),
      Exclusive: vi.fn(),
      Simultaneous: vi.fn(),
    },
    GestureDetector: Container,
    GestureHandlerRootView: Container,
  }));
  vi.doMock('react-native-worklets', () => ({ scheduleOnRN: (fn, ...args) => fn(...args) }));
  const transforms = new Set();
  let finishAnimation;
  vi.doMock('react-native-reanimated', () => ({
    default: { View: Container },
    useSharedValue: (value) => useRef({ value }).current,
    useAnimatedStyle: (read) => {
      useLayoutEffect(() => {
        transforms.add(read);
        return () => transforms.delete(read);
      }, [read]);
      return {};
    },
    cancelAnimation: vi.fn(),
    withTiming: (value, _config, finish) => {
      finishAnimation = finish;
      return value;
    },
    Easing: { out: vi.fn() },
  }));
  vi.doMock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({}) }));
  vi.doMock('react-i18next');
  const useQuery = ({ queryKey, enabled }) => {
    if (enabled !== false) enabledQueries(queryKey);
    return queryKey[0] === 'viewer-text' ? { isLoading: true } : query;
  };
  vi.doMock('@tanstack/react-query', () => ({
    useQuery,
    useQueries: ({ queries }) => queries.map(useQuery),
    useMutation: () => ({}),
  }));
  const client = {
    account: { id: 'a' },
    getAuthHeaders: () => ({ Authorization: 'Bearer session' }),
    photo: { info: vi.fn() },
  };
  vi.doMock('@/providers/ServerProvider', () => ({ useServerContext: () => ({ servers: [{ id: 's', client }] }) }));
  vi.doMock('expo-image', () => ({ Image: image }));
  vi.doMock('expo-video', () => ({ VideoView: video, useVideoPlayer: () => player }));
  vi.doMock('expo', () => ({
    requireNativeView: () => phoneImage,
    useEvent: () => null,
    useEventListener: (_, event, listener) => {
      listeners[event] = listener;
    },
  }));
  vi.doMock('../src/components/layout', () => ({ Row: Container, CompactStack: Container, ActionRow: Container }));
  vi.doMock('@/utils/viewer-slideshow-settings', () => ({ getSlideshowDurationSeconds: () => 5 }));
  vi.doMock('expo-keep-awake', () => ({ activateKeepAwakeAsync: async () => {}, deactivateKeepAwake: async () => {} }));
  for (const name of [
    '@/components/MarkdownContent',
    '@/lib/device-media-library',
    '@repo/shared/native/toast',
    'expo-file-system',
  ])
    vi.doMock(name, () => ({}));
  vi.doMock('../src/components/media/MediaViewerInfo', () => ({
    MediaViewerInfo: ({ imageSettings }) => imageSettings,
  }));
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
          onClose,
          presentation,
        })
      )
    );
  return {
    back: () => act(() => back()),
    onClose,
    player,
    video,
    finishVideo: () => act(() => listeners.playToEnd()),
    smallText,
    buttons,
    buttonVariants,
    storage,
    toggle,
    client,
    enabledQueries,
    requests,
    image,
    phoneImage,
    stage,
    loader,
    query,
    onIndexChange,
    press,
    render,
    gestures,
    finishSwipe: (finished) => act(() => finishAnimation(finished)),
    transform: () => [...transforms].map((read) => read().transform).find((t) => t?.some((v) => 'scale' in v)),
    tapImage: () => act(() => gestures.tap.onEnd({}, true)),
    swipeLeft: (success = true) => act(() => gestures.swipe.onEnd({ translationX: -600, velocityX: 0 }, success)),
    pinch: (scale, focalX = 600, focalY = 400) =>
      act(() => {
        const { pinch } = gestures;
        const event = { focalX, focalY, numberOfPointers: 2 };
        pinch.onStart({ ...event, scale: 1 });
        pinch.onUpdate({ ...event, scale });
        pinch.onEnd({ ...event, scale }, true);
      }),
    doubleTap: (x = 600, y = 400) => act(() => gestures.doubleTap.onEnd({ x, y }, true)),
  };
}

const photos = ['one', 'two', 'three'].map((mediaId) => ({ kind: 'media', serverId: 's', mediaId }));

it('resolves the selected item once for the controls and page', async () => {
  const { render, enabledQueries } = await mountViewer({ isTV: false });
  render([photos[0]], 0);
  expect(enabledQueries).toHaveBeenCalledExactlyOnceWith(['viewer-media', 's', 'a', 'one', undefined, undefined]);
});

it('does not request the next page when a second finger cancels a photo swipe', async () => {
  const viewer = await mountViewer({ isTV: false });
  const load = vi.fn();
  viewer.render([photos[0]], 0, load);
  const fail = vi.fn();
  act(() => {
    viewer.gestures.swipe.onStart({ translationX: -16 });
    viewer.gestures.swipe.onUpdate({ translationX: -600 });
  });
  for (const gesture of [viewer.gestures.tap, viewer.gestures.doubleTap, viewer.gestures.swipe]) {
    gesture.onTouchesDown({ numberOfTouches: 2 }, { fail });
  }
  expect(fail).toHaveBeenCalledTimes(3);
  viewer.swipeLeft(false);
  expect(load).not.toHaveBeenCalled();
});

it.each(['android', 'ios'])('keeps zoom local to the same phone photo on %s', async (os) => {
  const viewer = await mountViewer({ os, version: 35, isTV: false });
  const deviceItem = { id: 'local', platformAssetId: '23', uri: 'content://one', type: 'photo', filename: 'one.jpg' };
  const local = { kind: 'device-media', id: 'local', uri: deviceItem.uri, deviceItem, name: deviceItem.filename };
  viewer.render([local], 0);
  const preview = viewer.phoneImage.mock.lastCall[0];
  expect(preview.asset).toMatchObject({ preview: true, detail: false });
  act(() => preview.onPreviewSize({ nativeEvent: { width: 400, height: 800 } }));
  viewer.doubleTap(710, 300);
  expect(viewer.transform()).toEqual([{ translateX: 0 }, { translateY: 150 }, { scale: 2.5 }]);
  expect(viewer.phoneImage.mock.lastCall[0].asset.detail).toBe(true);
  viewer.render([photos[0], local], 1);
  expect(viewer.transform()[2].scale).toBe(2.5);
  expect(viewer.enabledQueries).not.toHaveBeenCalled();
  expect(viewer.image).not.toHaveBeenCalled();
  viewer.doubleTap();
  expect(viewer.transform()[2].scale).toBe(1);
  expect(viewer.phoneImage.mock.lastCall[0].asset.detail).toBe(false);
});

it('honors a moving pinch center, ignores the lifted finger and limits magnification in Files', async () => {
  const viewer = await mountViewer({ isTV: false, presentation: 'screen' });
  const files = ['first', 'second'].map((name) => ({
    kind: 'file',
    serverId: 's',
    groupId: 'g',
    fileUri: name + '.jpg',
  }));
  viewer.render(files, 0);
  const [first, second] = viewer.image.mock.calls.map(([props]) => props);
  act(() => {
    first.onLoad({ source: { width: 1200, height: 800 } });
    second.onLoad({ source: { width: 400, height: 800 } });
  });
  const { pinch } = viewer.gestures;
  act(() => {
    pinch.onStart({ focalX: 400, focalY: 350 });
    pinch.onUpdate({ focalX: 500, focalY: 400, numberOfPointers: 2, scale: 6 });
    pinch.onUpdate({ focalX: 10, focalY: 15, numberOfPointers: 1, scale: 6 });
    pinch.onEnd({}, true);
  });
  expect(viewer.transform()).toEqual([{ translateX: 900 }, { translateY: 250 }, { scale: 5 }]);
  viewer.render(files, 1);
  expect(viewer.transform()[2].scale).toBe(1);
  expect(viewer.gestures.swipe.enabled).toBe(true);
  viewer.doubleTap(780, 400);
  expect(viewer.transform()).toEqual([{ translateX: 0 }, { translateY: 0 }, { scale: 2.5 }]);
});

it('keeps navigation and toolbar controls on a contrasting surface over photos', async () => {
  const viewer = await mountViewer({ isTV: false });
  viewer.render(photos, 0);
  for (const label of ['viewer.previous', 'viewer.next', 'viewer.info', 'viewer.close']) {
    expect(viewer.buttonVariants.get(label), label).toBe('tertiary');
  }
});

it('zooms around the fingers and clamps a wide photo to its visible edges before restoring paging', async () => {
  const viewer = await mountViewer({ isTV: false });
  const load = vi.fn();
  viewer.render([photos[0]], 0, load);
  act(() => viewer.image.mock.lastCall[0].onLoad({ source: { width: 2400, height: 600 } }));
  viewer.pinch(2, 900, 300);
  expect(viewer.transform()).toEqual([{ translateX: -300 }, { translateY: 0 }, { scale: 2 }]);
  expect(viewer.gestures.swipe.enabled).toBe(false);
  expect(viewer.gestures.pan.enabled).toBe(true);
  act(() => viewer.gestures.pan.onChange({ changeX: 1500, changeY: 500 }));
  expect(viewer.transform()).toEqual([{ translateX: 600 }, { translateY: 0 }, { scale: 2 }]);
  expect(load).not.toHaveBeenCalled();
  expect(viewer.buttons.has('viewer.next')).toBe(true);
  viewer.pinch(0.25);
  expect(viewer.transform()).toEqual([{ translateX: 0 }, { translateY: 0 }, { scale: 1 }]);
  expect(viewer.gestures.swipe.enabled).toBe(true);
  viewer.swipeLeft();
  expect(load).toHaveBeenCalledOnce();
});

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
  thumbHash: 'blur-1',
};

const serverPhotos = photos.map((photo) => ({
  ...photo,
  gallery: {
    ...gallery,
    id: photo.mediaId,
    name: photo.mediaId + '.jpg',
    previewPath: '/' + photo.mediaId + '/preview',
    imagePath: '/' + photo.mediaId + '/file',
  },
}));
const preview = (id) => 'https://example.test/' + id + '/preview';
const original = (id) => 'https://example.test/' + id + '/file';
const displayPreview = (viewer, id) =>
  act(() => viewer.image.mock.calls.find(([p]) => p.source.uri === preview(id))[0].onDisplay());

it.each(['android', 'ios', 'web'])('opens only the selected remote Gallery preview on %s', async (os) => {
  const { render, requests, enabledQueries } = await mountViewer({ os, isTV: false });
  render(serverPhotos, 1);
  render(
    serverPhotos.map((item) => ({ ...item, gallery: { ...item.gallery } })),
    1
  );
  expect(requests).toEqual([preview('two')]);
  expect(enabledQueries).not.toHaveBeenCalled();
});

it.each(['android', 'ios', 'web'])(
  'switches the current Gallery image in place and remembers the choice on %s',
  async (os) => {
    const viewer = await mountViewer({ os, isTV: false });
    viewer.render(serverPhotos, 1);
    act(() => viewer.buttons.get('viewer.info')());
    expect(viewer.toggle.mock.lastCall[0].checked).toBe(false);
    await act(async () => viewer.toggle.mock.lastCall[0].onValueChange(true));
    expect(viewer.toggle.mock.lastCall[0].checked).toBe(true);
    expect(viewer.requests).toEqual([preview('two'), original('two')]);
    expect(viewer.onIndexChange).not.toHaveBeenCalled();
    expect(viewer.onClose).not.toHaveBeenCalled();
    expect(viewer.storage.set).toHaveBeenCalledExactlyOnceWith('viewer-show-originals', 'true');
    viewer.render(serverPhotos, null);
    viewer.render(serverPhotos, 2);
    expect(viewer.requests.at(-1)).toBe(original('three'));
    act(() => viewer.buttons.get('viewer.info')());
    await act(async () => viewer.toggle.mock.lastCall[0].onValueChange(false));
    expect(viewer.requests.at(-1)).toBe(preview('three'));
    expect(viewer.storage.set).toHaveBeenLastCalledWith('viewer-show-originals', 'false');
  }
);

it('restores the device preference across accounts and keeps converted camera previews usable', async () => {
  const saved = new Map([['viewer-show-originals', 'true']]);
  const viewer = await mountViewer({ os: 'web', saved });
  viewer.render(serverPhotos, 0);
  expect(viewer.requests).toEqual([original('one')]);
  viewer.client.account = { id: 'b' };
  const photo = { ...serverPhotos[1], gallery: { ...serverPhotos[1].gallery, accountId: 'b' } };
  viewer.render([photo], 0);
  expect(viewer.requests.at(-1)).toBe(original('two'));
  viewer.render([{ ...photo, gallery: { ...photo.gallery, name: 'two.nef' } }], 0);
  expect(viewer.requests.at(-1)).toBe(preview('two'));
  act(() => viewer.buttons.get('viewer.info')());
  expect(viewer.toggle.mock.lastCall[0]).toMatchObject({ checked: true, info: 'viewer.convertedPreview' });
  expect(viewer.storage.set).not.toHaveBeenCalled();
});

it('keeps phone images local in original mode and uses the authorized original only on local failure', async () => {
  const viewer = await mountViewer({ isTV: false, version: 35, saved: new Map([['viewer-show-originals', 'true']]) });
  const deviceItem = { id: 'local', uri: 'content://one', filename: 'one.jpg', type: 'photo' };
  viewer.render([{ ...photos[0], gallery: { ...gallery, deviceId: 'local', deviceItem } }], 0);
  expect(viewer.phoneImage.mock.lastCall[0].asset.detail).toBe(true);
  expect(viewer.requests).toEqual([]);
  act(() => viewer.phoneImage.mock.lastCall[0].onError());
  expect(viewer.requests).toEqual([gallery.baseUrl + gallery.imagePath]);
});

it('switches tokenized image URLs without replacing the selected item', async () => {
  const viewer = await mountViewer({ os: 'web' });
  Object.assign(viewer.query.data, { uri: 'file?viewerToken=one', previewUri: 'preview?viewerToken=one' });
  viewer.render([photos[0]], 0);
  expect(viewer.image.mock.lastCall[0].source).toEqual({ uri: 'preview?viewerToken=one' });
  act(() => viewer.buttons.get('viewer.info')());
  await act(async () => viewer.toggle.mock.lastCall[0].onValueChange(true));
  expect(viewer.image.mock.lastCall[0].source).toEqual({ uri: 'file?viewerToken=one' });
  expect(viewer.onIndexChange).not.toHaveBeenCalled();
});

it('keeps the previous image and switch value if local storage rejects the change', async () => {
  const viewer = await mountViewer({ os: 'web' });
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  const toast = await import('@/lib/toast');
  const notify = vi.spyOn(toast.toast, 'error').mockImplementation(() => {});
  try {
    viewer.storage.set.mockRejectedValueOnce(new Error('Unavailable'));
    viewer.render(serverPhotos, 1);
    act(() => viewer.buttons.get('viewer.info')());
    await act(async () => viewer.toggle.mock.lastCall[0].onValueChange(true));
    expect(viewer.toggle.mock.lastCall[0]).toMatchObject({ checked: false, disabled: false });
    expect(viewer.requests).toEqual([preview('two')]);
    expect(notify).toHaveBeenCalledWith('settingsSaveFailed', 'settings.saveFailed');
  } finally {
    error.mockRestore();
    notify.mockRestore();
  }
});

it('loads only the requested original when previews are disabled and the user clicks Next', async () => {
  const viewer = await mountViewer({ os: 'web' });
  const originals = serverPhotos.map(({ gallery, ...photo }) => ({
    ...photo,
    gallery: { ...gallery, previewPath: gallery.imagePath, thumbHash: undefined },
  }));
  viewer.render(originals, 1);
  expect(viewer.requests).toEqual(['https://example.test/two/file']);
  act(() => viewer.buttons.get('viewer.next')());
  expect(viewer.onIndexChange).toHaveBeenCalledWith(2);
  viewer.render(originals, 2);
  expect(viewer.requests).toEqual(['https://example.test/two/file', 'https://example.test/three/file']);
});

it('starts the incoming preview during the swipe and keeps it mounted through selection and reversal', async () => {
  const viewer = await mountViewer({ isTV: false });
  viewer.onIndexChange.mockImplementation((index) => viewer.render(serverPhotos, index));
  viewer.render(serverPhotos, 1);
  displayPreview(viewer, 'two');
  expect(viewer.requests).toEqual([preview('two')]);
  act(() => {
    viewer.gestures.swipe.onStart({ translationX: -16 });
    viewer.gestures.swipe.onUpdate({ translationX: -80 });
  });
  expect(viewer.requests).toEqual([preview('two'), preview('three')]);
  expect(viewer.onIndexChange).not.toHaveBeenCalled();
  viewer.swipeLeft();
  viewer.finishSwipe(true);
  expect(viewer.onIndexChange).toHaveBeenCalledExactlyOnceWith(2);
  displayPreview(viewer, 'three');
  viewer.render(serverPhotos, 1);
  expect(viewer.requests).toEqual([preview('two'), preview('three')]);
});

it('drops an interrupted swipe target without loading the other server neighbor from a phone photo', async () => {
  const viewer = await mountViewer({ isTV: false, version: 35 });
  const deviceItem = { id: 'local', uri: 'content://two', filename: 'two.jpg', type: 'photo' };
  const pair = { ...serverPhotos[1], gallery: { ...serverPhotos[1].gallery, deviceId: 'local', deviceItem } };
  viewer.render([serverPhotos[0], pair, serverPhotos[2]], 1);
  expect(viewer.requests).toEqual([]);
  act(() => viewer.gestures.swipe.onStart({ translationX: -16 }));
  expect(viewer.requests).toEqual([preview('three')]);
  viewer.swipeLeft();
  viewer.finishSwipe(false);
  expect(viewer.onIndexChange).not.toHaveBeenCalled();
  viewer.image.mockClear();
  viewer.render([serverPhotos[0], pair, serverPhotos[2]], 1);
  expect(viewer.image).not.toHaveBeenCalled();
});

it('follows changes of swipe direction and cancels without turning a page', async () => {
  const viewer = await mountViewer({ isTV: false });
  viewer.render(serverPhotos, 1);
  act(() => {
    viewer.gestures.swipe.onStart({ translationX: 16 });
    viewer.gestures.swipe.onUpdate({ translationX: 100 });
  });
  expect(viewer.requests).toEqual([preview('two'), preview('one')]);
  act(() => viewer.gestures.swipe.onUpdate({ translationX: -90 }));
  expect(viewer.requests).toEqual([preview('two'), preview('one'), preview('three')]);
  viewer.swipeLeft(false);
  expect(viewer.onIndexChange).not.toHaveBeenCalled();
});

it('waits for the displayed web slide before warming just the next photo', async () => {
  const viewer = await mountViewer({ os: 'web' });
  viewer.render(serverPhotos, 1);
  document.fullscreenElement = {};
  act(() => viewer.buttons.get('viewer.play')());
  expect(viewer.requests).toEqual([preview('two')]);
  displayPreview(viewer, 'two');
  expect(viewer.requests).toEqual([preview('two'), preview('three')]);
  displayPreview(viewer, 'three');
  viewer.render(serverPhotos, 2, vi.fn());
  expect(viewer.requests).toEqual([preview('two'), preview('three')]);
  viewer.render(serverPhotos, 2);
  expect(viewer.requests).toEqual([preview('two'), preview('three'), preview('one')]);
});

it.each(['web', 'android'])('leaves adjacent Gallery videos idle until selection on %s', async (os) => {
  const viewer = await mountViewer({ os, isTV: false });
  const items = [serverPhotos[0], clip];
  viewer.query.data = { ...viewer.query.data, kind: 'video', name: 'clip.mp4' };
  viewer.render(items, 0);
  if (os === 'web') {
    document.fullscreenElement = {};
    act(() => viewer.buttons.get('viewer.play')());
    displayPreview(viewer, 'one');
  } else act(() => viewer.gestures.swipe.onUpdate({ translationX: -60 }));
  expect(viewer.video).not.toHaveBeenCalled();
  expect(viewer.enabledQueries).not.toHaveBeenCalled();
  viewer.render(items, 1);
  expect(viewer.video).toHaveBeenCalled();
});

it('zooms a web Gallery preview under the pointer and returns to fit for a slideshow', async () => {
  const viewer = await mountViewer({ os: 'web' });
  viewer.render([{ ...photos[0], gallery }], 0);
  act(() => viewer.image.mock.lastCall[0].onLoad({ source: { width: 1200, height: 800 } }));
  const wheel = Object.assign(new Event('wheel', { cancelable: true }), {
    clientX: 740,
    clientY: 320,
    deltaY: -100,
    deltaMode: 0,
    ctrlKey: true,
  });
  act(() => {
    viewer.stage.dispatchEvent(wheel);
  });
  expect(wheel.defaultPrevented).toBe(true);
  expect(viewer.transform()[0].translateX).toBeCloseTo(100 * (1 - Math.E));
  expect(viewer.transform()[1].translateY).toBeCloseTo(100 * (Math.E - 1));
  viewer.doubleTap();
  expect(viewer.transform()[2].scale).toBe(1);
  viewer.doubleTap();
  expect(viewer.transform()[2].scale).toBe(2.5);
  document.fullscreenElement = {};
  act(() => viewer.buttons.get('viewer.play')());
  expect(viewer.transform()[2].scale).toBe(1);
  expect(viewer.gestures.pinch.enabled).toBe(false);
  expect(viewer.gestures.doubleTap.enabled).toBe(false);
  expect(viewer.gestures.tap.enabled).toBe(true);
});

it.each(['web', 'android', 'ios'])(
  'keeps a single light filename when navigating right in dark mode on %s',
  async (os) => {
    const viewer = await mountViewer({ os, isTV: false });
    const items = [
      { ...photos[0], gallery },
      { ...photos[1], gallery: { ...gallery, id: 'two', name: 'two.jpg', previewPath: '/two' } },
    ];
    viewer.render(items, 0);
    expect(viewer.smallText.mock.lastCall[0]).toMatchObject({ children: 'one.jpg', color: darkColors.text.light });
    viewer.smallText.mockClear();
    act(() => viewer.buttons.get('viewer.next')());
    viewer.render(items, 1);
    const [incoming] = viewer.image.mock.calls.find(([p]) => p.source.uri === 'https://example.test/two');
    if (os === 'web') {
      expect(incoming).toMatchObject({ accessibilityLabel: '', role: 'img', 'aria-label': 'two.jpg' });
    } else {
      expect(incoming.accessibilityLabel).toBe('two.jpg');
    }
    act(() => incoming.onDisplay());
    expect(viewer.smallText).toHaveBeenCalled();
    for (const [props] of viewer.smallText.mock.calls) {
      expect(props).toMatchObject({ children: 'two.jpg', color: darkColors.text.light });
    }
  }
);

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

it.each(['android', 'ios', 'web'])(
  'starts only the authorized Gallery preview and uses a local placeholder on %s',
  async (os) => {
    const { render, image, enabledQueries } = await mountViewer({ os, isTV: false });
    render([{ ...photos[0], gallery }], 0);
    const [tile, preview] = image.mock.calls.map(([props]) => props);
    expect(tile.source).toEqual({ thumbhash: gallery.thumbHash });
    expect(image).toHaveBeenCalledTimes(2);
    if (os === 'web') expect(image.readFromCacheAsync).not.toHaveBeenCalled();
    expect(preview.source).toMatchObject({ uri: 'https://example.test/preview?v=4', headers: gallery.headers });
    expect(preview.source.cacheKey).toContain('version-1');
    expect(preview.source.cacheKey).not.toContain('transfer-1');
    expect(enabledQueries).not.toHaveBeenCalled();
    image.mockClear();
    act(() => preview.onDisplay());
    expect(image.mock.calls.map(([{ source }]) => source.uri)).toEqual([preview.source.uri]);
  }
);

it('keeps the web ThumbHash until the browser has decoded the preview', async () => {
  const { render, image, requests } = await mountViewer({ os: 'web' });
  const decoded = Promise.withResolvers();
  HTMLImageElement.prototype.decode = () => decoded.promise;
  const items = [serverPhotos[0]];
  render(items, 0);
  const [tile, photo] = image.mock.calls.map(([props]) => props);
  act(() => photo.onDisplay());
  image.mockClear();
  render(items, 0);
  expect(image.mock.calls.map(([{ source }]) => source)).toContainEqual(tile.source);
  expect(tile.loading).toBe('eager');
  expect(photo.loading).toBe('eager');
  image.mockClear();
  await act(async () => decoded.resolve());
  expect(image.mock.calls.map(([{ source }]) => source)).toEqual([photo.source]);
  expect(requests).toEqual([preview('one')]);
});

it('retains a downloaded web preview during a quick reversal while decoding', async () => {
  const viewer = await mountViewer({ os: 'web' });
  const decoded = Promise.withResolvers();
  HTMLImageElement.prototype.decode = () => decoded.promise;
  viewer.render(serverPhotos, 0);
  displayPreview(viewer, 'one');
  viewer.render(serverPhotos, 1);
  viewer.render(serverPhotos, 0);
  await act(async () => decoded.resolve());
  expect(viewer.requests).toEqual([preview('one'), preview('two')]);
});

it('reuses the versioned native grid image from cache without sending a thumbnail request', async () => {
  const { render, image } = await mountViewer({ isTV: false });
  const tile = { width: 300, height: 200 };
  image.readFromCacheAsync.mockResolvedValue(tile);
  await act(async () => {
    render([{ ...photos[0], gallery }], 0);
  });
  expect(image.readFromCacheAsync).toHaveBeenCalledExactlyOnceWith(
    JSON.stringify(['thumbnail', 's', 'a', 'https://example.test/thumbnail', 'tile-1'])
  );
  expect(image.mock.lastCall[0].source).toBe(tile);
  expect(image.mock.calls.flatMap(([{ source }]) => source.uri ?? [])).toEqual(['https://example.test/preview?v=4']);
});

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

const clip = { ...photos[1], gallery: { ...gallery, id: 'two', name: 'clip.mp4' } };
const playlist = [photos[0], clip, photos[2]];

it.each(['android', 'web'])('keeps native controls and honors player error events on %s outside TV', async (os) => {
  const viewer = await mountViewer({ os, isTV: false });
  viewer.query.data = { ...viewer.query.data, kind: 'video', name: 'clip.mp4' };
  viewer.render([photos[0]], 0);
  expect(viewer.video.mock.lastCall[0].nativeControls).toBe(true);
  expect(viewer.gestures.pinch.enabled).toBe(false);
  expect(viewer.gestures.doubleTap.enabled).toBe(false);
  expect(viewer.gestures.pan.enabled).toBe(false);
  expect(viewer.buttons.has('viewer.seekForward')).toBe(false);
  const [, notify] = viewer.player.addListener.mock.lastCall;
  // On web the event precedes the change to player.status.
  viewer.video.mockClear();
  act(() => notify({ status: 'error' }));
  expect(viewer.video).not.toHaveBeenCalled();
});

it('only mounts the current TV video and separates D-pad seeking, playback and Back from file navigation', async () => {
  const viewer = await mountViewer();
  const { player, video, press, back, buttons, onClose, onIndexChange } = viewer;
  viewer.render(playlist, 0);
  expect(video).not.toHaveBeenCalled();
  viewer.render(playlist, 1);
  expect(video.mock.lastCall[0].nativeControls).toBe(false);
  press('select');
  expect(player.play).toHaveBeenCalledOnce();
  press('down');
  press('right');
  expect(onIndexChange).not.toHaveBeenCalled();
  act(() => buttons.get('viewer.seekForward')());
  press('rewind');
  expect(player.seekBy.mock.calls).toEqual([[10], [-10]]);
  player.pause.mockClear();
  back();
  expect(player.pause).not.toHaveBeenCalled();
  back();
  expect(player.pause).toHaveBeenCalledOnce();
  expect(onClose).not.toHaveBeenCalled();
  back();
  expect(onClose).toHaveBeenCalledOnce();
});

it('waits for the video to finish in a slideshow and resets to paused on manual navigation', async () => {
  const viewer = await mountViewer();
  vi.useFakeTimers();
  try {
    viewer.render(playlist, 1);
    act(() => viewer.buttons.get('viewer.play')());
    act(() => {
      vi.advanceTimersByTime(6000);
    });
    expect(viewer.onIndexChange).not.toHaveBeenCalled();
    viewer.finishVideo();
    expect(viewer.onIndexChange).toHaveBeenCalledExactlyOnceWith(2);
    viewer.render(playlist, 2);
    viewer.back();
    viewer.press('left');
    viewer.player.pause.mockClear();
    viewer.render(playlist, 1);
    expect(viewer.player.pause).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});

it.each(['early error', 'unsupported video track'])('recovers from %s during a TV slideshow', async (failure) => {
  const viewer = await mountViewer();
  vi.useFakeTimers();
  try {
    viewer.render(playlist, 0);
    act(() => viewer.buttons.get('viewer.play')());
    if (failure === 'early error') {
      viewer.player.addListener.mockImplementationOnce(() => {
        viewer.player.status = 'error';
        return { remove() {} };
      });
    } else {
      viewer.player.availableVideoTracks = [{ isSupported: false }];
    }
    viewer.render(playlist, 1);
    viewer.press('down');
    expect(viewer.buttons.has('viewer.seekForward')).toBe(false);
    expect(viewer.buttons.has('saveShare')).toBe(false);
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(viewer.onIndexChange).toHaveBeenCalledExactlyOnceWith(2);
  } finally {
    vi.useRealTimers();
  }
});

it('dismisses TV controls, then stops the slideshow, then closes the viewer on Back', async () => {
  const viewer = await mountViewer();
  vi.useFakeTimers();
  try {
    viewer.render(photos, 0);
    act(() => viewer.buttons.get('viewer.play')());
    viewer.press('down');
    expect(viewer.buttons.has('viewer.pause')).toBe(true);
    viewer.back();
    expect(viewer.buttons.size).toBe(0);
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(viewer.onIndexChange).toHaveBeenCalledExactlyOnceWith(1);
    viewer.render(photos, 1);
    viewer.back();
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(viewer.onIndexChange).toHaveBeenCalledOnce();
    expect(viewer.onClose).not.toHaveBeenCalled();
    viewer.back();
    expect(viewer.onClose).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});

it('keeps the TV interval when Gallery refreshes the same photo', async () => {
  const viewer = await mountViewer();
  vi.useFakeTimers();
  try {
    viewer.render([{ ...photos[0], gallery }, photos[1]], 0);
    act(() => viewer.buttons.get('viewer.play')());
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    viewer.render([{ ...photos[0], gallery: { ...gallery } }, photos[1]], 0);
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(viewer.onIndexChange).toHaveBeenCalledExactlyOnceWith(1);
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
