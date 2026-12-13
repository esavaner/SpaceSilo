import { createRequire, Module } from 'node:module';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import {
  appendDeviceMediaItems,
  listDeviceMediaPage,
  readDeviceMediaPermission,
  requestDeviceMediaPermission,
  resolveDeviceMediaItemDetails,
} from '../src/lib/device-media-library';
import { ensureDeviceMediaSyncNotificationPermission } from '../src/lib/device-media-sync-notifications';
import { buildDeviceMediaUploadRequest } from '../src/lib/device-media-upload';

const { mockedPlatform } = vi.hoisted(() => ({
  mockedPlatform: { OS: 'android', isTV: false },
}));

vi.mock('react-native', () => ({
  Platform: mockedPlatform,
}));

vi.mock('expo-file-system', () => ({
  Directory: class {},
  File: class {},
  FileMode: {},
  Paths: {},
}));
vi.mock('@/i18n', () => ({ default: { t: (key) => key } }));
vi.mock('@/utils/storage', () => ({ storage: {} }));

const require = createRequire(import.meta.url);

function stubNativeModule(name, exports) {
  const path = require.resolve(name);
  const original = require.cache[path];
  require.cache[path] = Object.assign(new Module(path), { loaded: true, exports });
  return () => {
    if (original) require.cache[path] = original;
    else delete require.cache[path];
  };
}

const grantedPermission = { status: 'granted', accessPrivileges: 'all', canAskAgain: true };
const getPermissionsAsync = vi.fn();
const requestPermissionsAsync = vi.fn();
const getAssetsAsync = vi.fn();
const getAlbumAsync = vi.fn();
const getAlbumsAsync = vi.fn();
const getAssetInfoAsync = vi.fn();

describe('device media upload request', () => {
  const item = {
    platformAssetId: 'asset',
    sourceAlbums: [{ id: ' camera ' }],
    creationTime: 0,
    components: [
      { identity: 'photo', role: 'main', filename: 'img.jpg', modificationTime: 100 },
      { identity: 'sidecar', role: 'raw', filename: 'img.DNG' },
    ],
  };
  const options = { clientUploadId: 'upload', installationId: 'installation', albumId: 'album' };
  const componentResults = [
    { componentId: 'photo', result: { sha256: 'a'.repeat(64), size: 42 } },
    { componentId: 'sidecar', result: { sha256: 'b'.repeat(64), size: 84 } },
  ];

  it('preserves component order and sends normalized roles and timestamps', () => {
    expect(buildDeviceMediaUploadRequest(item, { complete: true, componentResults }, options)).toEqual({
      ...options,
      assetId: 'asset',
      sourceId: 'camera',
      capturedAt: new Date(0),
      components: [
        { role: 'main', filename: 'img.jpg', sha256: 'a'.repeat(64), size: 42, modifiedAt: new Date(100) },
        { role: 'sidecar:dng', filename: 'img.DNG', sha256: 'b'.repeat(64), size: 84, modifiedAt: undefined },
      ],
    });
  });

  it('does not upload a partial manifest when a hashed component cannot be matched', () => {
    expect(
      buildDeviceMediaUploadRequest(
        { ...item, components: item.components.slice(0, 1) },
        { complete: true, componentResults },
        options
      )
    ).toBeNull();
  });
});

describe('device media library access', () => {
  beforeEach(() => {
    mockedPlatform.OS = 'android';
    getPermissionsAsync.mockResolvedValue(grantedPermission);
    requestPermissionsAsync.mockResolvedValue(grantedPermission);
    getAssetsAsync.mockResolvedValue({ assets: [], hasNextPage: false });
    getAlbumAsync.mockResolvedValue(null);
    getAlbumsAsync.mockResolvedValue([]);
    getAssetInfoAsync.mockResolvedValue({});
    return stubNativeModule('expo-media-library/legacy', {
      getPermissionsAsync,
      requestPermissionsAsync,
      getAssetsAsync,
      getAlbumAsync,
      getAlbumsAsync,
      getAssetInfoAsync,
      MediaType: { photo: 'photo', video: 'video', unknown: 'unknown' },
      SortBy: { creationTime: 'creationTime', modificationTime: 'modificationTime' },
    });
  });

  afterEach(() => {
    vi.resetAllMocks();
  });

  const deferredPhoto = {
    platformAssetId: 'photo',
    platform: 'ios',
    uri: 'ph://photo',
    filename: 'photo.jpg',
    type: 'photo',
    size: null,
    creationTime: 1,
    modificationTime: 2,
    sourceAlbums: [{ id: 'ios:library', title: 'Library' }],
    availability: 'available',
  };
  const deferredMain = {
    ...deferredPhoto,
    identity: 'ios:photo',
    inCloud: false,
    mediaSubtypes: [],
    detailsResolved: false,
    role: 'main',
  };

  it('reads and requests permissions from the bundled legacy module without Metro async loading', async () => {
    getPermissionsAsync.mockResolvedValue({
      status: 'undetermined',
      accessPrivileges: 'none',
      canAskAgain: true,
    });

    expect(await readDeviceMediaPermission()).toMatchObject({ granted: false, canAskAgain: true });
    expect(getPermissionsAsync).toHaveBeenCalledWith(false, ['photo', 'video']);
    expect(await requestDeviceMediaPermission()).toMatchObject({ granted: true });
    expect(requestPermissionsAsync).toHaveBeenCalledWith(false, ['photo', 'video']);
  });

  it('enumerates photos and videos without an unsupported pairedVideo query type', async () => {
    const page = await listDeviceMediaPage();

    expect(page.error).toBeUndefined();
    expect(getAssetsAsync).toHaveBeenCalledWith(expect.objectContaining({ mediaType: ['photo', 'video', 'unknown'] }));
  });

  it('uses the DCIM camera bucket, not another album named Camera, and preserves the page cursor', async () => {
    const photo = (id, folder) => ({
      id,
      uri: `file:///storage/emulated/0/${folder}/${id}.jpg`,
      filename: `${id}.jpg`,
      mediaType: 'photo',
    });
    getAlbumAsync.mockResolvedValue({ id: 'impostor', title: 'Camera' });
    getAlbumsAsync.mockResolvedValue([
      { id: 'screenshots', title: 'Screenshots' },
      { id: 'impostor', title: 'Camera' },
      { id: 'camera', title: 'Camera' },
    ]);
    getAssetsAsync
      .mockResolvedValueOnce({ assets: [photo('app', 'Pictures/Camera')], hasNextPage: false })
      .mockResolvedValueOnce({
        assets: [photo('capture', 'DCIM/Camera'), photo('nested', 'Pictures/App/DCIM/Camera')],
        hasNextPage: true,
        endCursor: 'next',
      })
      .mockResolvedValueOnce({ assets: [photo('older', 'DCIM/Camera')], hasNextPage: false });

    const page = await listDeviceMediaPage({ scope: 'camera-roll', limit: 2 });
    expect(page.items.map((item) => item.platformAssetId)).toEqual(['capture']);
    expect(page.hasMore).toBe(true);
    const next = await listDeviceMediaPage({ scope: 'camera-roll', cursor: page.nextCursor });
    expect(next.items.map((item) => item.platformAssetId)).toEqual(['older']);
    expect(getAssetsAsync).toHaveBeenLastCalledWith(expect.objectContaining({ album: 'camera', after: 'next' }));
    expect(getAlbumAsync).toHaveBeenCalledTimes(1);
    expect(getAlbumsAsync).toHaveBeenCalledTimes(1);
  });

  it('returns an empty Camera Roll without scanning other folders, which can still be mapped explicitly', async () => {
    expect(await listDeviceMediaPage({ scope: 'camera-roll' })).toMatchObject({ items: [], hasMore: false });
    expect(getAlbumAsync).toHaveBeenCalledWith('Camera');
    expect(getAssetsAsync).not.toHaveBeenCalled();

    await listDeviceMediaPage({ scope: { albumId: 'screenshots' } });
    expect(getAssetsAsync).toHaveBeenCalledWith(expect.objectContaining({ album: 'screenshots' }));
  });

  it('routes limited iOS Camera Roll access through the PhotoKit module, not the legacy album API', async () => {
    mockedPlatform.OS = 'ios';
    getPermissionsAsync.mockResolvedValue({ ...grantedPermission, accessPrivileges: 'limited' });
    const getAssets = vi.fn().mockResolvedValue({ assets: [], hasNextPage: false });
    const requireNativeModule = vi.fn().mockReturnValue({ getAssets });
    onTestFinished(stubNativeModule('expo', { requireNativeModule }));

    const page = await listDeviceMediaPage({ scope: 'camera-roll', cursor: 'previous', limit: 40 });
    expect(page.permission.status).toBe('limited');
    expect(requireNativeModule).toHaveBeenCalledWith('SpaceSiloCameraRoll');
    expect(getAssets).toHaveBeenCalledWith(40, 'previous', null);
    expect(getAlbumAsync).not.toHaveBeenCalled();
    expect(getAlbumsAsync).not.toHaveBeenCalled();
    expect(getAssetsAsync).not.toHaveBeenCalled();

    await listDeviceMediaPage({ scope: { albumId: 'favorites' }, cursor: 'album-cursor', limit: 25 });
    expect(getAssets).toHaveBeenLastCalledWith(25, 'album-cursor', 'favorites');
  });

  it('does not request per-asset metadata on Android', async () => {
    getAssetsAsync.mockResolvedValue({
      assets: Array.from({ length: 30 }, (_, id) => ({
        id: String(id),
        filename: `${id}.jpg`,
        mediaType: 'photo',
        uri: `file:///${id}.jpg`,
      })),
      hasNextPage: false,
    });

    expect((await listDeviceMediaPage()).items).toHaveLength(30);
    expect(getAssetInfoAsync).not.toHaveBeenCalled();
  });

  it('bounds concurrent iOS metadata reads', async () => {
    mockedPlatform.OS = 'ios';
    getAssetsAsync.mockResolvedValue({
      assets: Array.from({ length: 30 }, (_, index) => ({
        id: `${index}`,
        creationTime: index,
        modificationTime: index,
        filename: `${index}.jpg`,
        mediaType: 'photo',
        uri: `ph://${index}`,
      })),
      hasNextPage: false,
    });
    let active = 0;
    let maxActive = 0;
    getAssetInfoAsync.mockImplementation(async (id) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 1));
      active -= 1;
      return {
        id,
        creationTime: 1,
        modificationTime: 1,
        filename: `${id}.jpg`,
        mediaType: 'photo',
        uri: `ph://${id}`,
      };
    });

    await listDeviceMediaPage();

    expect(maxActive).toBeGreaterThan(1);
    expect(maxActive).toBeLessThanOrEqual(12);
  });

  it('uses page metadata directly for fast library browsing', async () => {
    getAssetsAsync.mockResolvedValue({
      assets: [
        {
          id: '1',
          albumId: 'camera',
          creationTime: 1,
          modificationTime: 1,
          filename: '1.jpg',
          mediaType: 'photo',
          uri: 'ph://1',
        },
        {
          id: 'live',
          albumId: 'camera',
          creationTime: 2,
          modificationTime: 2,
          filename: 'live.heic',
          mediaSubtypes: ['livePhoto'],
          mediaType: 'photo',
          uri: 'ph://live',
        },
      ],
      hasNextPage: false,
    });

    const page = await listDeviceMediaPage({ resolveDetails: false });

    expect(page.items[0]).toMatchObject({
      id: 'media:android:1',
      uri: 'ph://1',
      components: [{ detailsResolved: true }],
    });
    expect(page.items.find((item) => item.id === 'live-photo:android:live')).toMatchObject({
      availability: 'available',
      components: [{ detailsResolved: true }, { detailsResolved: true }],
    });
    expect(getAssetInfoAsync).not.toHaveBeenCalled();
  });

  it('appends new pages without reordering or replacing the existing items', () => {
    const first = { id: 'first' };
    const second = { id: 'second' };
    const current = [second, first];

    expect(appendDeviceMediaItems(current, [first, { id: 'third' }])).toEqual([second, first, { id: 'third' }]);
  });

  it('resolves deferred iOS details before the item is used', async () => {
    mockedPlatform.OS = 'ios';
    getAssetInfoAsync.mockResolvedValue({
      id: 'photo',
      albumId: 'camera',
      creationTime: 1,
      modificationTime: 2,
      filename: 'photo.jpg',
      mediaType: 'photo',
      uri: 'ph://photo',
      localUri: 'file:///photo.jpg',
    });
    const item = { ...deferredPhoto, id: 'media:ios:photo', components: [{ ...deferredMain }] };

    await expect(resolveDeviceMediaItemDetails(item)).resolves.toMatchObject({
      uri: 'file:///photo.jpg',
      components: [{ detailsResolved: true }],
    });
  });

  it('keeps the original logical item when one deferred component cannot be resolved', async () => {
    mockedPlatform.OS = 'ios';
    getAssetInfoAsync.mockImplementation(async (id) => {
      if (id === 'sidecar') throw new Error('missing');
      return {
        id,
        creationTime: 1,
        modificationTime: 2,
        filename: `${id}.jpg`,
        mediaType: 'photo',
        uri: `file:///${id}.jpg`,
      };
    });
    const item = {
      ...deferredPhoto,
      id: 'media:ios:photo',
      components: [
        { ...deferredMain },
        {
          ...deferredMain,
          identity: 'ios:sidecar',
          platformAssetId: 'sidecar',
          uri: 'ph://sidecar',
          filename: 'sidecar.xmp',
          role: 'xmp',
        },
      ],
    };

    await expect(resolveDeviceMediaItemDetails(item)).resolves.toBe(item);
  });

  it('resolves a Live Photo from its parent without trusting a temporary video ID or dropping a missing pair', async () => {
    mockedPlatform.OS = 'ios';
    const item = {
      ...deferredPhoto,
      id: 'live-photo:ios:photo',
      components: [
        { ...deferredMain, mediaSubtypes: ['livePhoto'] },
        { ...deferredMain, platformAssetId: 'photo:live-photo-video', role: 'live-photo-video' },
      ],
    };
    const info = {
      id: 'photo',
      filename: 'photo.jpg',
      mediaType: 'photo',
      uri: 'ph://photo',
      modificationTime: 2,
    };
    getAssetInfoAsync.mockResolvedValueOnce(info);
    await expect(resolveDeviceMediaItemDetails(item)).resolves.toBe(item);
    getAssetInfoAsync
      .mockResolvedValueOnce({
        ...info,
        mediaSubtypes: ['livePhoto'],
        pairedVideoAsset: { id: 'temporary', uri: 'file:///temporary.mov', modificationTime: 3 },
      })
      .mockRejectedValueOnce(new Error('not a library asset'));
    await expect(resolveDeviceMediaItemDetails(item)).resolves.toMatchObject({
      components: [
        { platformAssetId: 'photo', detailsResolved: true },
        { platformAssetId: 'photo:live-photo-video', modificationTime: 3, detailsResolved: true },
      ],
    });
  });

  it('does not enumerate the library before permission is granted', async () => {
    getPermissionsAsync.mockResolvedValue({
      status: 'denied',
      accessPrivileges: 'none',
      canAskAgain: true,
    });

    expect(await listDeviceMediaPage()).toMatchObject({ error: 'permission-denied', items: [] });
    expect(getAssetsAsync).not.toHaveBeenCalled();
  });
});

it('requests sync notification permission using the bundled native module', async () => {
  mockedPlatform.OS = 'android';
  const notifications = {
    getPermissionsAsync: vi.fn().mockResolvedValue({ status: 'undetermined' }),
    requestPermissionsAsync: vi.fn().mockResolvedValue({ status: 'granted' }),
    setNotificationHandler: vi.fn(),
    setNotificationChannelAsync: vi.fn(),
    AndroidImportance: { LOW: 2 },
  };
  onTestFinished(stubNativeModule('expo-notifications', notifications));

  expect(await ensureDeviceMediaSyncNotificationPermission()).toBe(true);
  expect(notifications.setNotificationHandler).toHaveBeenCalledOnce();
  expect(notifications.setNotificationChannelAsync).toHaveBeenCalledOnce();
  expect(notifications.requestPermissionsAsync).toHaveBeenCalledOnce();
});
