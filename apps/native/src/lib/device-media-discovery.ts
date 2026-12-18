import { DEVICE_MEDIA_CHECK_BATCH_MAX } from '@repo/shared/common';
import {
  deviceMediaHistory,
  getDeviceMediaFilenameStem,
  getDeviceMediaSourceId,
  isStandalonePhoto,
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
  if (!isStandalonePhoto(item)) {
    entry[3] = stem(item);
    // A Live Photo's exported video has no separate library row.
    const ids = item.components
      .filter((c) => c.role !== 'main' && c.role !== 'live-photo-video')
      .map((c) => c.platformAssetId);
    if (ids.length) entry[4] = ids;
  }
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
  const retainedCount = retained.reduce((n, member) => n + 1 + (member[4]?.length ?? 0), 0);
  if (count !== undefined && retainedCount + items.length !== count) return;
  // A changed PhotoKit asset that no longer passes the collection filter
  // may have moved out. Never carry it forward as a current member.
  if (retained.some(([id, , , , ids]) => affected.has(id) || ids?.some((id) => affected.has(id)))) return;
  if (items.length) {
    const companions = new Set(previous.map((entry) => entry[3]));
    if (
      items.some((item) => !isStandalonePhoto(item) || companions.has(stem(item))) ||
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
  if (previous && current.changedIds.length) {
    const changed = new Set(current.changedIds);
    const known = new Set<string>();
    const components: string[] = [];
    const owners = new Set<string>();
    for (const [id, , source, , companions] of previous.members) {
      known.add(id);
      if (!companions || seen.has(JSON.stringify([options.installationId, source, id]))) continue;
      for (const companion of companions) {
        if (!changed.has(companion)) continue;
        components.push(companion);
        owners.add(id);
      }
    }
    const edited = (current.items ?? []).filter(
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
          !item.components.some((part) => part.role === 'live-photo-video') &&
          rows.get(item.platformAssetId)?.modificationTime === item.modificationTime
      );
      for (const item of ambiguous) {
        components.push(item.platformAssetId);
        owners.add(item.platformAssetId);
      }
    }
    await invalidateEditedComponents(serverId, accountId, components, [...owners]);
  }
  let delta =
    previous && start >= previous.scannedAt && start - previous.scannedAt < DEVICE_MEDIA_RECONCILIATION_INTERVAL_MS
      ? planDelta(previous.members, current)
      : undefined;
  const members = delta?.retained ?? [];
  const ids = new Set(members.flatMap(([id, , , , companions]) => [id, ...(companions ?? [])]));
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
    collect(records: { item: DeviceMediaItem; version: string; status?: string }[]) {
      for (const { item, version, status } of records) {
        const entry = member(item, version);
        for (const id of [entry[0], ...(entry[4] ?? [])]) {
          if (ids.has(id)) duplicate = true;
          ids.add(id);
        }
        if (
          !status ||
          !settled.has(status) ||
          item.components.some((part) => part.detailsResolved !== false && !Number.isFinite(part.modificationTime))
        )
          covered = false;
        members.push(entry);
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
      if (current.count !== undefined && current.count !== ids.size) return false;
      if (!covered) {
        if (previous) await forgetDiscoveryCheckpoint(key);
        return true;
      }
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
