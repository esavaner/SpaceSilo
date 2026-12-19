import {
  buildDeviceMediaHashCacheKey,
  getDeviceMediaManifestRole,
  getDeviceMediaSourceId,
  resolveDeviceMediaItemVersionDetails,
  type DeviceMediaItem,
} from '../lib/device-media-library';
import type { DeviceMediaTransferResult } from '../lib/device-media-sync-runner';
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
  !item.unsupported &&
  item.components.length > 0 &&
  item.components.every(
    (component) =>
      component.availability === 'available' &&
      !component.inCloud &&
      !!component.changeVersion &&
      Number.isFinite(component.size) &&
      Number.isFinite(component.modificationTime)
  );

export async function isDeviceMediaStatusVersionCurrent(version: string, item: DeviceMediaItem) {
  if (item.components.some((component) => !component.changeVersion)) return false;
  if (hasComponentVersions(item)) {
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

export async function loadRoutineDeviceMediaStatusCache(
  serverId: string,
  accountId: string,
  items: DeviceMediaItem[],
  now = Date.now(),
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
    if (!isFreshDeviceMediaStatus(row, now)) return;
    if (!(await isDeviceMediaStatusVersionCurrent(row.version, item))) return;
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

export const placementKey = (mappingId: string, albumId: string) => JSON.stringify([mappingId, albumId]);

// Older rows stored the ID of an immutable mapping. Neither form proves current membership.
export const acknowledgedPlacement = (keys: string[], mapping: { id: string; targetAlbumId: string }) =>
  keys.includes(placementKey(mapping.id, mapping.targetAlbumId)) || keys.includes(mapping.id);

type StatusRecord = Pick<
  DeviceMediaStatusRow,
  'status' | 'mediaId' | 'groupId' | 'contentVersion' | 'movedTo' | 'receiptId' | 'creationKey'
> & {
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

export async function cacheCommittedUpload(
  target: { serverId: string; accountId: string },
  installationId: string,
  transfer: DeviceMediaTransferResult,
  albumId?: string,
  mappingId?: string
) {
  if (!transfer.mediaId) throw new Error('sync.failed');
  const placed = transfer.placement === 'placed' && albumId;
  await cacheVerifiedDeviceMediaItems([
    {
      installationId,
      accountId: target.accountId,
      serverId: target.serverId,
      item: transfer.hashed.item,
      mediaId: transfer.mediaId,
      groupId: transfer.groupId,
      contentVersion: transfer.contentVersion,
      receiptId: transfer.receiptId,
      creationKey: transfer.creationKey,
      placedAlbumIds: placed ? [placed] : [],
      placementMappingIds: placed && mappingId ? [placementKey(mappingId, placed)] : [],
    },
  ]);
}

export function cacheVerifiedDeviceMediaItems(
  records: Array<{
    installationId: string;
    accountId: string;
    item: DeviceMediaItem;
    mediaId: string;
    groupId?: string;
    contentVersion?: string;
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
