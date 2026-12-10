import type { DeviceMediaItem } from '@/lib/device-media-library';
import { deviceMediaResolvedStatuses, type DeviceMediaResolvedStatus } from '@repo/shared/common';
import { Directory, File, Paths } from 'expo-file-system';
import { Platform } from 'react-native';

const CACHE_DIRECTORY = 'SpaceSilo';
const CACHE_FILENAME = 'device-media-status-cache-v1.json';

export type DeviceMediaStatusCacheEntry = {
  checkedAt: number;
  mediaId?: string;
  status: DeviceMediaResolvedStatus;
};

export type DeviceMediaStatusCache = {
  entries: Record<string, DeviceMediaStatusCacheEntry>;
  version: 1;
};

export const emptyDeviceMediaStatusCache = (): DeviceMediaStatusCache => ({ entries: {}, version: 1 });

export const getDeviceMediaStatusCacheKey = (
  serverId: string,
  accountId: string,
  item: Pick<DeviceMediaItem, 'id' | 'modificationTime'>
) => JSON.stringify([serverId, accountId, item.id, item.modificationTime ?? null]);

export const parseDeviceMediaStatusCache = (raw: string): DeviceMediaStatusCache => {
  try {
    const parsed = JSON.parse(raw) as { entries?: unknown; version?: unknown };
    if (parsed.version !== 1 || !parsed.entries || typeof parsed.entries !== 'object') {
      return emptyDeviceMediaStatusCache();
    }
    const entries: Record<string, DeviceMediaStatusCacheEntry> = {};
    for (const [key, value] of Object.entries(parsed.entries)) {
      if (!value || typeof value !== 'object') continue;
      const candidate = value as Partial<DeviceMediaStatusCacheEntry>;
      if (
        typeof candidate.checkedAt !== 'number' ||
        !Number.isFinite(candidate.checkedAt) ||
        typeof candidate.status !== 'string' ||
        !deviceMediaResolvedStatuses.includes(candidate.status as DeviceMediaResolvedStatus) ||
        (candidate.mediaId !== undefined && typeof candidate.mediaId !== 'string')
      ) {
        continue;
      }
      entries[key] = {
        checkedAt: candidate.checkedAt,
        status: candidate.status as DeviceMediaResolvedStatus,
        ...(candidate.mediaId ? { mediaId: candidate.mediaId } : {}),
      };
    }
    return { entries, version: 1 };
  } catch {
    return emptyDeviceMediaStatusCache();
  }
};

export const getCachedDeviceMediaStatus = (cache: DeviceMediaStatusCache, key: string, verifiedAfter: number) => {
  const entry = cache.entries[key];
  return entry && entry.checkedAt >= verifiedAfter ? entry : undefined;
};

const getCacheFile = () => {
  if (Platform.OS !== 'ios' && Platform.OS !== 'android') return null;
  try {
    const directory = new Directory(Paths.document, CACHE_DIRECTORY);
    return { directory, file: new File(directory, CACHE_FILENAME) };
  } catch {
    return null;
  }
};

export const loadDeviceMediaStatusCache = async () => {
  const target = getCacheFile();
  if (!target) return emptyDeviceMediaStatusCache();
  try {
    return target.file.exists ? parseDeviceMediaStatusCache(await target.file.text()) : emptyDeviceMediaStatusCache();
  } catch (error) {
    console.warn('Failed to read device media status cache', error);
    return emptyDeviceMediaStatusCache();
  }
};

export const saveDeviceMediaStatusCache = (cache: DeviceMediaStatusCache) => {
  const target = getCacheFile();
  if (!target) return false;
  try {
    target.directory.create({ intermediates: true, idempotent: true });
    target.file.write(JSON.stringify(cache));
    return true;
  } catch (error) {
    console.warn('Failed to save device media status cache', error);
    return false;
  }
};

let statusCacheWrite = Promise.resolve(false);

export const cacheVerifiedDeviceMediaItems = (
  records: Array<{
    accountId: string;
    item: DeviceMediaItem;
    mediaId: string;
    serverId: string;
  }>
) => {
  if (records.length === 0) return statusCacheWrite;
  const checkedAt = Date.now();
  statusCacheWrite = statusCacheWrite.then(async () => {
    const cache = await loadDeviceMediaStatusCache();
    const entries = { ...cache.entries };
    for (const record of records) {
      entries[getDeviceMediaStatusCacheKey(record.serverId, record.accountId, record.item)] = {
        checkedAt,
        mediaId: record.mediaId,
        status: 'on-server',
      };
    }
    return saveDeviceMediaStatusCache({ entries, version: 1 });
  });
  return statusCacheWrite;
};
