import { act, Children, createElement, useEffect } from 'react';
import { createTestRoot } from './react-root.mjs';
import { expect, it, vi } from 'vitest';

async function setupGallery(isTV = false) {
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
    groupId: 'personal',
    groupName: 'Personal',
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
  const startUploads = vi.fn();
  const labels = [];
  const loader = vi.fn();
  const loadingState = vi.fn(() => null);
  const Container = ({ children }) => children;
  const styled = (Component) => (css) => (props) => createElement(Component, { ...props, css: css.join('') });
  styled.View = styled.Pressable = () => Container;
  vi.doMock('styled-components/native', () => ({ default: styled }));
  vi.doMock('react-native', () => ({
    Linking: { openSettings },
    Platform: { OS: 'android', isTV },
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
    EmptyState: () => null,
    Select: () => null,
    Icon: { Plus: () => null },
    ...(await import('./theme.mjs')),
    outlineOffset: () => '',
    useModal: () => ({ openModal }),
    Text: Object.assign(() => null, {
      H3: () => null,
      S: (props) => {
        labels.push(props);
        return null;
      },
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
    labels.length = buttons.length = 0;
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
  const groups = [{ id: 'personal', serverId: 's', name: 'Personal', personal: true, access: 'owner' }];
  const loadedGroupServers = new Set();
  vi.doMock('@/hooks/useGroupList', () => ({
    useGroupList: () => ({
      groups,
      loadedGroupServers,
      groupErrors: [],
      includedGroups: groups,
      isGroupIncluded: (group) => !group.excluded,
    }),
    getGroupKey: (group) => group.serverId + ':' + (group.groupId ?? group.id),
    canEditGroup: (group) => group.access !== 'read',
    canAdminGroup: vi.fn(),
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
  const show = (key) => act(() => root.render(createElement(GalleryBrowser, { key })));
  return {
    buttons,
    device,
    feed,
    grid,
    groups,
    invalidateDeviceMediaMatches,
    loadedGroupServers,
    labels,
    layout,
    loader,
    loadingState,
    openModal,
    openSettings,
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
  const { grid, layout, show } = await setupGallery(true);
  const tiles = () => grid.mock.lastCall[0];
  show();
  for (const key of ['s:copy', 'other:copy', 's:copy']) {
    act(() => tiles().onItemFocus(key));
    expect(tiles().preferredItemKey).toBeUndefined();
  }
  act(() => layout.mock.lastCall[0].refresh.onRefreshStart());
  expect(tiles().preferredItemKey).toBe('s:copy');
});

it('returns TV focus to the viewed photo and each album on the way back to Gallery', async () => {
  const { feed, grid, layout, show, viewer } = await setupGallery(true);
  const tiles = () => grid.mock.lastCall[0];
  const page = () => layout.mock.lastCall[0];
  feed.items.push({ ...feed.items[0], id: 'next' });
  show();
  for (const id of ['family', 'holiday']) {
    const album = { ...feed.items[0], type: 'album', id, name: id };
    act(() => tiles().onItemFocus('s:album:' + id));
    act(() => tiles().onOpenAlbum(album));
    expect(page().subheader.props.children.props.canEdit).toBe(false);
  }
  expect(page().action).toBeFalsy();
  act(() => tiles().onItemFocus('s:copy'));
  act(() => tiles().onSelectPhoto('s:copy'));
  act(() => viewer.mock.lastCall[0].onIndexChange(1));
  act(() => viewer.mock.lastCall[0].onClose());
  expect(tiles().preferredItemKey).toBe('s:next');
  for (const id of ['holiday', 'family']) {
    act(() => page().back.onPress());
    expect(tiles().preferredItemKey).toBe('s:album:' + id);
  }
  expect(page().back).toBeUndefined();
});

it.each(['populated', 'empty'])('keeps one startup loader until the gallery is %s', async (result) => {
  const { feed, loader, loadingState, startup } = await setupGallery(true);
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
  expect(grid.mock.lastCall[0].galleryGroups[0].items).toMatchObject([{ id: 'one' }]);
  act(() => grid.mock.lastCall[0].onSelectPhoto('device:one'));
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

it('keeps an open server photo during Camera Roll matching but closes it on loss of group access', async () => {
  const { grid, device, groups, loadedGroupServers, show, viewer } = await setupGallery();
  const unmounted = vi.fn();
  viewer.mockImplementation(() => {
    useEffect(() => unmounted, []);
    return null;
  });
  show();
  act(() => grid.mock.lastCall[0].onSelectPhoto('s:copy'));
  expect(viewer).toHaveBeenCalled();
  device.reserved = new Set(['copy']);
  show();
  expect(unmounted).not.toHaveBeenCalled();
  const { items, index } = viewer.mock.lastCall[0];
  expect(items[index].mediaId).toBe('copy');
  groups.length = 0;
  loadedGroupServers.add('s');
  show();
  expect(unmounted).toHaveBeenCalledOnce();
});

it('keeps a single-source grid in place and offers review in Actions without adding a subheader', async () => {
  const { grid, layout, openModal, show } = await setupGallery();
  show();
  const current = () => grid.mock.lastCall[0];
  const header = () => layout.mock.lastCall[0];
  expect(current().virtualize).toBe(true);
  act(() => header().options.props.onShowDeviceMediaChange(false));
  expect(current().virtualize).toBe(true);
  const [photo] = current().galleryGroups[0].items;
  expect(header().subheader).toBeNull();
  act(() => current().onToggleItemSelection(photo));
  expect(header().subheader).toBeNull();
  galleryAction(layout, 'gallery.review.title').onPress();
  expect(openModal).toHaveBeenCalledOnce();
  act(() => current().onToggleItemSelection(photo));
  expect(header().selection).toBeUndefined();
  expect(header().subheader).toBeNull();
});

it('keeps a drag additive across repeated hits and incompatible upload and server actions', async () => {
  const { grid, show } = await setupGallery();
  show();
  const current = () => grid.mock.lastCall[0];
  const tiles = current().galleryGroups.flatMap((group) => group.items);
  const local = tiles.find((item) => item.type === 'device-photo');
  const server = tiles.find((item) => item.type === 'photo');
  for (const [first, other, key] of [
    [local, server, 'device:one'],
    [server, local, 's:copy'],
  ]) {
    act(() => current().onToggleItemSelection(first));
    act(() => {
      current().onToggleItemSelection(first, 'add');
      current().onToggleItemSelection(other, 'add');
    });
    expect(current().selectedItemKeys).toEqual(new Set([key]));
    act(() => current().onToggleItemSelection(first));
    expect(current().selectedItemKeys.size).toBe(0);
  }
});

it('holds the touched column and updates a selected phone tile to the current filtered server actions', async () => {
  const { grid, layout, device, feed, show, startUploads } = await setupGallery();
  const [copy] = feed.items;
  feed.items = [];
  show();
  const current = () => grid.mock.lastCall[0];
  const tiles = () => current().galleryGroups.flatMap((group) => group.items);
  const [local] = tiles();
  act(() => current().onTouchStart());
  act(() => current().onToggleItemSelection(local));
  device.statuses.one = 'on-server';
  feed.items = [
    { ...copy, id: 'unrelated', createdAt: new Date(500) },
    { ...copy, createdAt: new Date(900) },
  ];
  show();
  expect(tiles()).toEqual([local]);
  expect(current().selectedItemKeys).toEqual(new Set(['device:one']));
  act(() => current().onTouchEnd());
  expect(tiles()).toMatchObject([{ id: 'unrelated' }, { id: 'copy', deviceId: 'one', createdAt: new Date(1) }]);
  expect(current().selectedItemKeys).toEqual(new Set(['device:one']));
  expect(galleryAction(layout, 'files.moveCopy').disabled).toBe(false);
  feed.items.pop();
  show();
  expect(tiles()).toMatchObject([{ id: 'unrelated' }, { type: 'device-photo', id: 'one', badgeStatus: 'on-server' }]);
  expect(current().selectedItemKeys).toEqual(new Set(['device:one']));
  expect(layout.mock.lastCall[0].selection.actions.props.disabled).toBe(false);
  expect(startUploads).not.toHaveBeenCalled();
});

it('shows a verified move on the phone day with only current destination actions and an explicit backup option', async () => {
  const { grid, layout, device, groups, loadedGroupServers, feed, show, openModal, startUploads } =
    await setupGallery();
  const group = { id: 'family', name: 'Family', serverId: 's', access: 'read' };
  groups.push(group);
  loadedGroupServers.add('s');
  const photo = {
    ...feed.items[0],
    groupId: group.id,
    groupName: group.name,
    contentVersion: 'full',
    createdAt: new Date(500000000),
  };
  feed.items = [photo];
  device.statuses.one = 'in-server-trash';
  device.moves.one = { mediaId: photo.id, groupId: group.id, contentVersion: photo.contentVersion };
  const current = () => grid.mock.lastCall[0];
  const tiles = () => current().galleryGroups.flatMap((section) => section.items);
  show();
  expect(tiles()).toMatchObject([
    {
      id: 'copy',
      deviceId: 'one',
      groupName: 'Family',
      badgeStatus: 'moved',
      personalStatus: 'in-server-trash',
      createdAt: new Date(1),
      deviceItem: device.items[0],
    },
  ]);
  act(() => current().onToggleItemSelection(tiles()[0]));
  expect(galleryAction(layout, 'files.moveCopy').disabled).toBe(true);
  expect(galleryAction(layout, 'trashActions.move').disabled).toBe(true);
  group.access = 'edit';
  show();
  expect(galleryAction(layout, 'files.moveCopy').disabled).toBe(false);
  galleryAction(layout, 'collision.again').onPress();
  expect(startUploads).not.toHaveBeenCalled();
  act(() => openModal.mock.lastCall[0].props.onSelect({ serverId: 's' }));
  expect(startUploads).toHaveBeenCalledExactlyOnceWith([device.items[0]], { serverId: 's' });
  group.excluded = true;
  show();
  expect(tiles()).toMatchObject([{ type: 'device-photo', id: 'one', badgeStatus: 'in-server-trash' }]);
  expect(JSON.stringify(tiles())).not.toContain('Family');
  group.excluded = false;
  feed.items = [{ ...photo, contentVersion: 'different' }];
  show();
  expect(tiles().map(({ id }) => id)).toEqual(['copy', 'one']);
  feed.items = [photo];
  groups.pop();
  show();
  expect(tiles()).toMatchObject([{ type: 'device-photo', id: 'one' }]);
  expect(JSON.stringify(tiles())).not.toContain('Family');
});

it('waits for scroll end when the native scroller cancels a grid touch', async () => {
  const { grid, layout, feed, show } = await setupGallery();
  const [copy] = feed.items;
  feed.items = [];
  show();
  const current = () => grid.mock.lastCall[0];
  const tiles = () => current().galleryGroups.flatMap((group) => group.items);
  act(() => current().onTouchStart());
  act(() => layout.mock.lastCall[0].onScrollBeginDrag());
  act(() => current().onTouchEnd());
  feed.items.push(copy);
  show();
  expect(tiles().map(({ id }) => id)).toEqual(['one']);
  act(() => layout.mock.lastCall[0].onScrollEndDrag(scrollEvent(100, 1800)));
  expect(tiles().map(({ id }) => id)).toEqual(['copy', 'one']);
});

it('offers upload for selected phone photos and clears selection when the upload starts', async () => {
  const { grid, layout, openModal, show, startUploads } = await setupGallery();
  show();
  const tile = grid.mock.lastCall[0].galleryGroups
    .flatMap((group) => group.items)
    .find((item) => item.type === 'device-photo');
  act(() => grid.mock.lastCall[0].onToggleItemSelection(tile));
  const { selection } = layout.mock.lastCall[0];
  expect(selection.actions.props.disabled).toBe(false);
  selection.actions.props.onPress();
  expect(startUploads).not.toHaveBeenCalled();
  startUploads.mockReturnValue(true);
  const target = { serverId: 's', groupId: 'group' };
  act(() => openModal.mock.lastCall[0].props.onSelect(target));
  expect(startUploads).toHaveBeenCalledWith([tile.deviceItem], target);
  expect(layout.mock.lastCall[0].selection).toBeUndefined();
});

function galleryAction(layout, label) {
  const { actions } = layout.mock.lastCall[0].selection;
  const menu = actions.props.children({ closeAndRun: (action) => action() });
  return Children.toArray(menu.props.children).find((child) => child.props.label === label)?.props;
}

it('warns once for multiple groups on a server with automatic expiry', async () => {
  const { feed, grid, groups, layout, openModal, server, show } = await setupGallery();
  groups.push({ ...groups[0], id: 'shared', name: 'Shared' });
  feed.items.push({ ...feed.items[0], groupId: 'shared', id: 'other' });
  server.client.trash.retention.mockResolvedValue({ days: 30 });
  const trashMany = vi.fn().mockResolvedValue({ count: 2 });
  server.client.photo = { trashMany };
  show();
  const current = () => grid.mock.lastCall[0];
  const photos = current()
    .galleryGroups.flatMap((group) => group.items)
    .filter((item) => item.type === 'photo');
  act(() => photos.forEach(current().onToggleItemSelection));
  await act(async () => galleryAction(layout, 'trashActions.move').onPress());
  expect(server.client.trash.retention).toHaveBeenCalledOnce();
  expect(trashMany).not.toHaveBeenCalled();
  const confirmation = openModal.mock.lastCall[0].props;
  expect(confirmation.message).toBe('trashExpiry.source\ntrashExpiry.warning');
  await act(async () => confirmation.onConfirm());
  expect(trashMany).toHaveBeenCalledWith({ photoIds: expect.arrayContaining(['copy', 'other']) });
});

it('keeps the warning for the available server when another expiry check fails', async () => {
  const { feed, grid, groups, layout, openModal, server, servers, show } = await setupGallery();
  server.client.trash.retention.mockResolvedValue({ days: 7 });
  const retention = vi.fn().mockRejectedValue(new Error('offline'));
  servers.push({ id: 's2', label: 'Work', client: { ...server.client, trash: { retention } } });
  groups.push({ ...groups[0], serverId: 's2' });
  feed.items.push({ ...feed.items[0], serverId: 's2' });
  show();
  const current = () => grid.mock.lastCall[0];
  const photos = current()
    .galleryGroups.flatMap((group) => group.items)
    .filter((item) => item.type === 'photo');
  act(() => photos.forEach(current().onToggleItemSelection));
  await act(async () => galleryAction(layout, 'trashActions.move').onPress());
  expect(openModal.mock.lastCall[0].props.message).toBe(
    'trashExpiry.source\ntrashExpiry.checkFailed\ntrashExpiry.warning'
  );
});

it('clears only successfully trashed photos and their device matches across servers with identical IDs', async () => {
  const { feed, grid, groups, invalidateDeviceMediaMatches, layout, server, servers, show, toast } =
    await setupGallery();
  server.client.photo = { trashMany: vi.fn().mockResolvedValue({ count: 1 }) };
  const failed = vi.fn().mockRejectedValue(new Error('offline'));
  servers.push({ id: 's2', label: 'Work', client: { ...server.client, photo: { trashMany: failed } } });
  groups.push({ ...groups[0], serverId: 's2' });
  feed.items.push({ ...feed.items[0], serverId: 's2' });
  show();
  const current = () => grid.mock.lastCall[0];
  const photos = current()
    .galleryGroups.flatMap((group) => group.items)
    .filter((item) => item.type === 'photo');
  act(() => photos.forEach(current().onToggleItemSelection));
  await act(async () => galleryAction(layout, 'trashActions.move').onPress());
  expect(failed).toHaveBeenCalledWith({ photoIds: ['copy'] });
  expect(invalidateDeviceMediaMatches.mock.calls).toEqual([['s', 'a', ['copy']]]);
  expect(current().selectedItemKeys).toEqual(new Set(['s2:copy']));
  expect(toast.success).toHaveBeenCalledWith('gallery.trashed');
  expect(toast.error).toHaveBeenCalledWith('gallery.serverFailed');
});

it('confirms album removal and leaves photos from subalbums selected', async () => {
  const { feed, grid, layout, openModal, server, show } = await setupGallery();
  const removePhotos = vi.fn().mockResolvedValue(undefined);
  server.client.album = { removePhotos };
  feed.items[0].parentAlbumId = 'album';
  feed.items.push({ ...feed.items[0], id: 'nested', parentAlbumId: 'subalbum' });
  show();
  const current = () => grid.mock.lastCall[0];
  act(() => current().onOpenAlbum({ ...feed.items[0], type: 'album', id: 'album', name: 'Spring' }));
  const photos = current().galleryGroups.flatMap((group) => group.items);
  act(() => photos.forEach(current().onToggleItemSelection));
  galleryAction(layout, 'albums.remove').onPress();
  expect(removePhotos).not.toHaveBeenCalled();
  await act(async () => openModal.mock.lastCall[0].props.onConfirm());
  expect(removePhotos).toHaveBeenCalledWith('album', { photoIds: ['copy'] });
  expect(current().selectedItemKeys).toEqual(new Set(['s:nested']));
});

it('distinguishes identical group IDs and initials across servers and keeps cross-group photo actions available', async () => {
  const { feed, grid, groups, layout, openModal, server, servers, show } = await setupGallery();
  server.baseUrl = 'https://one.test';
  servers.push({ ...server, id: 's2', baseUrl: 'https://two.test' });
  groups.push({ ...groups[0], serverId: 's2' });
  show();
  expect(grid.mock.lastCall[0].showSourceMarks).toBe(false);
  feed.items.push({ ...feed.items[0], serverId: 's2' });
  show();
  const current = () => grid.mock.lastCall[0];
  const { visible } = layout.mock.lastCall[0].subheader.props;
  expect(visible.map((source) => source.label)).toEqual([
    'Home · https://one.test / Personal',
    'Home · https://two.test / Personal',
  ]);
  expect(visible.map((source) => source.mark)).toEqual(['HP', 'HP2']);
  const photos = current()
    .galleryGroups.flatMap((group) => group.items)
    .filter((item) => item.type === 'photo');
  act(() => photos.forEach(current().onToggleItemSelection));
  expect(current().showSourceMarks).toBe(true);
  expect(galleryAction(layout, 'albums.add')).toMatchObject({ disabled: true, hint: 'gallery.review.oneSource' });
  expect(galleryAction(layout, 'files.moveCopy').disabled).toBe(false);
  expect(galleryAction(layout, 'trashActions.move').disabled).toBe(false);
  groups[1].access = 'read';
  show();
  expect(galleryAction(layout, 'files.moveCopy')).toMatchObject({ disabled: true, hint: 'gallery.review.edit' });
  expect(galleryAction(layout, 'trashActions.move').disabled).toBe(true);
  galleryAction(layout, 'gallery.review.title').onPress();
  const { selected, onDeselect } = openModal.mock.lastCall[0].props;
  expect(selected.map((source) => source.items.length)).toEqual([1, 1]);
  act(() => onDeselect(selected[1].items));
  expect(current().selectedItemKeys).toEqual(new Set(['s:copy']));
  expect(galleryAction(layout, 'albums.add').disabled).toBe(false);
});

it('clears only the completed album when a photo has the same ID', async () => {
  const { feed, grid, layout, openModal, show } = await setupGallery();
  feed.items.push({ ...feed.items[0], type: 'album', name: 'Album' });
  show();
  const current = () => grid.mock.lastCall[0];
  const tiles = current().galleryGroups.flatMap((group) => group.items);
  act(() => tiles.filter((item) => item.type !== 'device-photo').forEach(current().onToggleItemSelection));
  expect(current().selectedItemKeys.size).toBe(2);
  galleryAction(layout, 'albums.add').onPress();
  act(() => openModal.mock.lastCall[0].props.onAdded({ completedAlbumIds: ['copy'], completedPhotoIds: [] }));
  expect(current().selectedItemKeys).toEqual(new Set(['s:copy']));
});

it('identifies incomplete files and albums independently and narrows a selection without changing the grid', async () => {
  const { feed, grid, layout, openModal, show } = await setupGallery();
  feed.items.push(
    { ...feed.items[0], id: 'bad', name: 'missing.jpg', incomplete: true },
    { ...feed.items[0], id: 'partial', name: 'partial.jpg', version: undefined },
    { ...feed.items[0], id: 'album', type: 'album', name: 'Album' }
  );
  show();
  const tiles = grid.mock.lastCall[0].galleryGroups.flatMap((group) => group.items);
  act(() => tiles.filter((item) => item.type !== 'device-photo').forEach(grid.mock.lastCall[0].onToggleItemSelection));
  expect(galleryAction(layout, 'files.moveCopy')).toMatchObject({
    disabled: true,
    hint: 'gallery.review.noAlbums · gallery.review.incomplete',
  });
  expect(galleryAction(layout, 'trashActions.move').disabled).toBe(false);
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
  expect(grid.mock.lastCall[0].galleryGroups.flatMap((group) => group.items)).toEqual(tiles);
});

it('drops cached server photos even during a touch when the group list confirms revoked access', async () => {
  const { grid, groups, loadedGroupServers, show } = await setupGallery();
  loadedGroupServers.add('s');
  show();
  const current = () => grid.mock.lastCall[0];
  const tiles = () => current().galleryGroups.flatMap((group) => group.items.map((item) => item.id));
  expect(tiles()).toContain('copy');
  act(() => current().onTouchStart());
  groups.length = 0;
  show();
  expect(tiles()).toEqual(['one']);
});

it('keeps the source visible while permissions load and restricts Trash for mixed groups with albums', async () => {
  const { feed, grid, groups, layout, show } = await setupGallery();
  const family = {
    ...feed.items[0],
    id: 'album',
    type: 'album',
    name: 'Spring',
    groupId: 'family',
    groupName: 'Family',
  };
  feed.items.push(family);
  show();
  const current = () => grid.mock.lastCall[0];
  const tiles = current().galleryGroups.flatMap((group) => group.items);
  expect(current().sources.get('s:family').label).toBe('Home / Family');
  act(() => tiles.filter((item) => item.type !== 'device-photo').forEach(current().onToggleItemSelection));
  expect(galleryAction(layout, 'trashActions.move')).toMatchObject({
    disabled: true,
    hint: 'gallery.review.oneSource · gallery.review.unknown',
  });
  groups.push(
    { serverId: 's', id: 'family', name: 'Family', access: 'edit' },
    { serverId: 's', id: 'friends', name: 'Friends', access: 'edit' }
  );
  show();
  expect(current().sources.get('s:family').mark).toBe('HFa');
  expect(current().sources.get('s:friends').mark).toBe('HFr');
  expect(galleryAction(layout, 'trashActions.move')).toMatchObject({
    disabled: true,
    hint: 'gallery.review.oneSource',
  });
  act(() => current().onToggleItemSelection(family));
  expect(galleryAction(layout, 'trashActions.move').disabled).toBe(false);
});

it('keeps TV gallery controls read-only, including inside albums', async () => {
  const { grid, layout, show } = await setupGallery(true);
  show();
  expect(layout.mock.lastCall[0].action).toBe(false);
  act(() => grid.mock.lastCall[0].onOpenAlbum({ id: 'album', type: 'album', serverId: 's', name: 'Album' }));
  expect(layout.mock.lastCall[0].subheader.props.children.props.canEdit).toBe(false);
  act(() => layout.mock.lastCall[0].back.onPress());
  expect(layout.mock.lastCall[0].back).toBeUndefined();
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
  grid.mock.lastCall[0].ref.current = { revealPhoto };
  act(() => grid.mock.lastCall[0].onSelectPhoto('device:0'));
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
  const { feed, grid, show, viewer } = await setupGallery(true);
  feed.hasMore = true;
  show();
  act(() => grid.mock.lastCall[0].onSelectPhoto('s:copy'));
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
  expect(grid.mock.lastCall[0].preferredItemKey).toBe('s:next');
});

it('updates the Android grid and pages from the settled offset even when the last scroll event was skipped', async () => {
  const { device, grid, layout, startUploads } = await setupPagedGallery();
  const { ref, scrollMetricsRef } = grid.mock.lastCall[0];
  const offsets = [];
  ref.current = { updateViewport: () => offsets.push(scrollMetricsRef.current.offsetY) };
  const send = (name, y, height = 2700) => act(() => layout.mock.lastCall[0][name](scrollEvent(y, height)));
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
  const { device, grid, show, startUploads } = await setupPagedGallery();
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
  layout.mock.lastCall[0].onContentSizeChange(300, 4800);
  server.client.account = { id: 'a' };
  show();
  layout.mock.lastCall[0].onContentSizeChange(300, 4900);
  expect(scrollTo).toHaveBeenCalledOnce();
  expect(startUploads).not.toHaveBeenCalled();
});

it('shows settings inline after denial and keeps server photos visible until access returns', async () => {
  const { buttons, device, grid, labels, openSettings, show, startUploads } = await setupGallery();
  device.permission = { granted: false, status: 'denied', canAskAgain: true };
  show();
  expect(labels.map((label) => label.children)).toContain('phone.permission.settingsHelp');
  expect(grid.mock.lastCall[0].galleryGroups[0].items).toMatchObject([{ id: 'copy' }]);
  expect(buttons.map((button) => button.children)).toEqual(['phone.openSettings']);
  buttons[0].onPress();
  expect(openSettings).toHaveBeenCalledOnce();
  device.permission = { granted: true, status: 'limited' };
  show();
  expect(labels.map((label) => label.children)).toEqual(['phone.permission.limited']);
  expect(buttons.map((button) => button.children)).toEqual(['phone.permission.manage']);
  expect(startUploads).not.toHaveBeenCalled();
});

it('keeps backup badges without the account message or camera roll refresh button', async () => {
  const { buttons, device, grid, labels, screen, server, show } = await setupGallery();
  function render(key) {
    show(key);
    expect(labels).toEqual([]);
    expect(buttons).toEqual([]);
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
