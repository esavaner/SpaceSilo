import { act, createElement } from 'react';
import { expect, it, vi } from 'vitest';
import { Container, setupGalleryPage } from '../fixtures/gallery-page.mjs';
import { trackComponent } from '../fixtures/react-root.mjs';

async function setupGallery(platform = 'android') {
  const page = setupGalleryPage(platform);
  const { root, screen, server, photo } = page;
  const device = {
    capability: 'available',
    permission: { granted: true },
    items: [{ id: 'one', filename: 'one.jpg', uri: 'content://one', creationTime: 1, modificationTime: 1 }],
    statuses: {},
    mediaIds: {},
    moves: {},
  };
  const startUploads = vi.fn();
  vi.doMock('styled-components/native');
  const trail = trackComponent();
  const options = trackComponent();
  vi.doMock('@/components/gallery/GalleryBrowserHeader', () => ({
    AlbumTrail: trail,
    GalleryOptions: options,
  }));
  vi.doMock('@/components/dropdowns/Upload.dropdown', () => ({ UploadDropdown: Container }));
  vi.doMock('@/components/search', () => ({ SearchResults: Container }));
  vi.doMock('@/components/gallery/GalleryScrubber', () => ({ GalleryScrubber: () => null }));
  vi.doMock('@/components/gallery/GalleryTransferModal', () => ({ GalleryTransferModal: () => null }));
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
  vi.doMock('@/hooks/useServerQueries', () => ({ useServerQueries: () => ({ data: [], errors: [] }) }));
  vi.doMock('@/lib/device-media-library', () => ({}));
  vi.doMock('@/utils/device-media-upload-state', () => ({}));
  vi.doMock('@/components/modals/GalleryAlbum.modal', () => ({ GalleryAddToAlbumModal: Container }));
  vi.doMock('@/components/modals/DeviceMediaUploadDestination.modal', () => ({
    DeviceMediaUploadDestinationModal: Container,
  }));
  const { GalleryBrowser } = await import('@/components/gallery/GalleryBrowser');
  const { StartupProvider } = await import('@/providers/StartupProvider');
  const startup = (ready) => root.render(createElement(StartupProvider, null, ready && createElement(GalleryBrowser)));
  const show = () => root.render(createElement(GalleryBrowser));
  return { ...page, device, feed, options, show, startup, startUploads, trail };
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
  const { feed, grid, layout, show, trail, viewer } = await setupGallery('tv');
  feed.items.push({ ...feed.items[0], id: 'next' });
  show();
  expect(layout().action).toBe(false);
  for (const id of ['family', 'holiday']) {
    const album = { ...feed.items[0], type: 'album', id, name: id };
    act(() => grid().onItemFocus('s:album:' + id));
    act(() => grid().onOpenAlbum(album));
    expect(trail.current().canEdit).toBe(false);
  }
  expect(layout().action).toBeFalsy();
  act(() => grid().onItemFocus('s:copy'));
  act(() => grid().onSelectPhoto('s:copy'));
  act(() => viewer.current().onIndexChange(1));
  act(() => viewer.current().onClose());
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
  expect(loader.current().fullPage).toBe(true);
  const initial = loader.instanceId();
  startup(true);
  expect(loader.instanceId()).toBe(initial);
  expect(loader.current().fullPage).toBe(true);
  expect(loadingState.current()).toBeUndefined();

  feed.items = result === 'populated' ? photos : [];
  feed.isPending = false;
  startup(true);
  expect(loader.current()).toBeUndefined();
  feed.items = [];
  feed.isPending = true;
  startup(true);
  expect(loader.current()).toBeUndefined();
  expect(loadingState.all()).toHaveLength(1);
});

it('opens Camera Roll during a stalled page and keeps the viewer open through reconnect and pairing', async () => {
  const { feed, grid, device, server, servers, loader, startup, viewer, startUploads } = await setupGallery();
  const [copy] = feed.items;
  feed.items = [];
  feed.isPending = feed.isLoadingMore = feed.hasMore = true;
  servers.length = 0;
  startup(true);
  expect(loader.current()).toBeUndefined();
  expect(grid().galleryGroups[0].items).toMatchObject([{ id: 'one' }]);
  act(() => grid().onSelectPhoto('device:one'));
  expect(viewer.current().items[0].deviceItem).toBe(device.items[0]);
  servers.push(server);
  startup(true);
  expect(viewer.current().index).toBe(0);
  feed.items = [copy];
  feed.isPending = feed.isLoadingMore = feed.hasMore = false;
  device.statuses.one = 'on-server';
  startup(true);
  expect(viewer.current().index).toBe(0);
  expect(viewer.current().items[0].gallery.deviceItem).toBe(device.items[0]);
  expect(startUploads).not.toHaveBeenCalled();
});

it('keeps an open server photo during Camera Roll matching but closes it on loss of shelf access', async () => {
  const { grid, device, shelves, loadedShelfServers, show, viewer } = await setupGallery();
  show();
  act(() => grid().onSelectPhoto('s:copy'));
  const opened = viewer.instanceId();
  expect(opened).toBeDefined();
  device.reserved = new Set(['copy']);
  show();
  expect(viewer.instanceId()).toBe(opened);
  const { items, index } = viewer.current();
  expect(items[index].mediaId).toBe('copy');
  shelves.length = 0;
  loadedShelfServers.add('s');
  show();
  expect(viewer.current()).toBeUndefined();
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
  const { action, grid, layout, openModal, options, show } = await setupGallery();
  show();
  expect(grid().virtualize).toBe(true);
  act(() => options.current().onShowDeviceMediaChange(false));
  expect(grid().virtualize).toBe(true);
  const [photo] = grid().galleryGroups[0].items;
  expect(layout().subheader).toBeNull();
  act(() => grid().onToggleItemSelection(photo));
  expect(layout().subheader).toBeNull();
  action('gallery.review.title').onPress();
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
  const { action, grid, device, feed, show, startUploads } = await setupGallery();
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
  expect(action('files.moveCopy').disabled).toBe(false);
  feed.items.pop();
  show();
  expect(tiles()).toMatchObject([{ id: 'unrelated' }, { type: 'device-photo', id: 'one', badgeStatus: 'on-server' }]);
  expect(grid().selectedItemKeys).toEqual(new Set(['device:one']));
  expect(action('upload').disabled).toBe(false);
  expect(startUploads).not.toHaveBeenCalled();
});

it('shows a verified move on the phone day with only current destination actions and an explicit backup option', async () => {
  const { action, grid, device, shelves, loadedShelfServers, feed, show, openModal, startUploads } =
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
  expect(action('files.moveCopy').disabled).toBe(true);
  expect(action('trash.move').disabled).toBe(true);
  shelf.access = 'edit';
  show();
  expect(action('files.moveCopy').disabled).toBe(false);
  action('collision.again').onPress();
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
  const { action, grid, layout, openModal, show, startUploads } = await setupGallery();
  show();
  const tile = galleryTiles(grid).find((item) => item.type === 'device-photo');
  act(() => grid().onToggleItemSelection(tile));
  expect(action('upload').disabled).toBe(false);
  action('upload').onPress();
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

it('warns once for multiple shelves on a server with automatic expiry', async () => {
  const { action, feed, grid, shelves, openModal, server, show } = await setupGallery();
  shelves.push({ ...shelves[0], id: 'shared', name: 'Shared' });
  feed.items.push({ ...feed.items[0], shelfId: 'shared', id: 'other' });
  server.client.trash.retention.mockResolvedValue({ days: 30 });
  const trashMany = vi.fn().mockResolvedValue({ count: 2 });
  server.client.photo = { trashMany };
  show();
  selectServerItems(grid);
  await act(async () => action('trash.move').onPress());
  expect(server.client.trash.retention).toHaveBeenCalledOnce();
  expect(trashMany).not.toHaveBeenCalled();
  const confirmation = openModal.mock.lastCall[0].props;
  expect(confirmation.message).toBe('trash.expiry.source\ntrash.expiry.warning');
  await act(async () => confirmation.onConfirm());
  expect(trashMany).toHaveBeenCalledWith({ photoIds: expect.arrayContaining(['copy', 'other']) });
});

it('keeps the warning for the available server when another expiry check fails', async () => {
  const { action, feed, grid, shelves, openModal, server, servers, show } = await setupGallery();
  server.client.trash.retention.mockResolvedValue({ days: 7 });
  const retention = vi.fn().mockRejectedValue(new Error('offline'));
  servers.push({ id: 's2', label: 'Work', client: { ...server.client, trash: { retention } } });
  shelves.push({ ...shelves[0], serverId: 's2' });
  feed.items.push({ ...feed.items[0], serverId: 's2' });
  show();
  selectServerItems(grid);
  await act(async () => action('trash.move').onPress());
  expect(openModal.mock.lastCall[0].props.message).toBe(
    'trash.expiry.source\ntrash.expiry.checkFailed\ntrash.expiry.warning'
  );
});

it('clears only successfully trashed photos and their device matches across servers with identical IDs', async () => {
  const { action, feed, grid, shelves, invalidateDeviceMediaMatches, invalidateQueries, server, servers, show, toast } =
    await setupGallery();
  server.client.photo = { trashMany: vi.fn().mockResolvedValue({ count: 1 }) };
  const failed = vi.fn().mockRejectedValue(new Error('offline'));
  servers.push({ id: 's2', label: 'Work', client: { ...server.client, photo: { trashMany: failed } } });
  shelves.push({ ...shelves[0], serverId: 's2' });
  feed.items.push({ ...feed.items[0], serverId: 's2' });
  show();
  selectServerItems(grid);
  await act(async () => action('trash.move').onPress());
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
  const { action, feed, grid, openModal, server, show } = await setupGallery();
  const removePhotos = vi.fn().mockResolvedValue({ count: 1 });
  server.client.album = { removePhotos };
  feed.items[0].parentAlbumId = 'album';
  feed.items.push({ ...feed.items[0], id: 'nested', parentAlbumId: 'subalbum' });
  show();
  act(() => grid().onOpenAlbum({ ...feed.items[0], type: 'album', id: 'album', name: 'Spring' }));
  selectServerItems(grid);
  action('albums.remove').onPress();
  expect(removePhotos).not.toHaveBeenCalled();
  await act(async () => openModal.mock.lastCall[0].props.onConfirm());
  expect(removePhotos).toHaveBeenCalledWith('album', { photoIds: ['copy'] });
  expect(grid().selectedItemKeys).toEqual(new Set(['s:nested']));
});

it('distinguishes identical shelf IDs and initials across servers and keeps cross-shelf photo actions available', async () => {
  const { action, feed, grid, shelves, labels, openModal, server, servers, show } = await setupGallery();
  server.baseUrl = 'https://one.test';
  servers.push({ ...server, id: 's2', baseUrl: 'https://two.test' });
  shelves.push({ ...shelves[0], serverId: 's2' });
  show();
  expect(grid().showSourceMarks).toBe(false);
  feed.items.push({ ...feed.items[0], serverId: 's2' });
  show();
  expect(labels).toEqual(['HP', 'Home · https://one.test / Personal', 'HP2', 'Home · https://two.test / Personal']);
  selectServerItems(grid);
  expect(grid().showSourceMarks).toBe(true);
  expect(action('albums.add')).toMatchObject({ disabled: true, hint: 'gallery.review.oneSource' });
  expect(action('files.moveCopy').disabled).toBe(false);
  expect(action('trash.move').disabled).toBe(false);
  shelves[1].access = 'read';
  show();
  expect(action('files.moveCopy')).toMatchObject({ disabled: true, hint: 'gallery.review.edit' });
  expect(action('trash.move').disabled).toBe(true);
  action('gallery.review.title').onPress();
  const { selected, onDeselect } = openModal.mock.lastCall[0].props;
  expect(selected.map((source) => source.items.length)).toEqual([1, 1]);
  act(() => onDeselect(selected[1].items));
  expect(grid().selectedItemKeys).toEqual(new Set(['s:copy']));
  expect(action('albums.add').disabled).toBe(false);
});

it('clears only the completed album when a photo has the same ID', async () => {
  const { action, feed, grid, openModal, show } = await setupGallery();
  feed.items.push({ ...feed.items[0], type: 'album', name: 'Album' });
  show();
  selectServerItems(grid);
  expect(grid().selectedItemKeys.size).toBe(2);
  action('albums.add').onPress();
  act(() => openModal.mock.lastCall[0].props.onCompleted({ completedAlbumIds: ['copy'], completedPhotoIds: [] }));
  expect(grid().selectedItemKeys).toEqual(new Set(['s:copy']));
});

it('identifies incomplete files and albums independently and narrows a selection without changing the grid', async () => {
  const { action, feed, grid, openModal, show } = await setupGallery();
  feed.items.push(
    { ...feed.items[0], id: 'bad', name: 'missing.jpg', incomplete: true },
    { ...feed.items[0], id: 'partial', name: 'partial.jpg', version: undefined },
    { ...feed.items[0], id: 'album', type: 'album', name: 'Album' }
  );
  show();
  const tiles = galleryTiles(grid);
  selectServerItems(grid);
  expect(action('files.moveCopy')).toMatchObject({
    disabled: true,
    hint: 'gallery.review.noAlbums · gallery.review.incomplete',
  });
  expect(action('trash.move').disabled).toBe(false);
  expect(action('albums.add').disabled).toBe(false);
  action('gallery.review.title').onPress();
  const {
    selected: [source],
    onDeselect,
  } = openModal.mock.lastCall[0].props;
  expect(source.incomplete.map((item) => item.name).sort()).toEqual(['missing.jpg', 'partial.jpg']);
  expect(source.albums.map((item) => item.name)).toEqual(['Album']);
  act(() => onDeselect(source.albums));
  expect(action('files.moveCopy').hint).toBe('gallery.review.incomplete');
  act(() => onDeselect(source.incomplete));
  expect(action('files.moveCopy').disabled).toBe(false);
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
  const { action, feed, grid, shelves, show } = await setupGallery();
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
  expect(action('trash.move')).toMatchObject({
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
  expect(action('trash.move')).toMatchObject({
    disabled: true,
    hint: 'gallery.review.oneSource',
  });
  act(() => grid().onToggleItemSelection(family));
  expect(action('trash.move').disabled).toBe(false);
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
  const revealPhoto = vi.fn();
  grid().ref.current = { revealPhoto };
  act(() => grid().onSelectPhoto('device:0'));
  expect(device.loadMore).not.toHaveBeenCalled();
  act(() => viewer.current().onIndexChange(56));
  expect(screen.viewerId).toBe('56');
  expect(device.loadMore).toHaveBeenCalledOnce();
  act(() => viewer.current().onLoadMore());
  expect(device.loadMore).toHaveBeenCalledOnce();
  device.items.push({ ...device.items[0], id: '60', creationTime: 40 });
  device.loadingMore = device.hasMore = false;
  show();
  expect(viewer.current().index).toBe(56);
  expect(viewer.current().onLoadMore).toBeUndefined();
  act(() => viewer.current().onIndexChange(60));
  act(() => viewer.current().onClose());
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
  act(() => viewer.current().onLoadMore());
  expect(feed.loadMore).toHaveBeenCalledTimes(3);
  feed.hasMore = false;
  feed.items.push({ ...feed.items[0], id: 'next' });
  show();
  expect(viewer.current().items.map((item) => item.mediaId)).toEqual(['copy', 'next']);
  expect(viewer.current().onLoadMore).toBeUndefined();
  act(() => viewer.current().onIndexChange(1));
  act(() => viewer.current().onClose());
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
  expect(labels).toContain('phone.permission.settingsHelp');
  expect(grid().galleryGroups[0].items).toMatchObject([{ id: 'copy' }]);
  expect(buttons.map((button) => button.children)).toEqual(['phone.openSettings']);
  buttons[0].onPress();
  expect(openSettings).toHaveBeenCalledOnce();
  device.permission = { granted: true, status: 'limited' };
  show();
  expect(labels).toEqual(['phone.permission.limited']);
  expect(buttons.map((button) => button.children)).toEqual(['phone.permission.manage']);
  expect(startUploads).not.toHaveBeenCalled();
});
