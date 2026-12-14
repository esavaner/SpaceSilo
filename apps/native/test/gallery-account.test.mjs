import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, onTestFinished, vi } from 'vitest';

async function setupGallery() {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('window', { HTMLIFrameElement: class {} });
  const root = createRoot({
    nodeType: 1,
    tagName: 'DIV',
    addEventListener() {},
    ownerDocument: { addEventListener() {} },
  });
  onTestFinished(async () => {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  const server = {
    id: 's',
    label: 'Home',
    client: { account: { id: 'a', email: 'a@example.test' }, getAuthHeaders: () => ({}) },
  };
  const servers = [server];
  const photo = {
    id: 'copy',
    serverId: 's',
    type: 'photo',
    imagePath: '/image',
    previewPath: '/preview',
    createdAt: new Date(1),
  };
  const device = {
    capability: 'available',
    permission: { granted: true },
    items: [{ id: 'one', filename: 'one.jpg', uri: 'content://one', creationTime: 1, modificationTime: 1 }],
    statuses: {},
    mediaIds: { one: 'copy' },
  };
  const screen = { focused: true };
  const appState = { currentState: 'active', addEventListener: () => ({ remove() {} }) };
  const startUploads = vi.fn();
  const labels = [];
  const Container = ({ children }) => children;
  const styled = (Component) => (css) => (props) => createElement(Component, { ...props, css: css.join('') });
  styled.View = styled.Pressable = () => Container;
  vi.doMock('styled-components/native', () => ({ default: styled }));
  vi.doMock('react-native', () => ({
    AppState: appState,
    Platform: { OS: 'android' },
    useWindowDimensions: () => ({ width: 390 }),
  }));
  vi.doMock('@repo/shared/native', () => ({
    theme: {
      spacing: {},
      radius: {},
      borderWeight: {},
      colors: { text: {}, surface: {}, neutral: {}, error: {} },
      breakpointNumbers: {},
    },
    outlineOffset: () => '',
    useThemeColors: () => ({}),
    useModal: () => ({}),
    Text: Object.assign(() => null, {
      H3: () => null,
      S: (props) => {
        labels.push(props);
        return null;
      },
    }),
    Button: () => null,
  }));
  vi.doMock('expo-router', () => ({ useIsFocused: () => screen.focused }));
  vi.doMock('@/i18n', () => ({ resolveAppLanguage: () => 'en' }));
  vi.doMock('react-i18next', () => ({
    useTranslation: () => ({
      i18n: { language: 'en' },
      t: (key, params) => (key === 'deviceMedia.checkTarget' ? `${params.server} / ${params.account}` : key),
    }),
  }));
  const layout = vi.fn(Container);
  vi.doMock('@/components/base-layout', () => ({ BaseLayout: layout }));
  const grid = vi.fn(() => null);
  vi.doMock('@/components/gallery/GalleryBrowserGrid', () => ({ GalleryGrid: grid }));
  vi.doMock('@/providers/ServerProvider', () => ({
    useServerContext: () => ({ servers, allServers: servers, filteredServers: servers }),
  }));
  vi.doMock('@/providers/DeviceMediaSyncProvider', () => ({
    useDeviceMediaSync: () => ({ profile: { enabled: false } }),
  }));
  vi.doMock('@/providers/DeviceMediaUploadProvider', () => ({
    useDeviceMediaUpload: () => ({ items: [], startUploads }),
  }));
  vi.doMock('@/providers/FileUploadProvider', () => ({ useFileUpload: () => ({}) }));
  vi.doMock('@/hooks/useAlbumSearch', () => ({ useAlbumSearch: () => ({ results: [] }) }));
  vi.doMock('@/hooks/useGalleryFeed', () => ({
    GALLERY_PAGE_SIZE: 60,
    useGalleryFeed: () => ({ feedKey: server.client.account.id, items: [photo], errors: [] }),
  }));
  vi.doMock('@/hooks/useDeviceMediaGallery', () => ({
    useDeviceMediaGallery: () => device,
    useGalleryPairReservations: () => ({ pending: false }),
  }));
  vi.doMock('@/hooks/useGroupList', () => ({
    useGroupList: () => ({ groups: [], groupErrors: [], includedGroups: [] }),
    getGroupKey: vi.fn(),
    canEditGroup: vi.fn(),
    canAdminGroup: vi.fn(),
  }));
  vi.doMock('@/hooks/useServerQueries', () => ({ useServerQueries: () => ({ data: [], errors: [] }) }));
  vi.doMock('@tanstack/react-query', () => ({ useQueryClient: vi.fn(), useMutation: () => ({}) }));
  for (const name of ['gallery-feed-merge', 'device-media-status', 'list-state'])
    vi.doMock('@/utils/' + name, () => vi.importActual('../src/utils/' + name));
  for (const name of [
    '@/components/gallery/GalleryBrowserHeader',
    '@/components/media/MediaViewer',
    '@/components/modals/GalleryAlbum.modal',
    '@/components/modals/Confirm.modal',
    '@/components/modals/UploadPicker.modal',
    '@/components/modals/DeviceMediaUploadDestination.modal',
    '@/components/modals/DeviceMediaPermission.modal',
    '@/lib/device-media-refresh',
    '@/lib/device-media-store',
    '@/lib/device-media-library',
    '@/utils/gallery-upload',
    '@/utils/device-media-upload-state',
    '@/i18n/translate',
    '@repo/shared/native/toast',
  ])
    vi.doMock(name, () => ({}));
  vi.doMock('@/api/_client', () => ({ ClientStatus: { ERROR: 'error' } }));
  vi.doMock('date-fns/locale', () => ({ enUS: {}, pl: {} }));
  vi.doMock('date-fns', () => ({ format: () => 'day' }));
  const { GalleryBrowser } = await import('../src/components/gallery/GalleryBrowser');
  const show = (key) => act(() => root.render(createElement(GalleryBrowser, { key })));
  return { appState, device, grid, labels, layout, screen, server, show, startUploads };
}

it('updates the Android grid and pages from the settled offset even when the last scroll event was skipped', async () => {
  const { device, grid, layout, show, startUploads } = await setupGallery();
  device.hasMore = true;
  device.loadMore = vi.fn(() => {
    device.loadingMore = true;
  });
  device.items = Array.from({ length: 60 }, (_, i) => ({ ...device.items[0], id: String(i), creationTime: 100 - i }));
  show();
  const { ref, scrollMetricsRef } = grid.mock.lastCall[0];
  const offsets = [];
  ref.current = { updateViewport: () => offsets.push(scrollMetricsRef.current.offsetY) };
  const send = (name, y, height = 2700) =>
    act(() => {
      layout.mock.lastCall[0][name]?.({
        nativeEvent: { contentOffset: { y }, contentSize: { height }, layoutMeasurement: { height: 700 } },
      });
    });
  send('onScroll', 200);
  send('onScrollEndDrag', 400);
  expect(device.loadMore).not.toHaveBeenCalled();
  send('onMomentumScrollEnd', 1900);
  expect(offsets.at(-1)).toBe(1900);
  expect(device.loadMore).toHaveBeenCalledOnce();
  send('onMomentumScrollEnd', 3300, 4400);
  expect(offsets.at(-1)).toBe(3300);
  expect(device.loadMore).toHaveBeenCalledOnce();
  // A shorter merged feed clamps the native viewport without a further gesture.
  act(() => layout.mock.lastCall[0].onContentSizeChange(300, 2400));
  send('onScrollEndDrag', 300, 2400);
  expect(offsets).toEqual([200, 400, 1900, 3300, 1700, 300]);
  expect(startUploads).not.toHaveBeenCalled();
});

it('fills space below a merged Android row without another gesture or repeated page requests', async () => {
  const { device, grid, show, startUploads } = await setupGallery();
  device.hasMore = true;
  device.items = Array.from({ length: 60 }, (_, i) => ({ ...device.items[0], id: String(i), creationTime: 100 - i }));
  device.loadMore = vi.fn(() => {
    device.loadingMore = true;
  });
  show();
  const currentGrid = () => grid.mock.lastCall[0];
  expect(device.loadMore).not.toHaveBeenCalled();
  act(currentGrid().onFillViewport);
  expect(device.loadMore).toHaveBeenCalledOnce();
  show();
  act(currentGrid().onFillViewport);
  expect(device.loadMore).toHaveBeenCalledOnce();
  device.loadingMore = false;
  device.error = 'load';
  show();
  expect(currentGrid().onFillViewport).toBeUndefined();
  device.error = undefined;
  device.hasMore = false;
  show();
  expect(currentGrid().onFillViewport).toBeUndefined();
  expect(startUploads).not.toHaveBeenCalled();
});

it('waits for Android to measure the merged page after momentum ends and respects a new gesture', async () => {
  const { grid, layout, server, show, startUploads } = await setupGallery();
  show();
  const { scrollMetricsRef, onScrollToOffset, scrollViewRef } = grid.mock.lastCall[0];
  const { onMomentumScrollEnd, onContentSizeChange, onScroll } = layout.mock.lastCall[0];
  const scrollTo = vi.fn();
  scrollViewRef.current = { scrollTo };
  const event = (y, height) => ({
    nativeEvent: { contentOffset: { y }, contentSize: { height }, layoutMeasurement: { height: 700 } },
  });
  onMomentumScrollEnd(event(1439, 4324));
  // The grid resolves the server photo in its new local day before native layout catches up.
  scrollMetricsRef.current.offsetY = 3779;
  onScrollToOffset(3779);
  onContentSizeChange(300, 4364);
  expect(scrollTo).not.toHaveBeenCalled();
  onContentSizeChange(300, 4479);
  expect(scrollTo).toHaveBeenCalledExactlyOnceWith({ y: 3779, animated: false });
  scrollMetricsRef.current.offsetY = 4000;
  onScrollToOffset(4000);
  onScroll(event(3000, 4479));
  onContentSizeChange(300, 4700);
  expect(scrollTo).toHaveBeenCalledOnce();
  expect(scrollMetricsRef.current.offsetY).toBe(3000);
  scrollMetricsRef.current.offsetY = 4100;
  onScrollToOffset(4100);
  server.client.account = { id: 'b' };
  show();
  layout.mock.lastCall[0].onContentSizeChange(300, 4800);
  server.client.account = { id: 'a' };
  show();
  layout.mock.lastCall[0].onContentSizeChange(300, 4900);
  expect(scrollTo).toHaveBeenCalledOnce();
  expect(startUploads).not.toHaveBeenCalled();
});

it('asks once in the foreground Gallery and never starts an upload when access is granted', async () => {
  const { appState, device, screen, show, startUploads } = await setupGallery();
  device.permission = { granted: false, status: 'undetermined', canAskAgain: true, accessPrivileges: 'none' };
  device.requestPermission = vi.fn().mockResolvedValue({ granted: true });
  appState.currentState = 'background';
  show();
  appState.currentState = 'active';
  screen.focused = false;
  show();
  expect(device.requestPermission).not.toHaveBeenCalled();
  screen.focused = true;
  show();
  device.permission = { ...device.permission };
  show();
  device.permission = { granted: true, status: 'granted' };
  show();
  expect(device.requestPermission).toHaveBeenCalledOnce();
  expect(startUploads).not.toHaveBeenCalled();
});

it('keeps the full account label at its natural height through Gallery checks, paging and refocus', async () => {
  const { device, grid, labels, screen, server, show } = await setupGallery();
  function render(key) {
    labels.length = 0;
    show(key);
    expect(labels.length).toBeGreaterThan(0);
    for (const label of labels) {
      expect(label.children).toBe(`Home / ${server.client.account.email}`);
      // A zero flex basis can collapse measured text in the ScrollView's vertical controls.
      expect(label.css ?? '').not.toMatch(/flex(-basis)?\s*:\s*\d+\s*;/);
      expect(label.style?.flexBasis).not.toBe(0);
      expect(label.numberOfLines).toBeUndefined();
      expect(label.allowFontScaling).not.toBe(false);
    }
  }
  render();
  expect(grid.mock.lastCall[0].galleryGroups[0].items).toHaveLength(2);
  device.statuses.one = 'on-server';
  device.loadingMore = true;
  render();
  expect(grid.mock.lastCall[0].galleryGroups[0].items).toMatchObject([{ deviceId: 'one', badgeStatus: 'on-server' }]);
  screen.focused = false;
  render();
  screen.focused = true;
  device.loadingMore = false;
  device.loading = true;
  render();
  device.loading = false;
  render('relaunch');
  server.client.account = { id: 'b', email: 'another-long-account-name@example.test' };
  device.statuses = {};
  render('relaunch');
});
