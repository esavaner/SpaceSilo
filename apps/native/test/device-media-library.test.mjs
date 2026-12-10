import { createRequire, Module } from 'node:module';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  appendDeviceMediaItems,
  listDeviceMediaPage,
  readDeviceMediaPermission,
  requestDeviceMediaPermission,
  resolveDeviceMediaItemDetails,
} from '../src/lib/device-media-library';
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

const require = createRequire(import.meta.url);
const mediaLibraryPath = require.resolve('expo-media-library/legacy');
const originalModule = require.cache[mediaLibraryPath];
const grantedPermission = { status: 'granted', accessPrivileges: 'all', canAskAgain: true };
const getPermissionsAsync = vi.fn();
const requestPermissionsAsync = vi.fn();
const getAssetsAsync = vi.fn();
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

beforeEach(() => {
  mockedPlatform.OS = 'android';
  getPermissionsAsync.mockResolvedValue(grantedPermission);
  requestPermissionsAsync.mockResolvedValue(grantedPermission);
  getAssetsAsync.mockImplementation(async (options) => {
    if (options.mediaType.includes('pairedVideo')) throw new Error('Invalid mediaType: pairedVideo');
    return { assets: [], hasNextPage: false };
  });
  getAssetInfoAsync.mockResolvedValue({});
  const mediaLibraryModule = new Module(mediaLibraryPath);
  mediaLibraryModule.loaded = true;
  mediaLibraryModule.exports = {
    getPermissionsAsync,
    requestPermissionsAsync,
    getAssetsAsync,
    getAssetInfoAsync,
    MediaType: { photo: 'photo', video: 'video', unknown: 'unknown' },
    SortBy: { creationTime: 'creationTime', modificationTime: 'modificationTime' },
  };
  require.cache[mediaLibraryPath] = mediaLibraryModule;
});

afterEach(() => {
  if (originalModule) require.cache[mediaLibraryPath] = originalModule;
  else delete require.cache[mediaLibraryPath];
  vi.resetAllMocks();
});

describe('device media library access', () => {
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

  it('does not request per-asset metadata on Android', async () => {
    getAssetsAsync.mockResolvedValue({
      assets: Array.from({ length: 30 }, (_, index) => ({
        id: `${index}`,
        albumId: 'camera',
        creationTime: index,
        modificationTime: index,
        filename: `${index}.jpg`,
        mediaType: 'photo',
        uri: `file:///${index}.jpg`,
      })),
      hasNextPage: false,
    });
    let active = 0;
    let maxActive = 0;
    getAssetInfoAsync.mockImplementation(async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 1));
      active -= 1;
      return {};
    });

    await listDeviceMediaPage();

    expect(maxActive).toBe(0);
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
    const item = {
      id: 'media:ios:photo',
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
      components: [
        {
          identity: 'ios:photo',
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
          inCloud: false,
          mediaSubtypes: [],
          detailsResolved: false,
          role: 'main',
        },
      ],
    };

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
    const component = {
      platform: 'ios',
      uri: 'content://asset',
      type: 'photo',
      size: null,
      creationTime: 1,
      modificationTime: 2,
      sourceAlbums: [{ id: 'camera', title: 'camera' }],
      availability: 'available',
      inCloud: false,
      mediaSubtypes: [],
      detailsResolved: false,
      role: 'main',
    };
    const item = {
      id: 'media:ios:photo',
      platformAssetId: 'photo',
      platform: 'ios',
      uri: 'content://photo',
      filename: 'photo.jpg',
      type: 'photo',
      size: null,
      creationTime: 1,
      modificationTime: 2,
      sourceAlbums: [{ id: 'camera', title: 'camera' }],
      availability: 'available',
      components: [
        { ...component, identity: 'ios:photo', platformAssetId: 'photo', filename: 'photo.jpg' },
        {
          ...component,
          identity: 'ios:sidecar',
          platformAssetId: 'sidecar',
          filename: 'sidecar.xmp',
          role: 'xmp',
        },
      ],
    };

    await expect(resolveDeviceMediaItemDetails(item)).resolves.toBe(item);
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
