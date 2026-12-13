import {
  buildDeviceMediaHashCacheKey,
  resolveDeviceMediaItemVersionDetails,
  type DeviceMediaItem,
} from '../lib/device-media-library';
import {
  readDeviceMediaStatuses,
  writeDeviceMediaStatuses,
  type DeviceMediaStatusRow,
} from '../lib/device-media-store';

export const getDeviceMediaStatusVersion = (item: DeviceMediaItem) =>
  JSON.stringify(item.components.map(buildDeviceMediaHashCacheKey).sort());

export const DEVICE_MEDIA_RECONCILIATION_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000;

const parseStatusVersion = (version: string) => {
  try {
    const parsed: unknown = JSON.parse(version);
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((entry) => {
      if (typeof entry !== 'string') return [];
      try {
        const key: unknown = JSON.parse(entry);
        return Array.isArray(key) && key.length === 3 ? [key] : [];
      } catch {
        return [];
      }
    });
  } catch {
    return [];
  }
};

export const isDeviceMediaStatusVersionCurrent = (row: DeviceMediaStatusRow, item: DeviceMediaItem) => {
  if (row.modificationTime !== item.modificationTime) return false;
  if (row.version === getDeviceMediaStatusVersion(item)) return true;
  const mainKey = parseStatusVersion(row.version).find((key) => key[0] === item.platformAssetId);
  return Boolean(mainKey && mainKey[1] === item.size && mainKey[2] === item.modificationTime);
};

export async function loadDeviceMediaStatusCache(serverId: string, accountId: string, items: DeviceMediaItem[]) {
  const rows = await readDeviceMediaStatuses(
    serverId,
    accountId,
    items.map((item) => item.platformAssetId)
  );
  const cache = new Map<string, DeviceMediaStatusRow>();
  await Promise.all(
    items.map(async (item) => {
      const row = rows.get(item.platformAssetId);
      if (!row) return;
      const lightweight =
        item.components.some((component) => component.detailsResolved === false) && item.size !== null;
      if (lightweight && isDeviceMediaStatusVersionCurrent(row, item)) {
        cache.set(item.id, row);
        return;
      }
      const resolved = await resolveDeviceMediaItemVersionDetails(item);
      if (row.version === getDeviceMediaStatusVersion(resolved)) cache.set(item.id, row);
    })
  );
  return cache;
}

export async function loadRoutineDeviceMediaStatusCache(
  serverId: string,
  accountId: string,
  items: DeviceMediaItem[],
  now = Date.now()
) {
  const rows = await readDeviceMediaStatuses(
    serverId,
    accountId,
    items.map((item) => item.platformAssetId)
  );
  const entries = await Promise.all(
    items.map(async (item) => {
      const row = rows.get(item.platformAssetId);
      if (!row || now - row.lastVerifiedAt >= DEVICE_MEDIA_RECONCILIATION_INTERVAL_MS) {
        return null;
      }
      if (isDeviceMediaStatusVersionCurrent(row, item)) return [item.id, row] as const;
      if (item.components.some((component) => component.platform === 'ios' && component.detailsResolved === false)) {
        return null;
      }
      const resolved = await resolveDeviceMediaItemVersionDetails(item);
      return row.version === getDeviceMediaStatusVersion(resolved) ? ([item.id, row] as const) : null;
    })
  );
  return new Map(entries.filter((entry): entry is readonly [string, DeviceMediaStatusRow] => Boolean(entry)));
}

export async function loadDeviceMediaPlacedVersions(
  serverId: string,
  accountId: string,
  mappingId: string,
  items: DeviceMediaItem[]
) {
  const rows = await readDeviceMediaStatuses(
    serverId,
    accountId,
    items.map((item) => item.platformAssetId)
  );
  return new Map(
    items.flatMap(({ id, platformAssetId }) => {
      const row = rows.get(platformAssetId);
      return row?.placementMappingIds.includes(mappingId) ? [[id, row.version] as const] : [];
    })
  );
}

type StatusRecord = Pick<DeviceMediaStatusRow, 'status' | 'mediaId' | 'receiptId'> & {
  item: DeviceMediaItem;
  placedAlbumIds?: string[];
  placementMappingIds?: string[];
};

export const saveDeviceMediaStatusCache = (serverId: string, accountId: string, records: StatusRecord[]) => {
  const lastVerifiedAt = Date.now();
  return writeDeviceMediaStatuses(
    serverId,
    accountId,
    records.map(({ item, placedAlbumIds = [], placementMappingIds = [], ...result }) => ({
      ...result,
      assetId: item.platformAssetId,
      modificationTime: item.modificationTime,
      version: getDeviceMediaStatusVersion(item),
      placedAlbumIds,
      placementMappingIds,
      lastVerifiedAt,
    }))
  );
};

export function cacheVerifiedDeviceMediaItems(
  records: Array<{
    accountId: string;
    item: DeviceMediaItem;
    mediaId: string;
    receiptId?: string;
    placedAlbumIds?: string[];
    placementMappingIds?: string[];
    serverId: string;
  }>
) {
  const byAccount = new Map<string, { serverId: string; accountId: string; records: StatusRecord[] }>();
  for (const { accountId, serverId, ...record } of records) {
    const key = JSON.stringify([serverId, accountId]);
    const group = byAccount.get(key) ?? { serverId, accountId, records: [] };
    group.records.push({ ...record, status: 'on-server' });
    byAccount.set(key, group);
  }
  return Promise.all(
    [...byAccount.values()].map(({ serverId, accountId, records }) =>
      saveDeviceMediaStatusCache(serverId, accountId, records)
    )
  );
}
