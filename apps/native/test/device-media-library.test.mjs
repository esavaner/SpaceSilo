import { createRequire, Module } from 'node:module';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  listDeviceMediaPage,
  readDeviceMediaPermission,
  requestDeviceMediaPermission,
} from '../src/lib/device-media-library';

vi.mock('react-native', () => ({
  Platform: { OS: 'android', isTV: false },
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

beforeEach(() => {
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
    SortBy: { modificationTime: 'modificationTime' },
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
    expect(getAssetsAsync).toHaveBeenCalledWith(
      expect.objectContaining({ mediaType: ['photo', 'video', 'unknown'] })
    );
  });

  it('bounds concurrent native asset metadata reads', async () => {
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

    expect(maxActive).toBeGreaterThan(1);
    expect(maxActive).toBeLessThanOrEqual(12);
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
