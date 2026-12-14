import {
  buildDeviceMediaHashCacheKey,
  getDeviceMediaManifestRole,
  getDeviceMediaSourceId,
  resolveDeviceMediaItemVersionDetails,
  type DeviceMediaItem,
} from '../lib/device-media-library';
import {
  invalidateUnconfirmedUploads,
  readDeviceMediaStatuses,
  writeDeviceMediaStatuses,
  type DeviceMediaStatusRow,
} from '../lib/device-media-store';

export const getDeviceMediaStatusVersion = (item: DeviceMediaItem) => {
  const keys = item.components.map(buildDeviceMediaHashCacheKey).sort();
  if (keys.length === 1 && item.components[0].role === 'main') return JSON.stringify(keys);
  const roles = item.components
    .map((component) =>
      JSON.stringify([component.platformAssetId, component.role, getDeviceMediaManifestRole(component)])
    )
    .sort();
  return JSON.stringify({ keys, roles });
};

export const DEVICE_MEDIA_RECONCILIATION_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000;

export async function reconcileUnconfirmedUploads(
  target: { serverId: string; accountId: string },
  items: DeviceMediaItem[]
) {
  const versions = items.map((item) => ({ assetId: item.platformAssetId, version: getDeviceMediaStatusVersion(item) }));
  return invalidateUnconfirmedUploads(target.serverId, target.accountId, versions);
}

export const deviceMediaObservation = (installationId: string, item: DeviceMediaItem) =>
  JSON.stringify([installationId, getDeviceMediaSourceId(item), item.platformAssetId]);

export const isFreshDeviceMediaStatus = (
  row: Pick<DeviceMediaStatusRow, 'status' | 'lastVerifiedAt'>,
  now = Date.now()
) =>
  row.status !== 'unknown' &&
  row.lastVerifiedAt <= now &&
  now - row.lastVerifiedAt < DEVICE_MEDIA_RECONCILIATION_INTERVAL_MS;

export const hasComponentVersions = (item: DeviceMediaItem) =>
  item.components.length > 0 &&
  item.components.every(
    (component) =>
      component.availability === 'available' &&
      Number.isFinite(component.size) &&
      Number.isFinite(component.modificationTime)
  );

export async function isDeviceMediaStatusVersionCurrent(version: string, item: DeviceMediaItem, routine = true) {
  const lightweight = item.components.some((component) => component.detailsResolved === false);
  const singleOriginal = item.components.length === 1 && item.components[0].role === 'main';
  if ((lightweight ? singleOriginal : routine) && hasComponentVersions(item)) {
    return version === getDeviceMediaStatusVersion(item);
  }
  const resolved = await resolveDeviceMediaItemVersionDetails(item);
  return (
    !resolved.components.some((component) => component.detailsResolved === false) &&
    hasComponentVersions(resolved) &&
    version === getDeviceMediaStatusVersion(resolved)
  );
}

type StatusMatch = (item: DeviceMediaItem, row: DeviceMediaStatusRow) => void | Promise<void>;

export async function loadDeviceMediaStatusCache(
  serverId: string,
  accountId: string,
  items: DeviceMediaItem[],
  routineAt?: number,
  installationId?: string,
  onMatch?: StatusMatch
) {
  const rows = await readDeviceMediaStatuses(
    serverId,
    accountId,
    items.map((item) => item.platformAssetId)
  );
  const cache = new Map<string, DeviceMediaStatusRow>();
  const resolve = async (item: DeviceMediaItem) => {
    const row = rows.get(item.platformAssetId);
    if (!row || row.modificationTime !== item.modificationTime) return;
    if (installationId && row.observation !== deviceMediaObservation(installationId, item)) return;
    if (routineAt !== undefined && !isFreshDeviceMediaStatus(row, routineAt)) return;
    if (!(await isDeviceMediaStatusVersionCurrent(row.version, item, routineAt !== undefined))) return;
    cache.set(item.id, row);
    return onMatch?.(item, row);
  };
  // Android File.info is synchronous. Interleave those reads with progress writes
  // while keeping content provider and PhotoKit requests concurrent.
  let localFiles = Promise.resolve();
  await Promise.all(
    items.map((item) => {
      if (onMatch && item.platform === 'android' && item.components.every((part) => part.uri?.startsWith('file://'))) {
        localFiles = localFiles.then(() => resolve(item));
        return localFiles;
      }
      return resolve(item);
    })
  );
  return cache;
}

export function loadRoutineDeviceMediaStatusCache(
  serverId: string,
  accountId: string,
  items: DeviceMediaItem[],
  now = Date.now(),
  installationId?: string,
  onMatch?: StatusMatch
) {
  return loadDeviceMediaStatusCache(serverId, accountId, items, now, installationId, onMatch);
}

export const placementKey = (mappingId: string, albumId: string) => JSON.stringify([mappingId, albumId]);

// Older rows stored the ID of an immutable mapping. Neither form proves current membership.
export const acknowledgedPlacement = (keys: string[], mapping: { id: string; targetAlbumId: string }) =>
  keys.includes(placementKey(mapping.id, mapping.targetAlbumId)) || keys.includes(mapping.id);

type StatusRecord = Pick<DeviceMediaStatusRow, 'status' | 'mediaId' | 'receiptId' | 'creationKey'> & {
  installationId?: string;
  item: DeviceMediaItem;
  placedAlbumIds?: string[];
  placementMappingIds?: string[];
};

export const saveDeviceMediaStatusCache = (
  serverId: string,
  accountId: string,
  records: StatusRecord[],
  checkedAt?: number
) => {
  const lastVerifiedAt = checkedAt ?? Date.now();
  return writeDeviceMediaStatuses(
    serverId,
    accountId,
    records.map(({ item, installationId, placedAlbumIds = [], placementMappingIds = [], ...result }) => ({
      ...result,
      observation: installationId ? deviceMediaObservation(installationId, item) : null,
      assetId: item.platformAssetId,
      modificationTime: item.modificationTime,
      version: getDeviceMediaStatusVersion(item),
      placedAlbumIds,
      placementMappingIds,
      lastVerifiedAt,
    })),
    checkedAt !== undefined
  );
};

export function cacheVerifiedDeviceMediaItems(
  records: Array<{
    installationId: string;
    accountId: string;
    item: DeviceMediaItem;
    mediaId: string;
    receiptId?: string;
    creationKey?: string | null;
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
