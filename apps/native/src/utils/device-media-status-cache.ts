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
      if (!row || row.modificationTime !== item.modificationTime) return;
      const resolved = await resolveDeviceMediaItemVersionDetails(item);
      if (row.version === getDeviceMediaStatusVersion(resolved)) cache.set(item.id, row);
    })
  );
  return cache;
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
