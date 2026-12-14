import { DEVICE_MEDIA_CHECK_BATCH_MAX } from '@repo/shared/common';
import {
  deviceMediaHistory,
  getDeviceMediaFilenameStem,
  getDeviceMediaSourceId,
  type DeviceMediaItem,
  type DeviceMediaPage,
} from './device-media-library';
import {
  forgetDiscoveryCheckpoint,
  invalidateEditedComponents,
  readDeviceMediaStatuses,
  readDiscoveryCheckpoint,
  writeDiscoveryCheckpoint,
  type DeviceMediaStatusRow,
  type DiscoveryMember,
} from './device-media-store';
import {
  DEVICE_MEDIA_RECONCILIATION_INTERVAL_MS,
  deviceMediaObservation,
  isFreshDeviceMediaStatus,
} from '../utils/device-media-status-cache';
import type { DeviceMediaSyncRunnerOptions } from './device-media-sync-runner';
import type { DeviceMediaSyncScope } from '../utils/device-media-sync-state';

type History = NonNullable<ReturnType<typeof deviceMediaHistory>>;
type Snapshot = NonNullable<Awaited<ReturnType<History>>>;
const settled = new Set(['on-server', 'deleted-on-server', 'in-server-trash']);

// Only remember potential companion stems. A collision merely requests a full
// page scan. Do not copy filenames, URIs or upload manifests into discovery.
function stem(item: DeviceMediaItem) {
  let hash = 0;
  for (const char of getDeviceMediaFilenameStem(item.filename)) hash = (Math.imul(31, hash) + char.charCodeAt(0)) | 0;
  return hash;
}

function member(item: DeviceMediaItem, version: string): DiscoveryMember {
  const entry: DiscoveryMember = [item.platformAssetId, version, getDeviceMediaSourceId(item)];
  if (item.type !== 'photo' || item.components.length !== 1) entry.push(stem(item));
  return entry;
}

async function readVerifiedBatch(options: DeviceMediaSyncRunnerOptions, batch: DiscoveryMember[]) {
  const { serverId, accountId } = options.profile;
  const cached: DeviceMediaStatusRow[] = [];
  const rows = await readDeviceMediaStatuses(
    serverId,
    accountId,
    batch.map(([id]) => id)
  );
  for (const [id, version, source] of batch) {
    const row = rows.get(id);
    // A stale or invalidated member takes the normal paged path. That path
    // still hashes/checks only the versions that actually need it.
    if (
      !row ||
      row.version !== version ||
      row.observation !== JSON.stringify([options.installationId, source, id]) ||
      !isFreshDeviceMediaStatus(row) ||
      !settled.has(row.status)
    )
      return;
    cached.push(row);
  }
  return cached;
}

function planDelta(previous: DiscoveryMember[], snapshot: Snapshot) {
  const { items, count, changedIds } = snapshot;
  if (!items) return;
  const changed = new Set(items.map((item) => item.platformAssetId));
  const affected = new Set(changedIds);
  const retained = previous.filter(([id]) => !changed.has(id));
  if (count !== undefined && retained.length + items.length !== count) return;
  // A changed PhotoKit asset that no longer passes the collection filter
  // may have moved out. Never carry it forward as a current member.
  if (retained.some(([id]) => affected.has(id))) return;
  if (items.length) {
    const companions = new Set(previous.map((entry) => entry[3]));
    if (
      items.some((item) => item.type !== 'photo' || item.components.length !== 1 || companions.has(stem(item))) ||
      previous.some(([id, , , pair]) => pair !== undefined && changed.has(id))
    )
      return;
  }
  const page: DeviceMediaPage = {
    items,
    permission: snapshot.permission,
    cursor: null,
    limit: DEVICE_MEDIA_CHECK_BATCH_MAX,
    hasMore: false,
    nextCursor: null,
  };
  return { retained, page };
}

// Only the eligible backup runner opens this scope. Never checkpoint an
// enumeration cursor: interrupted work replays against the prior snapshot.
export async function beginDiscovery(
  options: DeviceMediaSyncRunnerOptions,
  scope: DeviceMediaSyncScope,
  seen: ReadonlyMap<string, unknown>
) {
  const history = deviceMediaHistory();
  if (!history) return;
  const { serverId, accountId, personalGroupId } = options.profile;
  const album = scope.mapping?.sourceAlbumId ?? null;
  const key = JSON.stringify([
    options.installationId,
    serverId,
    accountId,
    personalGroupId,
    scope.id,
    album,
    scope.mapping?.targetAlbumId,
    scope.mapping?.revision,
  ]);
  const start = Date.now();
  const previous = await readDiscoveryCheckpoint(key);
  const current = await history(previous?.token ?? null, album).catch(() => undefined);
  if (!current) {
    if (previous) await forgetDiscoveryCheckpoint(key);
    return;
  }
  if (previous && current.items?.length) {
    const known = new Set(previous.members.map(([id]) => id));
    const edited = current.items.filter(
      (item) => known.has(item.platformAssetId) && !seen.has(deviceMediaObservation(options.installationId, item))
    );
    if (edited.length) {
      const rows = await readDeviceMediaStatuses(
        serverId,
        accountId,
        edited.map((item) => item.platformAssetId)
      );
      const ambiguous = edited.filter(
        (item) =>
          item.components.length === 1 && rows.get(item.platformAssetId)?.modificationTime === item.modificationTime
      );
      await invalidateEditedComponents(
        serverId,
        accountId,
        ambiguous.map((item) => item.platformAssetId)
      );
    }
  }
  let delta =
    previous && start >= previous.scannedAt && start - previous.scannedAt < DEVICE_MEDIA_RECONCILIATION_INTERVAL_MS
      ? planDelta(previous.members, current)
      : undefined;
  const members = delta?.retained ?? [];
  const ids = new Set(members.map(([id]) => id));
  let covered = true;
  let duplicate = false;
  let offset = 0;
  let remaining = members.length;
  return {
    page: delta?.page,
    get hasCached() {
      return remaining > 0;
    },
    async readCached() {
      const size = Math.min(remaining, DEVICE_MEDIA_CHECK_BATCH_MAX);
      const rows = await readVerifiedBatch(options, members.slice(offset, offset + size));
      if (!rows) {
        // A due check needs the actual source. Restart with normal pagination.
        delta = undefined;
        remaining = 0;
        members.length = 0;
        ids.clear();
        return;
      }
      offset += size;
      remaining -= size;
      return rows;
    },
    collect(page: DeviceMediaPage, records: { item: DeviceMediaItem; version: string; status?: string }[]) {
      if ((page.assetCount ?? page.items.length) !== page.items.length || records.length !== page.items.length)
        covered = false;
      for (const { item, version, status } of records) {
        if (ids.has(item.platformAssetId)) duplicate = true;
        if (
          !status ||
          !settled.has(status) ||
          item.components.some((part) => part.detailsResolved !== false && !Number.isFinite(part.modificationTime))
        )
          covered = false;
        ids.add(item.platformAssetId);
        members.push(member(item, version));
      }
    },
    async finish(complete: boolean) {
      if (!complete || duplicate || !options.shouldContinue() || options.signal?.aborted) return false;
      // Do not advance past an edit during offset-based enumeration.
      const end = await history(current.token, album).catch(() => undefined);
      if (
        !end?.items ||
        end.changedIds.length ||
        end.count !== current.count ||
        !options.shouldContinue() ||
        options.signal?.aborted
      )
        return false;
      if (!covered) {
        if (previous) await forgetDiscoveryCheckpoint(key);
        return true;
      }
      if (current.count !== undefined && current.count !== members.length) return false;
      if (!delta || current.token !== previous?.token) {
        await writeDiscoveryCheckpoint(
          key,
          current.token,
          delta && previous ? previous.scannedAt : start,
          members,
          start - DEVICE_MEDIA_RECONCILIATION_INTERVAL_MS
        );
      }
      return true;
    },
  };
}
