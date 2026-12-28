import { DAY_MS } from '@repo/shared/common';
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

export const DEVICE_MEDIA_RECONCILIATION_INTERVAL_MS = 7 * DAY_MS;

export async function reconcileUnconfirmedUploads(
  target: { serverId: string; accountId: string },
  items: DeviceMediaItem[]
) {
  const versions = items.map((item) => ({ assetId: item.platformAssetId, version: getDeviceMediaStatusVersion(item) }));
  return invalidateUnconfirmedUploads(target.serverId, target.accountId, versions);
}

export const deviceMediaObservation = (installationId: string, item: DeviceMediaItem) =>
  JSON.stringify([installationId, getDeviceMediaSourceId(item), item.platformAssetId]);

export const isRecentVerification = (verifiedAt: number, now: number) =>
  verifiedAt <= now && now - verifiedAt < DEVICE_MEDIA_RECONCILIATION_INTERVAL_MS;

export const isFreshDeviceMediaStatus = (
  row: Pick<DeviceMediaStatusRow, 'status' | 'lastVerifiedAt'>,
  now = Date.now()
) => row.status !== 'unknown' && isRecentVerification(row.lastVerifiedAt, now);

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

export type DeviceMediaTarget = { serverId: string; accountId: string; installationId: string };

export function readCachedStatuses(
  { serverId, accountId }: DeviceMediaTarget,
  entries: (DeviceMediaItem | { item: DeviceMediaItem })[]
) {
  const assetIds = entries.map((entry) => ('item' in entry ? entry.item : entry).platformAssetId);
  return readDeviceMediaStatuses(serverId, accountId, assetIds);
}

export async function loadRoutineDeviceMediaStatusCache(
  target: DeviceMediaTarget,
  items: DeviceMediaItem[],
  onMatch?: (item: DeviceMediaItem, row: DeviceMediaStatusRow) => void | Promise<void>
) {
  const now = Date.now();
  const rows = await readCachedStatuses(target, items);
  const cache = new Map<string, DeviceMediaStatusRow>();
  const resolve = async (item: DeviceMediaItem) => {
    const row = rows.get(item.platformAssetId);
    if (!row || row.modificationTime !== item.modificationTime) return;
    if (row.observation !== deviceMediaObservation(target.installationId, item)) return;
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
      if (item.platform === 'android' && item.components.every((part) => part.uri?.startsWith('file://')))
        return (localFiles = localFiles.then(() => resolve(item)));
      return resolve(item);
    })
  );
  return cache;
}

export const placementKey = (mappingId: string, albumId: string) => JSON.stringify([mappingId, albumId]);

export const acknowledgedPlacement = (keys: string[], mapping: { id: string; targetAlbumId: string }) =>
  keys.includes(placementKey(mapping.id, mapping.targetAlbumId));

type StatusRecord = Pick<
  DeviceMediaStatusRow,
  'status' | 'mediaId' | 'shelfId' | 'contentVersion' | 'movedTo' | 'receiptId' | 'creationKey'
> & {
  item: DeviceMediaItem;
  placementMappingIds?: string[];
};

export const saveDeviceMediaStatusCache = (
  { serverId, accountId, installationId }: DeviceMediaTarget,
  records: StatusRecord[],
  checkedAt?: number
) => {
  const lastVerifiedAt = checkedAt ?? Date.now();
  return writeDeviceMediaStatuses(
    serverId,
    accountId,
    records.map(({ item, placementMappingIds = [], ...result }) => ({
      ...result,
      observation: deviceMediaObservation(installationId, item),
      assetId: item.platformAssetId,
      modificationTime: item.modificationTime,
      version: getDeviceMediaStatusVersion(item),
      placementMappingIds,
      lastVerifiedAt,
    })),
    checkedAt !== undefined
  );
};

export async function cacheCommittedUpload(
  { serverId, accountId }: { serverId: string; accountId: string },
  installationId: string,
  transfer: DeviceMediaTransferResult,
  albumId?: string,
  mappingId?: string
) {
  const { mediaId, shelfId, contentVersion, receiptId, creationKey, placement, collisionAction } = transfer;
  if (!mediaId) throw new Error('sync.failed');
  const placed = placement === 'placed' && albumId;
  await saveDeviceMediaStatusCache({ serverId, accountId, installationId }, [
    {
      status: 'on-server',
      item: transfer.hashed.item,
      mediaId,
      shelfId,
      contentVersion,
      receiptId,
      creationKey,
      placementMappingIds: placed && mappingId ? [placementKey(mappingId, placed)] : [],
    },
  ]);
  return {
    status: 'uploaded',
    result: transfer.deduplicated ? 'deduplicated' : 'uploaded',
    mediaId,
    receiptId,
    placement,
    collisionAction,
  } as const;
}
