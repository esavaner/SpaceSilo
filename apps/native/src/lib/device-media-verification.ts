import {
  DEVICE_MEDIA_CHECK_BATCH_MAX,
  deviceMediaObservationKey,
  isDeletedOnServer,
  type DeviceMediaAssetCheckRequest,
} from '@repo/shared/common';
import { deviceMediaRequest } from './device-media-request';
import type { CoreApiClient } from '../api/core.client';
import {
  getDeviceMediaManifestRole,
  getDeviceMediaSourceId,
  type DeviceMediaItem,
  type DeviceMediaItemHashResult,
} from './device-media-library';
import { readDeviceMediaStatuses, type DeviceMediaStatusRow } from './device-media-store';
import {
  deviceMediaObservation,
  getDeviceMediaStatusVersion,
  hasComponentVersions,
  isFreshDeviceMediaStatus,
  saveDeviceMediaStatusCache,
} from '../utils/device-media-status-cache';

export type VerificationTarget = {
  serverId: string;
  accountId: string;
  installationId: string;
  signal?: AbortSignal;
  check: CoreApiClient['gallery']['checkDeviceMedia'];
};

type Check = {
  item: DeviceMediaItem;
  asset: DeviceMediaAssetCheckRequest;
  key: string;
  consumers: Array<() => boolean>;
};

const pending = new Map<string, { check: Check; result: Promise<DeviceMediaStatusRow | undefined> }>();
const wanted = ({ consumers }: Check) => consumers.some((active) => active());

export function matchesObservation(row: DeviceMediaStatusRow, item: DeviceMediaItem, installationId: string) {
  return (
    row.observation === deviceMediaObservation(installationId, item) &&
    row.version === getDeviceMediaStatusVersion(item)
  );
}

export const isFreshMatch = (row: DeviceMediaStatusRow, item: DeviceMediaItem, installationId: string) =>
  isFreshDeviceMediaStatus(row) && hasComponentVersions(item) && matchesObservation(row, item, installationId);

async function checkBatch(target: VerificationTarget, batch: Check[]) {
  const { serverId, accountId, installationId } = target;
  const checkedAt = Date.now();
  // A Gallery consumer can still need the same check after backup pauses.
  const controller = new AbortController();
  const detach = () => {
    if (!batch.some(wanted)) controller.abort();
  };
  if (target.signal?.aborted) detach();
  target.signal?.addEventListener('abort', detach);
  const response = await deviceMediaRequest(
    (signal) => target.check({ installationId, assets: batch.map(({ asset }) => asset) }, signal),
    controller.signal
  ).finally(() => target.signal?.removeEventListener('abort', detach));
  const results = new Map((response?.results ?? []).map((result) => [deviceMediaObservationKey(result), result]));
  const records = batch.flatMap((check) => {
    const { item, asset } = check;
    const result = results.get(deviceMediaObservationKey(asset));
    if (
      !wanted(check) ||
      !result ||
      result.requiredComponents !== asset.components.length ||
      (result.status === 'on-server' && (result.verifiedComponents !== result.requiredComponents || !result.mediaId))
    )
      return [];
    const { status, mediaId, shelfId, contentVersion, receiptId, creationKey, movedTo } = result;
    const moved =
      isDeletedOnServer(status) &&
      movedTo?.mediaId &&
      movedTo.mediaId !== mediaId &&
      movedTo.shelfId &&
      movedTo.shelfId !== response.personalShelfId &&
      movedTo.contentVersion;
    return [
      {
        item,
        installationId,
        status,
        mediaId,
        shelfId,
        contentVersion,
        receiptId,
        creationKey,
        movedTo: moved ? movedTo : undefined,
      },
    ];
  });
  if (!records.length) return new Map<string, DeviceMediaStatusRow>();
  await saveDeviceMediaStatusCache(serverId, accountId, records, checkedAt);
  // A transfer can commit while HTTP is pending. Publish the winning SQLite row.
  return readDeviceMediaStatuses(
    serverId,
    accountId,
    records.map(({ item }) => item.platformAssetId)
  );
}

export async function verifyDeviceMedia(
  target: VerificationTarget,
  hashes: DeviceMediaItemHashResult[],
  active: (item: DeviceMediaItem) => boolean,
  force = false
) {
  const { serverId, accountId, installationId } = target;
  const answers = new Map<string, DeviceMediaStatusRow>();
  if (!hashes.length) return answers;
  // Another consumer can finish between the initial cache lookup and the last hash of a page.
  for (let offset = 0; offset < hashes.length; offset += DEVICE_MEDIA_CHECK_BATCH_MAX) {
    const slice = hashes.slice(offset, offset + DEVICE_MEDIA_CHECK_BATCH_MAX);
    const stored = await readDeviceMediaStatuses(
      serverId,
      accountId,
      slice.map(({ item }) => item.platformAssetId)
    );
    const batch: Check[] = [];
    const joined: Promise<void>[] = [];
    const publish = (item: DeviceMediaItem, row?: DeviceMediaStatusRow) => {
      if (row && active(item) && matchesObservation(row, item, installationId)) answers.set(item.id, row);
    };
    for (const { item, complete, componentResults } of slice) {
      if (!active(item) || !complete || !item.components.length) continue;
      const components = item.components.flatMap((component) => {
        const sha256 = componentResults.find(({ componentId }) => componentId === component.identity)?.result.sha256;
        return sha256 ? [{ role: getDeviceMediaManifestRole(component), sha256 }] : [];
      });
      if (components.length !== item.components.length) continue;
      const asset = { sourceId: getDeviceMediaSourceId(item), assetId: item.platformAssetId, components };
      const key = JSON.stringify([serverId, accountId, installationId, asset, getDeviceMediaStatusVersion(item)]);
      const existing = pending.get(key);
      const consumer = () => active(item);
      const row = stored.get(item.platformAssetId);
      if (existing && wanted(existing.check)) {
        existing.check.consumers.push(consumer);
        joined.push(existing.result.then((answer) => publish(item, answer)));
      } else if (!force && row && isFreshMatch(row, item, installationId)) {
        answers.set(item.id, row);
      } else {
        batch.push({ item, asset, key, consumers: [consumer] });
      }
    }
    if (batch.length) {
      const request = checkBatch(target, batch);
      for (const check of batch) {
        const { key, item } = check;
        const result = request
          .then((rows) => rows.get(item.platformAssetId))
          .finally(() => {
            if (pending.get(key)?.check === check) pending.delete(key);
          });
        pending.set(key, { check, result });
        joined.push(result.then((answer) => publish(item, answer)));
      }
    }
    await Promise.all(joined);
  }
  return answers;
}
