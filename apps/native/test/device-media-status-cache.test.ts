import { describe, expect, it } from 'vitest';
import { vi } from 'vitest';
import {
  getCachedDeviceMediaStatus,
  getDeviceMediaStatusCacheKey,
  parseDeviceMediaStatusCache,
} from '../src/utils/device-media-status-cache';

vi.mock('react-native', () => ({ Platform: { OS: 'android' } }));
vi.mock('expo-file-system', () => ({
  Directory: class {},
  File: class {},
  Paths: {},
}));

describe('device media status cache', () => {
  const item = { id: 'device:photo', modificationTime: 42 };

  it('binds cached status to the account and local version', () => {
    expect(getDeviceMediaStatusCacheKey('server-a', 'account-a', item)).not.toBe(
      getDeviceMediaStatusCacheKey('server-a', 'account-b', item)
    );
    expect(getDeviceMediaStatusCacheKey('server-a', 'account-a', item)).not.toBe(
      getDeviceMediaStatusCacheKey('server-a', 'account-a', { ...item, modificationTime: 43 })
    );
  });

  it('uses entries only when they are newer than the current sync run', () => {
    const cache = parseDeviceMediaStatusCache(
      JSON.stringify({
        version: 1,
        entries: {
          photo: { checkedAt: 20, status: 'on-server', mediaId: 'media-1' },
        },
      })
    );

    expect(getCachedDeviceMediaStatus(cache, 'photo', 10)?.mediaId).toBe('media-1');
    expect(getCachedDeviceMediaStatus(cache, 'photo', 21)).toBeUndefined();
  });
});
