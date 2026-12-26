import { act, Children, createElement, useEffect, useImperativeHandle } from 'react';
import { advance, createTestRoot } from './react-root.mjs';
import { expect, it, onTestFinished, vi } from 'vitest';

async function setupGallery(platform = 'android') {
  const root = createTestRoot(() => {
    vi.resetModules();
  });

  const server = {
    id: 's',
    label: 'Home',
    client: {
      account: { id: 'a', email: 'a@example.test' },
      getAuthHeaders: () => ({}),
      trash: { retention: vi.fn().mockResolvedValue({ days: null }) },
    },
  };
  const servers = [server];
  const photo = {
    id: 'copy',
    serverId: 's',
    type: 'photo',
    shelfId: 'personal',
    shelfName: 'Personal',
    version: 'v1',
    imagePath: '/image',
    previewPath: '/preview',
    createdAt: new Date(1),
  };
  const device = {
    capability: 'available',
    permission: { granted: true },
    items: [{ id: 'one', filename: 'one.jpg', uri: 'content://one', creationTime: 1, modificationTime: 1 }],
    statuses: {},
    mediaIds: {},
    moves: {},
  };
  const screen = { focused: true };
  const openModal = vi.fn();
  const openSettings = vi.fn().mockResolvedValue(undefined);
  const buttons = [];
  const rows = [];
  const checks = [];
  const startUploads = vi.fn();
  const labels = [];
  const captureText = (props) => {
    labels.push(props);
    return null;
  };
  const loader = vi.fn();
  const loadingState = vi.fn(() => null);
  const Container = ({ children }) => children;
  const styled = (Component) => (css) => (props) => createElement(Component, { ...props, css: css.join('') });
  styled.View = () =>
    function View({ ref, children }) {
      const top = rows.length * 50;
      useImperativeHandle(ref, () => ({ getBoundingClientRect: () => ({ top, bottom: top + 50, height: 50 }) }));
      return children;
    };
  styled.Pressable = () => (props) => {
    if (props.onPointerDown || props.accessibilityRole === 'button') rows.push(props);
    return props.children;
  };
  vi.doMock('styled-components/native', () => ({ default: styled, css: () => '' }));
  vi.doMock('react-native', () => ({
    ScrollView: Container,
    View: Container,
    AppState: { addEventListener: () => ({ remove() {} }) },
    Pressable: Container,
    Linking: { openSettings },
    Platform: { OS: platform === 'web' ? 'web' : 'android', isTV: platform === 'tv' },
    BackHandler: { addEventListener: () => ({ remove() {} }) },
    useWindowDimensions: () => ({ width: 390 }),
  }));
  vi.doMock('@repo/shared/native', async () => ({
    Loader({ fullPage }) {
      useEffect(() => {
        loader(fullPage);
        return () => loader(false);
      }, [fullPage]);
      return null;
    },
    LoadingState: loadingState,
    Pagination: () => null,
    Checkbox: (props) => {
      checks.push(props);
      return null;
    },
    EmptyState: () => null,
    Select: () => null,
    ...(await import('./theme.mjs')),
    useModal: () => ({ openModal }),
    Text: Object.assign(() => null, {
      Caption: captureText,
      H3: () => null,
      M: captureText,
      S: captureText,
    }),
    Button: (props) => {
      buttons.push(props);
      return null;
    },
  }));
  vi.doMock('expo-router', () => ({ useIsFocused: () => screen.focused }));
  vi.doMock('expo-constants', () => ({ default: {} }));
  vi.doMock('react-i18next', () => ({
    useTranslation: () => ({
      i18n: { language: 'en' },
      t: (key) => key,
    }),
  }));
  const layout = vi.fn(({ children }) => {
    labels.length = buttons.length = rows.length = checks.length = 0;
    return children;
  });
  vi.doMock('../src/components/gallery/GalleryBrowserHeader', () => ({
    AlbumTrail: Container,
    GalleryOptions: Container,
  }));
  vi.doMock('../src/components/dropdowns/PageOptions.dropdown', () => ({
    PageOptionsDropdown: Container,
    MenuAction: Container,
  }));
  vi.doMock('../src/components/dropdowns/Upload.dropdown', () => ({ UploadDropdown: Container }));
  vi.doMock('../src/components/search', () => ({ SearchResults: Container }));
  vi.doMock('../src/components/ServerErrors', () => ({ ServerErrors: Container }));
  vi.doMock('@/components/base-layout', () => ({ BaseLayout: layout }));
  const grid = vi.fn(() => null);
  vi.doMock('@/components/gallery/GalleryBrowserGrid', () => ({ GalleryGrid: grid }));
  vi.doMock('@/components/gallery/GalleryScrubber', () => ({ GalleryScrubber: () => null }));
  const viewer = vi.fn(() => null);
  vi.doMock('../src/components/gallery/GalleryTransferModal', () => ({ GalleryTransferModal: () => null }));
  vi.doMock('@/components/media/MediaViewer', () => ({ MediaViewer: viewer }));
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
  const feed = { items: [photo], errors: [], loadMore: vi.fn() };
  vi.doMock('@/hooks/useGalleryFeed', () => ({
    useGalleryFeed: () => ({ feedKey: server.client.account.id, ...feed }),
  }));
  vi.doMock('@/hooks/useDeviceMediaGallery', () => ({
    useDeviceMediaGallery: ({ viewerId }) => {
      screen.viewerId = viewerId;
      return {
        ...device,
        mediaIds: device.statuses.one === 'on-server' ? { one: 'copy' } : device.mediaIds,
      };
    },
    useGalleryPairReservations: () => ({ pending: false, reserved: device.reserved ?? new Set() }),
  }));
  const shelves = [{ id: 'personal', serverId: 's', name: 'Personal', personal: true, access: 'owner' }];
  const loadedShelfServers = new Set();
  vi.doMock('@/hooks/useShelfList', () => ({
    useShelfList: () => ({
      shelves,
      shelvesByKey: new Map(shelves.map((shelf) => [shelf.serverId + ':' + shelf.id, shelf])),
      findShelf: (item) => shelves.find((shelf) => shelf.serverId === item.serverId && shelf.id === item.shelfId),
      loadedShelfServers,
      shelfErrors: [],
      includedShelves: shelves,
      isShelfIncluded: (shelf) => !shelf.excluded,
    }),
    getShelfKey: (shelf) => shelf.serverId + ':' + (shelf.shelfId ?? shelf.id),
    canEditShelf: (shelf) => !!shelf && shelf.access !== 'read',
  }));
  vi.doMock('@/hooks/useServerQueries', () => ({ useServerQueries: () => ({ data: [], errors: [] }) }));
  const invalidateQueries = vi.fn();
  const invalidateDeviceMediaMatches = vi.fn().mockResolvedValue([]);
  const toast = { success: vi.fn(), error: vi.fn() };
  vi.doMock('@tanstack/react-query', () => ({
    useQueryClient: () => ({ invalidateQueries }),
    useMutation: () => ({}),
  }));
  vi.doMock('@/lib/device-media-refresh', () => ({ publishDeviceMediaStatuses: vi.fn() }));
  vi.doMock('@/lib/device-media-store', () => ({ invalidateDeviceMediaMatches }));
  vi.doMock('@/i18n/translate', () => ({ tApiErr: () => 'genericError' }));
  vi.doMock('@repo/shared/native/toast', () => ({ toast }));
  vi.doMock('@/components/modals/Confirm.modal', () => ({ ConfirmModal: Container }));
  for (const name of [
    '@/components/modals/UploadPicker.modal',
    '@/lib/device-media-library',
    '@/utils/device-media-upload-state',
  ])
    vi.doMock(name, () => ({}));
  vi.doMock('@/components/modals/GalleryAlbum.modal', () => ({ GalleryAddToAlbumModal: Container }));
  vi.doMock('@/components/modals/DeviceMediaUploadDestination.modal', () => ({
    DeviceMediaUploadDestinationModal: Container,
  }));
  vi.doMock('@/api/_client', () => ({ ClientStatus: { ERROR: 'error' } }));
  const { GalleryBrowser } = await import('../src/components/gallery/GalleryBrowser');
  const { StartupProvider } = await import('../src/providers/StartupProvider');
  const startup = (ready) =>
    act(() => root.render(createElement(StartupProvider, null, ready && createElement(GalleryBrowser))));
  const show = () => act(() => root.render(createElement(GalleryBrowser)));
  return {
    buttons,
    rows,
    checks,
    device,
    feed,
    grid: () => grid.mock.lastCall[0],
    shelves,
    invalidateDeviceMediaMatches,
    invalidateQueries,
    loadedShelfServers,
    labels,
    layout: () => layout.mock.lastCall[0],
    loader,
    loadingState,
    openModal,
    openSettings,
    root,
    screen,
    server,
    servers,
    show,
    startup,
    startUploads,
    toast,
    viewer,
  };
}

it('remembers TV focus for refresh without requesting focus on every delayed native event', async () => {
  const { grid, layout, show } = await setupGallery('tv');
  show();
  for (const key of ['s:copy', 'other:copy', 's:copy']) {
    act(() => grid().onItemFocus(key));
    expect(grid().preferredItemKey).toBeUndefined();
  }
  act(() => layout().refresh.onRefreshStart());
  expect(grid().preferredItemKey).toBe('s:copy');
});

it('returns TV focus to the viewed photo and each album on the way back to Gallery', async () => {
  const { feed, grid, layout, show, viewer } = await setupGallery('tv');
  feed.items.push({ ...feed.items[0], id: 'next' });
  show();
  expect(layout().action).toBe(false);
  for (const id of ['family', 'holiday']) {
    const album = { ...feed.items[0], type: 'album', id, name: id };
    act(() => grid().onItemFocus('s:album:' + id));
    act(() => grid().onOpenAlbum(album));
    expect(layout().subheader.props.children.props.canEdit).toBe(false);
  }
  expect(layout().action).toBeFalsy();
  act(() => grid().onItemFocus('s:copy'));
  act(() => grid().onSelectPhoto('s:copy'));
  act(() => viewer.mock.lastCall[0].onIndexChange(1));
  act(() => viewer.mock.lastCall[0].onClose());
  expect(grid().preferredItemKey).toBe('s:next');
  for (const id of ['holiday', 'family']) {
    act(() => layout().back.onPress());
    expect(grid().preferredItemKey).toBe('s:album:' + id);
  }
  expect(layout().back).toBeUndefined();
});

it.each(['populated', 'empty'])('keeps one startup loader until the gallery is %s', async (result) => {
  const { feed, loader, loadingState, startup } = await setupGallery('tv');
  const photos = feed.items;
  feed.items = [];
  feed.isPending = true;
  startup(false);
  expect(loader).toHaveBeenCalledExactlyOnceWith(true);
  startup(true);
  expect(loader).toHaveBeenCalledExactlyOnceWith(true);
  expect(loadingState).not.toHaveBeenCalled();

  feed.items = result === 'populated' ? photos : [];
  feed.isPending = false;
  startup(true);
  expect(loader.mock.calls).toEqual([[true], [false]]);
  feed.items = [];
  feed.isPending = true;
  startup(true);
  expect(loader).toHaveBeenCalledTimes(2);
  expect(loadingState).toHaveBeenCalledOnce();
});

it('opens Camera Roll during a stalled page and keeps the viewer open through reconnect and pairing', async () => {
  const { feed, grid, device, server, servers, loader, startup, viewer, startUploads } = await setupGallery();
  const [copy] = feed.items;
  feed.items = [];
  feed.isPending = feed.isLoadingMore = feed.hasMore = true;
  servers.length = 0;
  startup(true);
  expect(loader.mock.lastCall[0]).toBe(false);
  expect(grid().galleryGroups[0].items).toMatchObject([{ id: 'one' }]);
  act(() => grid().onSelectPhoto('device:one'));
  const current = () => viewer.mock.lastCall[0];
  expect(current().items[0].deviceItem).toBe(device.items[0]);
  servers.push(server);
  startup(true);
  expect(current().index).toBe(0);
  feed.items = [copy];
  feed.isPending = feed.isLoadingMore = feed.hasMore = false;
  device.statuses.one = 'on-server';
  startup(true);
  expect(current().index).toBe(0);
  expect(current().items[0].gallery.deviceItem).toBe(device.items[0]);
  expect(startUploads).not.toHaveBeenCalled();
});

it('keeps an open server photo during Camera Roll matching but closes it on loss of shelf access', async () => {
  const { grid, device, shelves, loadedShelfServers, show, viewer } = await setupGallery();
  const unmounted = vi.fn();
  viewer.mockImplementation(() => {
    useEffect(() => unmounted, []);
    return null;
  });
  show();
  act(() => grid().onSelectPhoto('s:copy'));
  expect(viewer).toHaveBeenCalled();
  device.reserved = new Set(['copy']);
  show();
  expect(unmounted).not.toHaveBeenCalled();
  const { items, index } = viewer.mock.lastCall[0];
  expect(items[index].mediaId).toBe('copy');
  shelves.length = 0;
  loadedShelfServers.add('s');
  show();
  expect(unmounted).toHaveBeenCalledOnce();
});

it("shares current credentials across a server's tiles and refreshes them on the next render", async () => {
  const { grid, feed, server, show } = await setupGallery();
  feed.items.push({ ...feed.items[0], id: 'second' });
  let token = 'first';
  server.client.getAuthHeaders = () => ({ Authorization: token });
  const photos = () => galleryTiles(grid).filter((item) => item.type === 'photo');
  show();
  const [first, second] = photos();
  expect(first.headers.Authorization).toBe('first');
  expect(second.headers).toBe(first.headers);
  token = 'rotated';
  show();
  expect(photos()[0].headers.Authorization).toBe('rotated');
});

it('keeps a single-source grid in place and offers review in Actions without adding a subheader', async () => {
  const { grid, layout, openModal, show } = await setupGallery();
  show();
  expect(grid().virtualize).toBe(true);
  act(() => layout().options.props.onShowDeviceMediaChange(false));
  expect(grid().virtualize).toBe(true);
  const [photo] = grid().galleryGroups[0].items;
  expect(layout().subheader).toBeNull();
  act(() => grid().onToggleItemSelection(photo));
  expect(layout().subheader).toBeNull();
  galleryAction(layout, 'gallery.review.title').onPress();
  expect(openModal).toHaveBeenCalledOnce();
  act(() => grid().onToggleItemSelection(photo));
  expect(layout().selection).toBeUndefined();
  expect(layout().subheader).toBeNull();
});

it('keeps a drag additive across repeated hits and incompatible upload and server actions', async () => {
  const { grid, show } = await setupGallery();
  show();
  const tiles = galleryTiles(grid);
  const local = tiles.find((item) => item.type === 'device-photo');
  const server = tiles.find((item) => item.type === 'photo');
  for (const [first, other, key] of [
    [local, server, 'device:one'],
    [server, local, 's:copy'],
  ]) {
    act(() => grid().onToggleItemSelection(first));
    act(() => {
      grid().onToggleItemSelection(first, 'add');
      grid().onToggleItemSelection(other, 'add');
    });
    expect(grid().selectedItemKeys).toEqual(new Set([key]));
    act(() => grid().onToggleItemSelection(first));
    expect(grid().selectedItemKeys.size).toBe(0);
  }
});

it('holds the touched column and updates a selected phone tile to the current filtered server actions', async () => {
  const { grid, layout, device, feed, show, startUploads } = await setupGallery();
  const [copy] = feed.items;
  feed.items = [];
  show();
  const tiles = () => galleryTiles(grid);
  const [local] = tiles();
  act(() => grid().onTouchStart());
  act(() => grid().onToggleItemSelection(local));
  device.statuses.one = 'on-server';
  feed.items = [
    { ...copy, id: 'unrelated', createdAt: new Date(500) },
    { ...copy, createdAt: new Date(900) },
  ];
  show();
  expect(tiles()).toEqual([local]);
  expect(grid().selectedItemKeys).toEqual(new Set(['device:one']));
  act(() => grid().onTouchEnd());
  expect(tiles()).toMatchObject([{ id: 'unrelated' }, { id: 'copy', deviceId: 'one', createdAt: new Date(1) }]);
  expect(grid().selectedItemKeys).toEqual(new Set(['device:one']));
  expect(galleryAction(layout, 'files.moveCopy').disabled).toBe(false);
  feed.items.pop();
  show();
  expect(tiles()).toMatchObject([{ id: 'unrelated' }, { type: 'device-photo', id: 'one', badgeStatus: 'on-server' }]);
  expect(grid().selectedItemKeys).toEqual(new Set(['device:one']));
  expect(layout().selection.actions.props.disabled).toBe(false);
  expect(startUploads).not.toHaveBeenCalled();
});

it('shows a verified move on the phone day with only current destination actions and an explicit backup option', async () => {
  const { grid, layout, device, shelves, loadedShelfServers, feed, show, openModal, startUploads } =
    await setupGallery();
  const shelf = { id: 'family', name: 'Family', serverId: 's', access: 'read' };
  shelves.push(shelf);
  loadedShelfServers.add('s');
  const photo = {
    ...feed.items[0],
    shelfId: shelf.id,
    shelfName: shelf.name,
    contentVersion: 'full',
    createdAt: new Date(500000000),
  };
  feed.items = [photo];
  device.statuses.one = 'in-server-trash';
  device.moves.one = { mediaId: photo.id, shelfId: shelf.id, contentVersion: photo.contentVersion };
  const tiles = () => galleryTiles(grid);
  show();
  expect(tiles()).toMatchObject([
    {
      id: 'copy',
      deviceId: 'one',
      shelfName: 'Family',
      badgeStatus: 'moved',
      personalStatus: 'in-server-trash',
      createdAt: new Date(1),
      deviceItem: device.items[0],
    },
  ]);
  act(() => grid().onToggleItemSelection(tiles()[0]));
  expect(galleryAction(layout, 'files.moveCopy').disabled).toBe(true);
  expect(galleryAction(layout, 'trash.move').disabled).toBe(true);
  shelf.access = 'edit';
  show();
  expect(galleryAction(layout, 'files.moveCopy').disabled).toBe(false);
  galleryAction(layout, 'collision.again').onPress();
  expect(startUploads).not.toHaveBeenCalled();
  act(() => openModal.mock.lastCall[0].props.onSelect({ serverId: 's' }));
  expect(startUploads).toHaveBeenCalledExactlyOnceWith([device.items[0]], { serverId: 's' });
  shelf.excluded = true;
  show();
  expect(tiles()).toMatchObject([{ type: 'device-photo', id: 'one', badgeStatus: 'in-server-trash' }]);
  expect(JSON.stringify(tiles())).not.toContain('Family');
  shelf.excluded = false;
  feed.items = [{ ...photo, contentVersion: 'different' }];
  show();
  expect(tiles().map(({ id }) => id)).toEqual(['copy', 'one']);
  feed.items = [photo];
  shelves.pop();
  show();
  expect(tiles()).toMatchObject([{ type: 'device-photo', id: 'one' }]);
  expect(JSON.stringify(tiles())).not.toContain('Family');
});

it('waits for scroll end when the native scroller cancels a grid touch', async () => {
  const { grid, layout, feed, show } = await setupGallery();
  const [copy] = feed.items;
  feed.items = [];
  show();
  const tiles = () => galleryTiles(grid);
  act(() => grid().onTouchStart());
  act(() => layout().onScrollBeginDrag());
  act(() => grid().onTouchEnd());
  feed.items.push(copy);
  show();
  expect(tiles().map(({ id }) => id)).toEqual(['one']);
  act(() => layout().onScrollEndDrag(scrollEvent(100, 1800)));
  expect(tiles().map(({ id }) => id)).toEqual(['copy', 'one']);
});

it('offers upload for selected phone photos and clears selection when the upload starts', async () => {
  const { grid, layout, openModal, show, startUploads } = await setupGallery();
  show();
  const tile = galleryTiles(grid).find((item) => item.type === 'device-photo');
  act(() => grid().onToggleItemSelection(tile));
  const { selection } = layout();
  expect(selection.actions.props.disabled).toBe(false);
  selection.actions.props.onPress();
  expect(startUploads).not.toHaveBeenCalled();
  startUploads.mockReturnValue(true);
  const target = { serverId: 's', shelfId: 'shelf' };
  act(() => openModal.mock.lastCall[0].props.onSelect(target));
  expect(startUploads).toHaveBeenCalledWith([tile.deviceItem], target);
  expect(layout().selection).toBeUndefined();
});

const galleryTiles = (grid) => grid().galleryGroups.flatMap((group) => group.items);

function selectServerItems(grid) {
  const items = galleryTiles(grid).filter((item) => item.type !== 'device-photo');
  act(() => items.forEach(grid().onToggleItemSelection));
}

function galleryAction(layout, label) {
  const { actions } = layout().selection;
  const menu = actions.props.children({ closeAndRun: (action) => action() });
  return Children.toArray(menu.props.children).find((child) => child.props.label === label)?.props;
}

it('warns once for multiple shelves on a server with automatic expiry', async () => {
  const { feed, grid, shelves, layout, openModal, server, show } = await setupGallery();
  shelves.push({ ...shelves[0], id: 'shared', name: 'Shared' });
  feed.items.push({ ...feed.items[0], shelfId: 'shared', id: 'other' });
  server.client.trash.retention.mockResolvedValue({ days: 30 });
  const trashMany = vi.fn().mockResolvedValue({ count: 2 });
  server.client.photo = { trashMany };
  show();
  selectServerItems(grid);
  await act(async () => galleryAction(layout, 'trash.move').onPress());
  expect(server.client.trash.retention).toHaveBeenCalledOnce();
  expect(trashMany).not.toHaveBeenCalled();
  const confirmation = openModal.mock.lastCall[0].props;
  expect(confirmation.message).toBe('trash.expiry.source\ntrash.expiry.warning');
  await act(async () => confirmation.onConfirm());
  expect(trashMany).toHaveBeenCalledWith({ photoIds: expect.arrayContaining(['copy', 'other']) });
});

it('keeps the warning for the available server when another expiry check fails', async () => {
  const { feed, grid, shelves, layout, openModal, server, servers, show } = await setupGallery();
  server.client.trash.retention.mockResolvedValue({ days: 7 });
  const retention = vi.fn().mockRejectedValue(new Error('offline'));
  servers.push({ id: 's2', label: 'Work', client: { ...server.client, trash: { retention } } });
  shelves.push({ ...shelves[0], serverId: 's2' });
  feed.items.push({ ...feed.items[0], serverId: 's2' });
  show();
  selectServerItems(grid);
  await act(async () => galleryAction(layout, 'trash.move').onPress());
  expect(openModal.mock.lastCall[0].props.message).toBe(
    'trash.expiry.source\ntrash.expiry.checkFailed\ntrash.expiry.warning'
  );
});

it('clears only successfully trashed photos and their device matches across servers with identical IDs', async () => {
  const { feed, grid, shelves, invalidateDeviceMediaMatches, invalidateQueries, layout, server, servers, show, toast } =
    await setupGallery();
  server.client.photo = { trashMany: vi.fn().mockResolvedValue({ count: 1 }) };
  const failed = vi.fn().mockRejectedValue(new Error('offline'));
  servers.push({ id: 's2', label: 'Work', client: { ...server.client, photo: { trashMany: failed } } });
  shelves.push({ ...shelves[0], serverId: 's2' });
  feed.items.push({ ...feed.items[0], serverId: 's2' });
  show();
  selectServerItems(grid);
  await act(async () => galleryAction(layout, 'trash.move').onPress());
  expect(failed).toHaveBeenCalledWith({ photoIds: ['copy'] });
  expect(invalidateDeviceMediaMatches.mock.calls).toEqual([['s', 'a', ['copy']]]);
  expect(grid().selectedItemKeys).toEqual(new Set(['s2:copy']));
  const refreshed = invalidateQueries.mock.calls.map(([{ queryKey }]) => queryKey);
  expect(refreshed).toContainEqual(['gallery', 's']);
  expect(refreshed.every(([, serverId]) => serverId === 's')).toBe(true);
  expect(toast.success).toHaveBeenCalledWith('gallery.trashed');
  expect(toast.error).toHaveBeenCalledWith('gallery.serverFailed');
});

it('confirms album removal and leaves photos from subalbums selected', async () => {
  const { feed, grid, layout, openModal, server, show } = await setupGallery();
  const removePhotos = vi.fn().mockResolvedValue({ count: 1 });
  server.client.album = { removePhotos };
  feed.items[0].parentAlbumId = 'album';
  feed.items.push({ ...feed.items[0], id: 'nested', parentAlbumId: 'subalbum' });
  show();
  act(() => grid().onOpenAlbum({ ...feed.items[0], type: 'album', id: 'album', name: 'Spring' }));
  selectServerItems(grid);
  galleryAction(layout, 'albums.remove').onPress();
  expect(removePhotos).not.toHaveBeenCalled();
  await act(async () => openModal.mock.lastCall[0].props.onConfirm());
  expect(removePhotos).toHaveBeenCalledWith('album', { photoIds: ['copy'] });
  expect(grid().selectedItemKeys).toEqual(new Set(['s:nested']));
});

async function setupTrash() {
  const gallery = await setupGallery('web');
  const items = { photos: [], files: [], notes: [] };
  vi.doMock('react-native-gesture-handler', () => ({}));
  vi.doMock('expo-localization', () => ({}));
  vi.doMock('@/components/dropdowns/FileOptions.dropdown', () => ({}));
  vi.doMock('@/components/modals/FileName.modal', () => ({}));
  vi.doMock('@/components/modals/NoteDetails.modal', () => ({ TrashedNoteDetailsModal: () => null }));
  vi.doMock('@/hooks/useTrashSection', () => ({
    useTrashSection: (section) => ({
      section,
      items: items[section],
      total: items[section].length,
      pagination: { currentPage: 0 },
      counts: [],
      errors: [],
    }),
  }));
  const { default: TrashPage } = await import('../src/app/(tabs)/trash');
  const show = () => act(() => gallery.root.render(createElement(TrashPage)));
  return { ...gallery, items, show };
}

it('keeps Trash file names separate from their folders and leaves slashes in note titles', async () => {
  const { items, labels, show } = await setupTrash();
  const entry = { serverId: 's', shelfId: 'personal', deletedAt: new Date(2026, 11, 25, 16, 30) };
  items.files.push(
    { ...entry, id: '1', kind: 'file', name: 'work/taxes/report.pdf', size: 1024 },
    { ...entry, id: '2', kind: 'file', name: 'archive', isDirectory: true }
  );
  items.notes.push({ ...entry, id: '3', kind: 'note', name: 'Ideas / plans' });
  show();
  expect(labels.map(({ children }) => children)).toEqual([
    'report.pdf',
    'Personal',
    '/work/taxes',
    '1.0 KB · 25 Dec 2026',
    'archive',
    'Personal',
    '/',
    '25 Dec 2026',
    'Ideas / plans',
    'Personal',
    '25 Dec 2026',
  ]);
});

it('previews files and notes, sweeps only editable rows and restores one item without clearing the others', async () => {
  const { buttons, checks, shelves, items, layout, openModal, rows, server, show, viewer } = await setupTrash();
  vi.useFakeTimers();
  onTestFinished(() => vi.useRealTimers());
  vi.stubGlobal('requestAnimationFrame', (tick) => setTimeout(() => tick(performance.now()), 16));
  vi.stubGlobal('cancelAnimationFrame', clearTimeout);
  vi.stubGlobal('window', Object.assign(new EventTarget(), window));
  vi.stubGlobal('document', new EventTarget());
  server.client.trash.change = vi.fn(async () => ({ count: 1 }));
  shelves.push({ id: 'shared', serverId: 's', name: 'Shared', access: 'read' });
  const file = {
    serverId: 's',
    shelfId: 'personal',
    deletedAt: new Date(),
    kind: 'file',
    id: 'a',
    name: 'work/a.html',
  };
  items.files.push(file, { ...file, id: 'b', shelfId: 'shared' }, { ...file, id: 'c', isDirectory: true });
  const note = { ...file, kind: 'note', name: 'Plans' };
  items.notes.push(note, { ...note, id: 'd', name: 'Shopping' });
  show();
  const viewport = {
    scrollTop: 0,
    scrollHeight: 300,
    getBoundingClientRect: () => ({ top: 0, bottom: 300, height: 300 }),
    setPointerCapture() {},
    hasPointerCapture: () => false,
  };
  layout().scrollerRef.current = { getNativeScrollRef: () => viewport };
  const restores = () => buttons.filter((button) => button.accessibilityLabel === 'trash.restoreItem');
  expect(checks).toHaveLength(5);
  expect(checks[1].disabled).toBe(true);
  expect(restores()).toHaveLength(4);
  const click = (index) => act(() => rows[index].onPress({ nativeEvent: { detail: 1 } }));
  click(1);
  expect(viewer.mock.lastCall[0]).toMatchObject({
    index: 1,
    items: [
      { fileUri: file.name, trashId: 'a' },
      { fileUri: file.name, trashId: 'b' },
    ],
  });
  act(() => viewer.mock.lastCall[0].onClose());
  click(3);
  expect(openModal.mock.lastCall[0].props.noteId).toBe('a');

  const sweep = async (start, end) => {
    const pointer = { isPrimary: true, button: 0, buttons: 1, pointerId: 1, clientX: 20, clientY: start * 50 + 25 };
    rows[start].onPointerDown({ nativeEvent: pointer });
    await advance(330);
    act(() => {
      for (const type of ['pointermove', 'pointerup'])
        window.dispatchEvent(Object.assign(new Event(type), pointer, { clientY: end * 50 + 25 }));
    });
    click(start);
  };
  await sweep(0, 4);
  expect(checks.map((check) => check.checked)).toEqual([true, false, true, false, false]);
  await sweep(4, 3);
  expect(checks.map((check) => check.checked)).toEqual([true, false, true, true, true]);
  await act(async () => restores()[2].onPress());
  expect(server.client.trash.change).toHaveBeenCalledExactlyOnceWith({
    action: 'restore',
    kind: 'note',
    ids: ['a'],
    shelfIds: ['personal'],
  });
  expect(checks.map((check) => check.checked)).toEqual([true, false, true, false, true]);
  await act(async () => restores()[0].onPress());
  expect(server.client.trash.change).toHaveBeenLastCalledWith({
    action: 'restore',
    kind: 'file',
    ids: ['a'],
    shelfIds: ['personal'],
  });
  expect(checks.map((check) => check.checked)).toEqual([false, false, true, false, true]);
});

it('groups by deletion day and previews only photos, even with repeated IDs across servers and albums', async () => {
  const { feed, grid, shelves, items, server, servers, show, viewer } = await setupTrash();
  servers.push({ ...server, id: 'work' });
  shelves.push({ ...shelves[0], serverId: 'work' });
  const photo = feed.items[0];
  const album = { ...photo, type: 'album', name: 'Trips' };
  const work = { ...photo, serverId: 'work', capturedAt: new Date(2024, 4, 1) };
  for (const gallery of [album, photo, work]) {
    items.photos.push({ ...gallery, gallery, kind: gallery.type, deletedAt: new Date(2026, 11, 25) });
  }
  show();
  expect(grid().galleryGroups).toHaveLength(1);
  act(() => grid().onSelectPhoto('work:copy'));
  expect(viewer.mock.lastCall[0]).toMatchObject({
    index: 1,
    items: [
      { kind: 'media', serverId: 's', mediaId: 'copy', gallery: { id: 'copy' } },
      { serverId: 'work', mediaId: 'copy', gallery: { capturedAt: work.capturedAt } },
    ],
  });
});

it('uses Gallery shelf labels and marks for the current page of Trash photos', async () => {
  const { feed, grid, shelves, items, labels, layout, show } = await setupTrash();
  shelves.push({ id: 'family', name: 'Family', serverId: 's', color: '#123456', access: 'edit' });
  const sourceLabels = () => labels.map(({ children }) => Children.toArray(children).join(''));
  const addPhoto = (gallery) => {
    items.photos.push({ ...gallery, gallery, kind: 'photo', deletedAt: new Date(2) });
    show();
  };
  addPhoto(feed.items[0]);
  expect(grid().showSourceMarks).toBe(false);
  expect(sourceLabels()).toEqual(['HP', 'Home / Personal']);
  addPhoto({ ...feed.items[0], id: 'other', shelfId: 'family', shelfName: 'Family' });
  expect(grid().showSourceMarks).toBe(true);
  expect(grid().sources.get('s:family')).toMatchObject({ mark: 'HF', shelf: { color: '#123456' } });
  expect(sourceLabels()).toEqual(['HP', 'Home / Personal', 'HF', 'Home / Family']);
  const [personal, family] = grid().galleryGroups[0].items;
  act(() => grid().onToggleItemSelection(personal));
  act(() => grid().onToggleItemSelection(personal, 'add'));
  expect(grid().selectedItemKeys.has('s:copy')).toBe(true);
  expect(galleryAction(layout, 'trash.delete').disabled).toBe(false);
  act(() => grid().onToggleItemSelection(family));
  expect(galleryAction(layout, 'trash.delete').disabled).toBe(true);
  expect(galleryAction(layout, 'trash.restoreSelected').disabled).toBe(false);
});

it('distinguishes identical shelf IDs and initials across servers and keeps cross-shelf photo actions available', async () => {
  const { feed, grid, shelves, layout, openModal, server, servers, show } = await setupGallery();
  server.baseUrl = 'https://one.test';
  servers.push({ ...server, id: 's2', baseUrl: 'https://two.test' });
  shelves.push({ ...shelves[0], serverId: 's2' });
  show();
  expect(grid().showSourceMarks).toBe(false);
  feed.items.push({ ...feed.items[0], serverId: 's2' });
  show();
  const { visible } = layout().subheader.props;
  expect(visible.map((source) => source.label)).toEqual([
    'Home · https://one.test / Personal',
    'Home · https://two.test / Personal',
  ]);
  expect(visible.map((source) => source.mark)).toEqual(['HP', 'HP2']);
  selectServerItems(grid);
  expect(grid().showSourceMarks).toBe(true);
  expect(galleryAction(layout, 'albums.add')).toMatchObject({ disabled: true, hint: 'gallery.review.oneSource' });
  expect(galleryAction(layout, 'files.moveCopy').disabled).toBe(false);
  expect(galleryAction(layout, 'trash.move').disabled).toBe(false);
  shelves[1].access = 'read';
  show();
  expect(galleryAction(layout, 'files.moveCopy')).toMatchObject({ disabled: true, hint: 'gallery.review.edit' });
  expect(galleryAction(layout, 'trash.move').disabled).toBe(true);
  galleryAction(layout, 'gallery.review.title').onPress();
  const { selected, onDeselect } = openModal.mock.lastCall[0].props;
  expect(selected.map((source) => source.items.length)).toEqual([1, 1]);
  act(() => onDeselect(selected[1].items));
  expect(grid().selectedItemKeys).toEqual(new Set(['s:copy']));
  expect(galleryAction(layout, 'albums.add').disabled).toBe(false);
});

it('clears only the completed album when a photo has the same ID', async () => {
  const { feed, grid, layout, openModal, show } = await setupGallery();
  feed.items.push({ ...feed.items[0], type: 'album', name: 'Album' });
  show();
  selectServerItems(grid);
  expect(grid().selectedItemKeys.size).toBe(2);
  galleryAction(layout, 'albums.add').onPress();
  act(() => openModal.mock.lastCall[0].props.onCompleted({ completedAlbumIds: ['copy'], completedPhotoIds: [] }));
  expect(grid().selectedItemKeys).toEqual(new Set(['s:copy']));
});

it('identifies incomplete files and albums independently and narrows a selection without changing the grid', async () => {
  const { feed, grid, layout, openModal, show } = await setupGallery();
  feed.items.push(
    { ...feed.items[0], id: 'bad', name: 'missing.jpg', incomplete: true },
    { ...feed.items[0], id: 'partial', name: 'partial.jpg', version: undefined },
    { ...feed.items[0], id: 'album', type: 'album', name: 'Album' }
  );
  show();
  const tiles = galleryTiles(grid);
  selectServerItems(grid);
  expect(galleryAction(layout, 'files.moveCopy')).toMatchObject({
    disabled: true,
    hint: 'gallery.review.noAlbums · gallery.review.incomplete',
  });
  expect(galleryAction(layout, 'trash.move').disabled).toBe(false);
  expect(galleryAction(layout, 'albums.add').disabled).toBe(false);
  galleryAction(layout, 'gallery.review.title').onPress();
  const {
    selected: [source],
    onDeselect,
  } = openModal.mock.lastCall[0].props;
  expect(source.incomplete.map((item) => item.name).sort()).toEqual(['missing.jpg', 'partial.jpg']);
  expect(source.albums.map((item) => item.name)).toEqual(['Album']);
  act(() => onDeselect(source.albums));
  expect(galleryAction(layout, 'files.moveCopy').hint).toBe('gallery.review.incomplete');
  act(() => onDeselect(source.incomplete));
  expect(galleryAction(layout, 'files.moveCopy').disabled).toBe(false);
  expect(galleryTiles(grid)).toEqual(tiles);
});

it('drops cached server photos even during a touch when the shelf list confirms revoked access', async () => {
  const { grid, shelves, loadedShelfServers, show } = await setupGallery();
  loadedShelfServers.add('s');
  show();
  const tiles = () => grid().galleryGroups.flatMap((group) => group.items.map((item) => item.id));
  expect(tiles()).toContain('copy');
  act(() => grid().onTouchStart());
  shelves.length = 0;
  show();
  expect(tiles()).toEqual(['one']);
});

it('keeps the source visible while permissions load and restricts Trash for mixed shelves with albums', async () => {
  const { feed, grid, shelves, layout, show } = await setupGallery();
  const family = {
    ...feed.items[0],
    id: 'album',
    type: 'album',
    name: 'Spring',
    shelfId: 'family',
    shelfName: 'Family',
  };
  feed.items.push(family);
  show();
  expect(grid().sources.get('s:family').label).toBe('Home / Family');
  selectServerItems(grid);
  expect(galleryAction(layout, 'trash.move')).toMatchObject({
    disabled: true,
    hint: 'gallery.review.oneSource · gallery.review.unknown',
  });
  shelves.push(
    { serverId: 's', id: 'family', name: 'Family', access: 'edit' },
    { serverId: 's', id: 'friends', name: 'Friends', access: 'edit' }
  );
  show();
  expect(grid().sources.get('s:family').mark).toBe('HFa');
  expect(grid().sources.get('s:friends').mark).toBe('HFr');
  expect(galleryAction(layout, 'trash.move')).toMatchObject({
    disabled: true,
    hint: 'gallery.review.oneSource',
  });
  act(() => grid().onToggleItemSelection(family));
  expect(galleryAction(layout, 'trash.move').disabled).toBe(false);
});

async function setupPagedGallery() {
  const gallery = await setupGallery();
  const { device } = gallery;
  device.hasMore = true;
  device.loadMore = vi.fn(() => {
    device.loadingMore = true;
  });
  device.items = Array.from({ length: 60 }, (_, i) => ({ ...device.items[0], id: String(i), creationTime: 100 - i }));
  gallery.show();
  return gallery;
}

const scrollEvent = (y, height) => ({
  nativeEvent: { contentOffset: { y }, contentSize: { height }, layoutMeasurement: { height: 700 } },
});

it('pages the camera roll inside the viewer and returns to the last viewed tile', async () => {
  const { device, grid, screen, show, viewer } = await setupPagedGallery();
  const current = () => viewer.mock.lastCall[0];
  const revealPhoto = vi.fn();
  grid().ref.current = { revealPhoto };
  act(() => grid().onSelectPhoto('device:0'));
  expect(device.loadMore).not.toHaveBeenCalled();
  act(() => current().onIndexChange(56));
  expect(screen.viewerId).toBe('56');
  expect(device.loadMore).toHaveBeenCalledOnce();
  act(() => current().onLoadMore());
  expect(device.loadMore).toHaveBeenCalledOnce();
  device.items.push({ ...device.items[0], id: '60', creationTime: 40 });
  device.loadingMore = device.hasMore = false;
  show();
  expect(current().index).toBe(56);
  expect(current().onLoadMore).toBeUndefined();
  act(() => current().onIndexChange(60));
  act(() => current().onClose());
  expect(screen.viewerId).toBeUndefined();
  expect(revealPhoto).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: '60', serverId: 'device' }));
});

it('pages past albums on TV, pauses on a stalled server and restores focus to the final photo', async () => {
  const { feed, grid, show, viewer } = await setupGallery('tv');
  feed.hasMore = true;
  show();
  act(() => grid().onSelectPhoto('s:copy'));
  expect(feed.loadMore).toHaveBeenCalledOnce();
  feed.items.push({ ...feed.items[0], id: 'album', type: 'album', name: 'Album' });
  show();
  expect(feed.loadMore).toHaveBeenCalledTimes(2);
  feed.paused = true;
  show();
  expect(feed.loadMore).toHaveBeenCalledTimes(2);
  act(() => viewer.mock.lastCall[0].onLoadMore());
  expect(feed.loadMore).toHaveBeenCalledTimes(3);
  feed.hasMore = false;
  feed.items.push({ ...feed.items[0], id: 'next' });
  show();
  expect(viewer.mock.lastCall[0].items.map((item) => item.mediaId)).toEqual(['copy', 'next']);
  expect(viewer.mock.lastCall[0].onLoadMore).toBeUndefined();
  act(() => viewer.mock.lastCall[0].onIndexChange(1));
  act(() => viewer.mock.lastCall[0].onClose());
  expect(grid().preferredItemKey).toBe('s:next');
});

it('updates the Android grid and pages from the settled offset even when the last scroll event was skipped', async () => {
  const { device, grid, layout, startUploads } = await setupPagedGallery();
  const { ref, scrollMetricsRef } = grid();
  const offsets = [];
  ref.current = { updateViewport: () => offsets.push(scrollMetricsRef.current.offsetY) };
  const send = (name, y, height = 2700) => act(() => layout()[name](scrollEvent(y, height)));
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
  act(() => layout().onContentSizeChange(300, 2400));
  send('onScrollEndDrag', 300, 2400);
  expect(offsets).toEqual([200, 400, 1900, 3300, 1700, 300]);
  expect(startUploads).not.toHaveBeenCalled();
});

it('fills space below a merged Android row without another gesture or repeated page requests', async () => {
  const { device, grid, show, startUploads } = await setupPagedGallery();
  expect(device.loadMore).not.toHaveBeenCalled();
  act(grid().onFillViewport);
  expect(device.loadMore).toHaveBeenCalledOnce();
  show();
  act(grid().onFillViewport);
  expect(device.loadMore).toHaveBeenCalledOnce();
  device.loadingMore = false;
  device.error = 'load';
  show();
  expect(grid().onFillViewport).toBeUndefined();
  device.error = undefined;
  device.hasMore = false;
  show();
  expect(grid().onFillViewport).toBeUndefined();
  expect(startUploads).not.toHaveBeenCalled();
});

it('waits for Android to measure the merged page after momentum ends and respects a new gesture', async () => {
  const { grid, layout, server, show, startUploads } = await setupGallery();
  show();
  const { scrollMetricsRef, onScrollToOffset, scrollViewRef } = grid();
  const { onMomentumScrollEnd, onContentSizeChange, onScroll } = layout();
  const scrollTo = vi.fn();
  scrollViewRef.current = { scrollTo };
  onMomentumScrollEnd(scrollEvent(1439, 4324));
  // The grid resolves the server photo in its new local day before native layout catches up.
  scrollMetricsRef.current.offsetY = 3779;
  onScrollToOffset(3779);
  onContentSizeChange(300, 4364);
  expect(scrollTo).not.toHaveBeenCalled();
  onContentSizeChange(300, 4479);
  expect(scrollTo).toHaveBeenCalledExactlyOnceWith({ y: 3779, animated: false });
  scrollMetricsRef.current.offsetY = 4000;
  onScrollToOffset(4000);
  onScroll(scrollEvent(3000, 4479));
  onContentSizeChange(300, 4700);
  expect(scrollTo).toHaveBeenCalledOnce();
  expect(scrollMetricsRef.current.offsetY).toBe(3000);
  scrollMetricsRef.current.offsetY = 4100;
  onScrollToOffset(4100);
  server.client.account = { id: 'b' };
  show();
  layout().onContentSizeChange(300, 4800);
  server.client.account = { id: 'a' };
  show();
  layout().onContentSizeChange(300, 4900);
  expect(scrollTo).toHaveBeenCalledOnce();
  expect(startUploads).not.toHaveBeenCalled();
});

it('shows settings inline after denial and keeps server photos visible until access returns', async () => {
  const { buttons, device, grid, labels, openSettings, show, startUploads } = await setupGallery();
  device.permission = { granted: false, status: 'denied', canAskAgain: true };
  show();
  expect(labels.map((label) => label.children)).toContain('phone.permission.settingsHelp');
  expect(grid().galleryGroups[0].items).toMatchObject([{ id: 'copy' }]);
  expect(buttons.map((button) => button.children)).toEqual(['phone.openSettings']);
  buttons[0].onPress();
  expect(openSettings).toHaveBeenCalledOnce();
  device.permission = { granted: true, status: 'limited' };
  show();
  expect(labels.map((label) => label.children)).toEqual(['phone.permission.limited']);
  expect(buttons.map((button) => button.children)).toEqual(['phone.permission.manage']);
  expect(startUploads).not.toHaveBeenCalled();
});
