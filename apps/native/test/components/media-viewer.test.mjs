import { act, createElement, useLayoutEffect, useRef } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { darkColors } from '../../../shared/src/config/colors';
import { Icon, theme } from '../fixtures/theme.mjs';
import { advance, createTestRoot, gestureBuilder, trackComponent, trackControls } from '../fixtures/react-root.mjs';

afterEach(() => vi.useRealTimers());

function mockViewerGestures(Container) {
  const gestures = {};
  const gesture = (name) => {
    const builder = gestureBuilder((method, value) => {
      if (method === 'numberOfTaps' && value === 2) gestures.doubleTap = builder.callbacks;
      if (method === 'activeOffsetX') gestures.swipe = builder.callbacks;
      if (method === 'onChange') gestures.pan = builder.callbacks;
    });
    if (name !== 'pan') gestures[name] = builder.callbacks;
    return builder;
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
  return {
    gestures,
    finishSwipe: (finished) => act(() => finishAnimation(finished)),
    transform: () => [...transforms].map((read) => read().transform).find((t) => t?.some((v) => 'scale' in v)),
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

function mockViewerMedia() {
  const requests = [];
  const image = trackComponent(({ source }) => {
    // Expo web fetches authenticated sources on mount or when their identity changes.
    useLayoutEffect(() => {
      if (source?.headers) requests.push(source.uri);
    }, [source]);
    return null;
  });
  image.readFromCacheAsync = vi.fn().mockResolvedValue(null);
  const phoneImage = trackComponent();
  const video = trackComponent();
  const listeners = {};
  const player = {
    currentTime: 0,
    duration: 24,
    status: 'readyToPlay',
    availableVideoTracks: [{ isSupported: true }],
    play: vi.fn(),
    pause: vi.fn(),
    replay: vi.fn(),
    seekBy: vi.fn(),
    addListener: vi.fn((event, listener) => {
      listeners[event] = listener;
      return { remove: () => delete listeners[event] };
    }),
  };

  vi.doMock('expo-image', () => ({ Image: image }));
  vi.doMock('expo-video', () => ({ VideoView: video, useVideoPlayer: () => player }));
  vi.doMock('expo', () => ({
    requireNativeView: () => phoneImage,
    useEvent: () => null,
    useEventListener: (_, event, listener) => {
      listeners[event] = listener;
    },
  }));
  return {
    player,
    video,
    finishVideo: () => act(() => listeners.playToEnd()),
    failVideo: () => act(() => listeners.statusChange({ status: 'error' })),
    requests,
    image,
    imageAt: (uri) => image.all().find(({ source }) => source.uri === uri),
    phoneImage,
  };
}

async function mountViewer({
  os = 'android',
  version,
  isTV = os !== 'web',
  presentation = 'modal',
  saved = new Map(),
} = {}) {
  const root = createTestRoot(() => vi.resetModules());
  if (os === 'web') {
    vi.stubGlobal('window', Object.assign(new EventTarget(), window, { location: { search: isTV ? '?tv=1' : '' } }));
    vi.stubGlobal('document', Object.assign(new EventTarget(), { body: { style: { overflow: 'auto' } } }));
    vi.stubGlobal('HTMLImageElement', class {});
  }
  const Container = ({ children }) => children;
  vi.doMock('expo-blur', () => ({ BlurTargetView: Container }));
  const touch = mockViewerGestures(Container);
  const playback = mockViewerMedia();
  const Empty = () => null;
  const { Control: Button, get: button, press: click } = trackControls();
  const toggle = trackComponent();
  const pointer = trackComponent(Container);
  const storage = {
    getSync: (key) => saved.get(key) ?? null,
    set: vi.fn(async (key, value) => saved.set(key, value)),
  };
  vi.doMock('@/utils/storage', () => ({ storage }));
  let remote;
  let backHandler;
  const menu = { enableTVMenuKey: vi.fn(), disableTVMenuKey: vi.fn() };
  const modal = trackComponent(Container);
  const onClose = vi.fn();
  const media = { kind: 'image', name: 'image.jpg', getHeaders: () => ({}) };
  const query = { data: media };
  const loader = trackComponent();
  const enabledQueries = vi.fn();
  const smallText = trackComponent();
  vi.doMock('@repo/shared/native', async () => ({
    ...(await import('../../../shared/src/components/tv-focus.tsx')),
    ...(await import('../../../shared/src/components/full-screen-modal')),
    Loader: loader,
    theme: { ...theme, colors: darkColors },
    useThemeColors: () => darkColors,
    Icon,
    SideDrawer: ({ panel, open }) => open && panel,
    Switch: toggle,
    Button,
    IconButton: Button,
    Text: Object.assign(Empty, { S: smallText, H3: Empty }),
  }));
  vi.doMock('styled-components/native', () => ({ default: { View: () => Container, ScrollView: () => Container } }));
  vi.doMock('react-native', () => ({
    Pressable: pointer,
    Platform: { OS: os, Version: version, isTV: os !== 'web' && isTV },
    Modal: modal,
    View: Container,
    TVFocusGuideView: Container,
    useTVEventHandler: (handler) => {
      remote = handler;
    },
    useWindowDimensions: () => ({ width: 1200, height: 800 }),
    TVEventControl: menu,
    BackHandler: {
      addEventListener: (_, fn) => {
        backHandler = fn;
        return {
          remove() {
            backHandler = undefined;
          },
        };
      },
    },
  }));
  vi.doMock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({}) }));
  vi.doMock('react-i18next');
  const useQuery = ({ queryKey, enabled }) => {
    if (enabled !== false) enabledQueries(queryKey);
    if (queryKey[0] === 'viewer-file') return { data: { ...media, uri: queryKey[4] } };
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
  };
  vi.doMock('@/providers/ServerProvider', () => ({ useServerContext: () => ({ servers: [{ id: 's', client }] }) }));
  vi.doMock('@/components/layout', () => ({ Row: Container, CompactStack: Container, ActionRow: Container }));
  vi.doMock('@/utils/viewer-slideshow-settings', () => ({ getSlideshowDurationSeconds: () => 5 }));
  vi.doMock('expo-keep-awake', () => ({ activateKeepAwakeAsync: async () => {}, deactivateKeepAwake: async () => {} }));
  for (const name of [
    '@/components/MarkdownContent',
    '@/lib/device-media-library',
    '@repo/shared/native/toast',
    'expo-file-system',
  ])
    vi.doMock(name, () => ({}));
  vi.doMock('@/components/media/MediaViewerInfo', () => ({
    MediaViewerInfo: ({ imageSettings }) => imageSettings,
  }));
  const { MediaViewer } = await import('@/components/media/MediaViewer');
  const { AppleTVViewerHost } = await import('@/tv/apple');
  const onIndexChange = vi.fn();
  const press = (eventType) => act(() => remote({ eventType, eventKeyAction: 1 }));
  const render = (items, index, onLoadMore) =>
    root.render(
      createElement(
        os === 'ios' && isTV ? AppleTVViewerHost : Container,
        null,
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
    ...touch,
    ...playback,
    modal,
    menu,
    back: () =>
      act(() => {
        if (os === 'ios' && isTV) backHandler();
        else modal.current().onRequestClose();
      }),
    onClose,
    smallText,
    button,
    controls: Button.all,
    pointer,
    click,
    storage,
    toggle,
    showOriginals: (show) => act(async () => toggle.current().onValueChange(show)),
    client,
    enabledQueries,
    loader,
    query,
    onIndexChange,
    press,
    render,
  };
}

const photos = ['one', 'two', 'three'].map((mediaId) => ({ kind: 'media', serverId: 's', mediaId }));

it('names the full-screen dialog and locks page scrolling only while the viewer is open', async () => {
  const viewer = await mountViewer({ os: 'web' });
  viewer.render(photos, 0);
  expect(viewer.modal.current().accessibilityLabel).toBe('image.jpg');
  expect(document.body.style.overflow).toBe('hidden');
  viewer.render([], 0);
  expect(document.body.style.overflow).toBe('auto');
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
  const local = { kind: 'device-media', deviceItem };
  viewer.render([local], 0);
  const preview = viewer.phoneImage.current();
  expect(preview.asset).toMatchObject({ preview: true, detail: false });
  act(() => preview.onPreviewSize({ nativeEvent: { width: 400, height: 800 } }));
  viewer.doubleTap(710, 300);
  expect(viewer.transform()).toEqual([{ translateX: 0 }, { translateY: 150 }, { scale: 2.5 }]);
  expect(viewer.phoneImage.current().asset.detail).toBe(true);
  viewer.render([photos[0], local], 1);
  expect(viewer.transform()[2].scale).toBe(2.5);
  expect(viewer.enabledQueries).not.toHaveBeenCalled();
  expect(viewer.image.all()).toHaveLength(0);
  viewer.doubleTap();
  expect(viewer.transform()[2].scale).toBe(1);
  expect(viewer.phoneImage.current().asset.detail).toBe(false);
});

it('honors a moving pinch center, ignores the lifted finger and limits magnification in Files', async () => {
  const viewer = await mountViewer({ isTV: false, presentation: 'screen' });
  const files = ['first', 'second'].map((name) => ({
    kind: 'file',
    serverId: 's',
    shelfId: 'g',
    fileUri: name + '.jpg',
  }));
  viewer.render(files, 0);
  act(() => {
    viewer.imageAt('first.jpg').onLoad({ source: { width: 1200, height: 800 } });
    viewer.imageAt('second.jpg').onLoad({ source: { width: 400, height: 800 } });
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

it('zooms around the fingers and clamps a wide photo to its visible edges before restoring paging', async () => {
  const viewer = await mountViewer({ isTV: false });
  const load = vi.fn();
  viewer.render([photos[0]], 0, load);
  act(() => viewer.image.current().onLoad({ source: { width: 2400, height: 600 } }));
  viewer.pinch(2, 900, 300);
  expect(viewer.transform()).toEqual([{ translateX: -300 }, { translateY: 0 }, { scale: 2 }]);
  expect(viewer.gestures.swipe.enabled).toBe(false);
  expect(viewer.gestures.pan.enabled).toBe(true);
  act(() => viewer.gestures.pan.onChange({ changeX: 1500, changeY: 500 }));
  expect(viewer.transform()).toEqual([{ translateX: 600 }, { translateY: 0 }, { scale: 2 }]);
  expect(load).not.toHaveBeenCalled();
  expect(viewer.button('viewer.next')).toBeDefined();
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

const galleryPreview = 'https://example.test/preview?v=4';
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
const displayPreview = (viewer, id) => act(() => viewer.imageAt(preview(id)).onDisplay());

it.each(['android', 'web'])(
  'loads just the selected Gallery preview and remembers switching to originals on %s',
  async (os) => {
    const viewer = await mountViewer({ os, isTV: false });
    viewer.render([serverPhotos[1]], 0);
    const { source } = viewer.imageAt(preview('two'));
    expect(source.headers).toEqual(gallery.headers);
    expect(source.cacheKey).toContain(gallery.contentVersion);
    expect(source.cacheKey).not.toContain(gallery.version);
    if (os === 'web') expect(viewer.image.readFromCacheAsync).not.toHaveBeenCalled();
    expect(viewer.image.all()).toContainEqual(expect.objectContaining({ source: { thumbhash: gallery.thumbHash } }));
    displayPreview(viewer, 'two');
    expect(viewer.image.current().source).toEqual(source);
    viewer.render(structuredClone(serverPhotos), 1);
    expect(viewer.requests).toEqual([preview('two')]);
    expect(viewer.enabledQueries).not.toHaveBeenCalled();
    await viewer.click('viewer.info');
    expect(viewer.toggle.current().checked).toBe(false);
    await viewer.showOriginals(true);
    expect(viewer.toggle.current().checked).toBe(true);
    expect(viewer.requests).toEqual([preview('two'), original('two')]);
    expect(viewer.onIndexChange).not.toHaveBeenCalled();
    expect(viewer.onClose).not.toHaveBeenCalled();
    expect(viewer.storage.set).toHaveBeenCalledExactlyOnceWith('viewer-show-originals', 'true');
    viewer.render(serverPhotos, null);
    viewer.render(serverPhotos, 2);
    expect(viewer.requests.at(-1)).toBe(original('three'));
    await viewer.click('viewer.info');
    await viewer.showOriginals(false);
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
  await viewer.click('viewer.info');
  expect(viewer.toggle.current()).toMatchObject({ checked: true, info: 'viewer.convertedPreview' });
  expect(viewer.storage.set).not.toHaveBeenCalled();
});

it('keeps phone images local in original mode and uses the authorized original only on local failure', async () => {
  const viewer = await mountViewer({ isTV: false, version: 35, saved: new Map([['viewer-show-originals', 'true']]) });
  const deviceItem = { id: 'local', uri: 'content://one', filename: 'one.jpg', type: 'photo' };
  viewer.render([{ ...photos[0], gallery: { ...gallery, deviceId: 'local', deviceItem } }], 0);
  expect(viewer.phoneImage.current().asset.detail).toBe(true);
  expect(viewer.requests).toEqual([]);
  act(() => viewer.phoneImage.current().onError());
  expect(viewer.requests).toEqual([gallery.baseUrl + gallery.imagePath]);
});

it('switches tokenized image URLs without replacing the selected item', async () => {
  const viewer = await mountViewer({ os: 'web' });
  Object.assign(viewer.query.data, { uri: 'file?viewerToken=one', previewUri: 'preview?viewerToken=one' });
  viewer.render([photos[0]], 0);
  expect(viewer.image.current().source).toEqual({ uri: 'preview?viewerToken=one' });
  await viewer.click('viewer.info');
  await viewer.showOriginals(true);
  expect(viewer.image.current().source).toEqual({ uri: 'file?viewerToken=one' });
  expect(viewer.onIndexChange).not.toHaveBeenCalled();
});

it('keeps the previous image and switch value if local storage rejects the change', async () => {
  const viewer = await mountViewer({ os: 'web' });
  using error = vi.spyOn(console, 'error').mockImplementation(() => {});
  const toast = await import('@/lib/toast');
  using notify = vi.spyOn(toast.toast, 'error').mockImplementation(() => {});
  viewer.storage.set.mockRejectedValueOnce(new Error('Unavailable'));
  viewer.render(serverPhotos, 1);
  await viewer.click('viewer.info');
  await viewer.showOriginals(true);
  expect(viewer.toggle.current()).toMatchObject({ checked: false, disabled: false });
  expect(viewer.requests).toEqual([preview('two')]);
  expect(notify).toHaveBeenCalledWith('settingsSaveFailed', 'settings.saveFailed');
});

it('loads only the requested original when previews are disabled and the user clicks Next', async () => {
  const viewer = await mountViewer({ os: 'web' });
  const originals = serverPhotos.map(({ gallery, ...photo }) => ({
    ...photo,
    gallery: { ...gallery, previewPath: gallery.imagePath, thumbHash: undefined },
  }));
  viewer.render(originals, 1);
  expect(viewer.requests).toEqual([original('two')]);
  await viewer.click('viewer.next');
  expect(viewer.onIndexChange).toHaveBeenCalledWith(2);
  viewer.render(originals, 2);
  expect(viewer.requests).toEqual([original('two'), original('three')]);
});

it('starts the incoming preview during the swipe and keeps it mounted through selection and reversal', async () => {
  const viewer = await mountViewer({ isTV: false });
  viewer.onIndexChange.mockImplementation((index) => viewer.render(serverPhotos, index));
  viewer.render(serverPhotos, 1);
  displayPreview(viewer, 'two');
  expect(viewer.smallText.current()).toMatchObject({ children: 'two.jpg', color: darkColors.text.light });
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
  expect(viewer.imageAt(preview('three')).accessibilityLabel).toBe('three.jpg');
  displayPreview(viewer, 'three');
  expect(viewer.smallText.current()).toMatchObject({ children: 'three.jpg', color: darkColors.text.light });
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
  viewer.render([serverPhotos[0], pair, serverPhotos[2]], 1);
  expect(viewer.image.all()).toHaveLength(0);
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

it('preloads the first slide only when the last page is known', async () => {
  const viewer = await mountViewer({ os: 'web' });
  viewer.render(serverPhotos, 2, vi.fn());
  document.fullscreenElement = {};
  await viewer.click('viewer.play');
  displayPreview(viewer, 'three');
  expect(viewer.requests).toEqual([preview('three')]);
  viewer.render(serverPhotos, 2);
  expect(viewer.requests).toEqual([preview('three'), preview('one')]);
});

it.each(['web', 'android'])('leaves adjacent Gallery videos idle until selection on %s', async (os) => {
  const viewer = await mountViewer({ os, isTV: false });
  const items = [serverPhotos[0], clip];
  viewer.query.data = { ...viewer.query.data, kind: 'video', name: 'clip.mp4' };
  viewer.render(items, 0);
  if (os === 'web') {
    document.fullscreenElement = {};
    await viewer.click('viewer.play');
    displayPreview(viewer, 'one');
  } else act(() => viewer.gestures.swipe.onUpdate({ translationX: -60 }));
  expect(viewer.video.all()).toHaveLength(0);
  expect(viewer.enabledQueries).not.toHaveBeenCalled();
  viewer.render(items, 1);
  expect(viewer.video.all()).toHaveLength(1);
});

it('renders a verified phone photo without querying the server, including when a remote neighbor exists', async () => {
  const { render, image, imageAt, enabledQueries, requests } = await mountViewer({ isTV: false });
  const deviceItem = { id: 'local', uri: 'content://one', type: 'photo', filename: 'one.jpg', modificationTime: 1 };
  const pair = { ...photos[0], gallery: { ...gallery, deviceId: 'local', deviceItem } };
  render([{ kind: 'device-media', deviceItem }, photos[1]], 0);
  const first = image.current();
  render([pair, photos[1]], 0);
  expect(image.current().source).toBe(first.source);
  expect(first.source.headers).toBeUndefined();
  expect(first.source.uri).toBe('content://one');
  expect(requests).toEqual([]);
  expect(enabledQueries).not.toHaveBeenCalled();
  act(() => first.onError());
  expect(requests).toEqual([galleryPreview]);
  expect(imageAt(galleryPreview).source.headers).toEqual(gallery.headers);
});

it('reuses the versioned native grid image from cache without sending a thumbnail request', async () => {
  const { render, image, requests } = await mountViewer({ isTV: false });
  const tile = { width: 300, height: 200 };
  image.readFromCacheAsync.mockResolvedValue(tile);
  await act(async () => {
    render([{ ...photos[0], gallery }], 0);
  });
  expect(image.readFromCacheAsync).toHaveBeenCalledExactlyOnceWith(
    JSON.stringify(['thumbnail', 's', 'a', 'https://example.test/thumbnail', 'tile-1'])
  );
  expect(image.all().map(({ source }) => source)).toContain(tile);
  expect(requests).toEqual([galleryPreview]);
});

it('loads the selected photo once and lets gestures through until the spinner clears', async () => {
  const { image, loader, render, enabledQueries } = await mountViewer({ isTV: false });
  render([photos[0]], 0);
  expect(enabledQueries).toHaveBeenCalledExactlyOnceWith(['viewer-media', 's', 'a', 'one', undefined, undefined]);
  expect(loader.current()).toMatchObject({ pointerEvents: 'none', accessibilityLabel: 'loading' });
  act(() => image.current().onLoadEnd());
  expect(loader.all()).toHaveLength(0);
});

it.each([
  ['web', 'download'],
  ['android', 'downloads.saveShare'],
])('shows the %s viewer action for a single file or photo', async (os, label) => {
  const viewer = await mountViewer({ os, isTV: false });
  for (const item of [photos[0], { kind: 'file', serverId: 's', shelfId: 'g', fileUri: 'photo.jpg' }]) {
    viewer.render([item], 0);
    expect(viewer.button(label)).toBeDefined();
  }
});

it('waits for more photos in a slideshow and only loops at the actual end', async () => {
  const viewer = await mountViewer();
  const load = vi.fn();
  vi.useFakeTimers();
  viewer.render(photos.slice(0, 2), 1, load);
  await viewer.click('viewer.play');
  await advance(5000);
  expect(load).toHaveBeenCalledOnce();
  expect(viewer.onIndexChange).not.toHaveBeenCalled();
  viewer.render(photos, 1);
  expect(viewer.onIndexChange).toHaveBeenCalledExactlyOnceWith(2);
  viewer.render(photos, 2);
  await advance(5000);
  expect(viewer.onIndexChange).toHaveBeenLastCalledWith(0);
});

const clip = { ...photos[1], gallery: { ...gallery, id: 'two', name: 'clip.mp4' } };
const playlist = [photos[0], clip, photos[2]];

function keyDown(key, options = {}) {
  const event = Object.assign(new Event('keydown', { cancelable: true }), { key, ...options });
  act(() => window.dispatchEvent(event));
  return event.defaultPrevented;
}

it('gives web TV controls ownership of arrows and Select and handles Back once per press', async () => {
  const viewer = await mountViewer({ os: 'web', isTV: true });
  window.location.search = '';
  viewer.render(photos, 1);
  expect(keyDown('ArrowRight')).toBe(true);
  expect(viewer.onIndexChange).toHaveBeenCalledExactlyOnceWith(2);
  expect(keyDown('ArrowDown')).toBe(true);
  expect(viewer.button('viewer.previous').focusable).toBe(true);
  expect(keyDown('ArrowRight')).toBe(false);
  expect(keyDown('Enter')).toBe(false);
  expect(viewer.onIndexChange).toHaveBeenCalledOnce();
  expect(keyDown('BrowserBack')).toBe(true);
  expect(viewer.controls()).toHaveLength(0);
  // React Native Web sends Escape to the modal on keyup.
  expect(keyDown('Escape')).toBe(false);
  expect(viewer.onClose).not.toHaveBeenCalled();
  viewer.back();
  expect(viewer.onClose).toHaveBeenCalledOnce();
});

it('lets a pointer play, pause and close a web TV clip without remote keys', async () => {
  const viewer = await mountViewer({ os: 'web', isTV: true });
  viewer.query.data = { ...viewer.query.data, kind: 'video', name: 'clip.mp4' };
  viewer.render(playlist, 1);
  expect(viewer.button('viewer.close')).toBeDefined();
  act(() => viewer.pointer.current().onPress());
  expect(viewer.player.play).toHaveBeenCalledOnce();
  viewer.player.pause.mockClear();
  act(() => viewer.pointer.current().onPress());
  expect(viewer.player.pause).toHaveBeenCalledOnce();
  await viewer.click('viewer.close');
  expect(viewer.onClose).toHaveBeenCalledOnce();
});

it('starts a web TV video during the button press even if the browser defers loading', async () => {
  const viewer = await mountViewer({ os: 'web', isTV: true });
  viewer.query.data = { ...viewer.query.data, kind: 'video', name: 'clip.mp4' };
  viewer.player.status = 'loading';
  viewer.render(playlist, 1);
  const play = vi.fn().mockRejectedValueOnce(new DOMException('Blocked', 'NotAllowedError'));
  viewer.video.current().ref.current = { nativeRef: { current: { play, paused: true } } };
  await act(async () => {
    viewer.button('viewer.playVideo').onPress();
    expect(play).toHaveBeenCalledOnce();
  });
  expect(viewer.button('viewer.playVideo')).toBeDefined();
  expect(viewer.button('viewer.pauseVideo')).toBeUndefined();
});

it('routes web media keys once and leaves browser shortcuts alone', async () => {
  const viewer = await mountViewer({ os: 'web', isTV: true });
  viewer.query.data = { ...viewer.query.data, kind: 'video', name: 'clip.mp4' };
  viewer.render(playlist, 1);
  expect(keyDown('ArrowLeft', { altKey: true })).toBe(false);
  expect(viewer.onIndexChange).not.toHaveBeenCalled();
  expect(keyDown('MediaPlayPause')).toBe(true);
  expect(viewer.player.play).toHaveBeenCalledOnce();
  viewer.player.pause.mockClear();
  keyDown('MediaPlayPause', { repeat: true });
  expect(viewer.player.pause).not.toHaveBeenCalled();
  keyDown('MediaFastForward');
  expect(viewer.player.seekBy).toHaveBeenCalledExactlyOnceWith(10);
  keyDown('MediaPause');
  expect(viewer.player.pause).toHaveBeenCalledOnce();
});

it('pauses web TV playback on suspend and waits for Play after resume', async () => {
  const viewer = await mountViewer({ os: 'web', isTV: true });
  viewer.query.data = { ...viewer.query.data, kind: 'video', name: 'clip.mp4' };
  viewer.render(playlist, 1);
  keyDown('MediaPlay');
  viewer.player.pause.mockClear();
  act(() => window.dispatchEvent(new Event('pagehide')));
  expect(viewer.player.pause).toHaveBeenCalledOnce();
  act(() => window.dispatchEvent(new Event('pageshow')));
  expect(viewer.player.play).toHaveBeenCalledOnce();
});

it('waits for a playable web TV clip before requesting slideshow playback', async () => {
  const viewer = await mountViewer({ os: 'web', isTV: true });
  viewer.query.data = { ...viewer.query.data, kind: 'video', name: 'clip.mp4' };
  viewer.player.status = 'loading';
  viewer.render(playlist, 1);
  keyDown('MediaPlay');
  expect(viewer.player.play).not.toHaveBeenCalled();
  viewer.failVideo();
  expect(viewer.video.all()).toHaveLength(0);
});

it('does not reopen TV controls after Back stops a fullscreen slideshow', async () => {
  const viewer = await mountViewer({ os: 'web', isTV: true });
  document.documentElement = { requestFullscreen: async () => {} };
  document.exitFullscreen = async () => {};
  viewer.render(photos, 0);
  await viewer.click('viewer.play');
  document.fullscreenElement = document.documentElement;
  keyDown('ArrowDown');
  viewer.back();
  viewer.back();
  document.fullscreenElement = null;
  act(() => document.dispatchEvent(new Event('fullscreenchange')));
  viewer.back();
  expect(viewer.onClose).toHaveBeenCalledOnce();
});

it('keeps desktop keyboard navigation independent of TV controls', async () => {
  const viewer = await mountViewer({ os: 'web' });
  viewer.render(photos, 1);
  expect(keyDown('ArrowDown')).toBe(false);
  expect(keyDown('ArrowLeft')).toBe(true);
  expect(viewer.onIndexChange).toHaveBeenCalledExactlyOnceWith(0);
  expect(keyDown('BrowserBack')).toBe(false);
});

it.each(['android', 'web'])('keeps native controls and honors player error events on %s outside TV', async (os) => {
  const viewer = await mountViewer({ os, isTV: false });
  viewer.query.data = { ...viewer.query.data, kind: 'video', name: 'clip.mp4' };
  viewer.render([photos[0]], 0);
  expect(viewer.video.current().nativeControls).toBe(true);
  expect(viewer.gestures.pinch.enabled).toBe(false);
  expect(viewer.gestures.doubleTap.enabled).toBe(false);
  expect(viewer.gestures.pan.enabled).toBe(false);
  expect(viewer.button('viewer.seekForward')).toBeUndefined();
  // On web the event precedes the change to player.status.
  viewer.failVideo();
  expect(viewer.video.all()).toHaveLength(0);
});

it('only mounts the current TV video and separates D-pad seeking, playback and Back from file navigation', async () => {
  const viewer = await mountViewer();
  const { player, video, press, back, onClose, onIndexChange } = viewer;
  viewer.render(playlist, 0);
  expect(video.all()).toHaveLength(0);
  viewer.render(playlist, 1);
  expect(video.current().nativeControls).toBe(false);
  press('select');
  expect(player.play).toHaveBeenCalledOnce();
  press('down');
  press('right');
  expect(onIndexChange).not.toHaveBeenCalled();
  await viewer.click('viewer.seekForward');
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
  viewer.render(playlist, 1);
  await viewer.click('viewer.play');
  await advance(6000);
  expect(viewer.onIndexChange).not.toHaveBeenCalled();
  viewer.finishVideo();
  expect(viewer.onIndexChange).toHaveBeenCalledExactlyOnceWith(2);
  viewer.render(playlist, 2);
  viewer.back();
  viewer.press('left');
  viewer.player.pause.mockClear();
  viewer.render(playlist, 1);
  expect(viewer.player.pause).toHaveBeenCalledOnce();
});

it.each(['early error', 'unsupported video track'])('recovers from %s during a TV slideshow', async (failure) => {
  const viewer = await mountViewer();
  vi.useFakeTimers();
  viewer.render(playlist, 0);
  await viewer.click('viewer.play');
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
  expect(viewer.button('viewer.seekForward')).toBeUndefined();
  expect(viewer.button('downloads.saveShare')).toBeUndefined();
  await advance(5000);
  expect(viewer.onIndexChange).toHaveBeenCalledExactlyOnceWith(2);
});

it.each(['android', 'ios'])(
  'dismisses TV controls, then stops the slideshow, then closes the viewer on %s Back',
  async (os) => {
    const viewer = await mountViewer({ os });
    vi.useFakeTimers();
    viewer.render(photos, 0);
    if (os === 'ios') expect(viewer.menu.enableTVMenuKey).toHaveBeenCalledOnce();
    await viewer.click('viewer.play');
    viewer.press('down');
    expect(viewer.button('viewer.pause')).toBeDefined();
    viewer.back();
    expect(viewer.controls()).toHaveLength(0);
    await advance(5000);
    expect(viewer.onIndexChange).toHaveBeenCalledExactlyOnceWith(1);
    viewer.render(photos, 1);
    viewer.back();
    await advance(5000);
    expect(viewer.onIndexChange).toHaveBeenCalledOnce();
    expect(viewer.onClose).not.toHaveBeenCalled();
    viewer.back();
    expect(viewer.onClose).toHaveBeenCalledOnce();
    viewer.render([], 0);
    if (os === 'ios') expect(viewer.menu.disableTVMenuKey).toHaveBeenCalledOnce();
  }
);

it('keeps the TV interval when Gallery refreshes the same photo', async () => {
  const viewer = await mountViewer();
  vi.useFakeTimers();
  viewer.render([{ ...photos[0], gallery }, photos[1]], 0);
  await viewer.click('viewer.play');
  await advance(3000);
  viewer.render([{ ...photos[0], gallery: { ...gallery } }, photos[1]], 0);
  await advance(2000);
  expect(viewer.onIndexChange).toHaveBeenCalledExactlyOnceWith(1);
});

it('toggles TV controls on a file image and leaves focused buttons in charge of Select', async () => {
  const viewer = await mountViewer({ presentation: 'screen' });
  viewer.render(
    photos.map(({ mediaId }) => ({ kind: 'file', serverId: 's', shelfId: 'g', fileUri: mediaId })),
    1
  );
  expect(viewer.button('viewer.next')).toBeDefined();
  viewer.press('select');
  expect(viewer.controls()).toHaveLength(0);
  viewer.press('select');
  expect(viewer.button('viewer.next')).toBeDefined();
  viewer.press('down');
  viewer.press('select');
  expect(viewer.button('viewer.next')).toBeDefined();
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
    expect(viewer.controls()).toHaveLength(0);
  }
  viewer.press('up');
  expect(viewer.button('viewer.next')).toBeDefined();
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
