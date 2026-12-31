import { DEVICE_MEDIA_CHECK_BATCH_MAX, isDeviceMediaSettled, mediaStemKey } from '@repo/shared/common';
import {
  deviceMediaHistory,
  getDeviceMediaSourceId,
  isStandalonePhoto,
  type DeviceMediaItem,
  type DeviceMediaPage,
} from './device-media-library';
import {
  forgetDiscoveryCheckpoint,
  readDeviceMediaStatuses,
  readDiscoveryCheckpoint,
  writeDiscoveryCheckpoint,
  type DeviceMediaStatusRow,
  type DiscoveryMember,
} from './device-media-store';
import {
  DEVICE_MEDIA_RECONCILIATION_INTERVAL_MS,
  hasComponentVersions,
  isFreshDeviceMediaStatus,
  isRecentVerification,
} from '../utils/device-media-status-cache';
import type { DeviceMediaSyncRunnerOptions } from './device-media-sync-runner';
import type { DeviceMediaSyncScope } from '../utils/device-media-sync-state';

type History = NonNullable<ReturnType<typeof deviceMediaHistory>>;
type Snapshot = NonNullable<Awaited<ReturnType<History>>>;

// Only mapped albums send these IDs to the server. Replay the Camera Roll
// in larger local batches to amortize SQLite reads and progress writes.
const LOCAL_REPLAY_BATCH = 500;

// Only remember potential companion stems. A collision merely requests a full
// page scan. Do not copy filenames, URIs or upload manifests into discovery.
function stem(item: DeviceMediaItem) {
  let hash = 0;
  for (const char of mediaStemKey(item.filename)) hash = (Math.imul(31, hash) + char.charCodeAt(0)) | 0;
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
      !isDeviceMediaSettled(row.status)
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
    hasMore: false,
    nextCursor: null,
  };
  return { retained, page };
}

// Only the eligible backup runner opens this scope. Never checkpoint an
// enumeration cursor: interrupted work replays against the prior snapshot.
export async function beginDiscovery(options: DeviceMediaSyncRunnerOptions, scope: DeviceMediaSyncScope) {
  const history = deviceMediaHistory();
  if (!history) return;
  const { serverId, accountId, personalShelfId } = options.profile;
  const album = scope.mapping?.sourceAlbumId ?? null;
  const key = JSON.stringify([
    'provider-versions',
    options.installationId,
    serverId,
    accountId,
    personalShelfId,
    scope.id,
    album,
    scope.mapping?.targetAlbumId,
    scope.mapping ? options.profile.revision : undefined,
  ]);
  const start = Date.now();
  const previous = await readDiscoveryCheckpoint(key);
  const current = await history(previous?.token ?? null, album).catch(() => undefined);
  if (!current) {
    if (previous) await forgetDiscoveryCheckpoint(key);
    return;
  }
  // Changed rows carry the same provider revision as full pages. Gallery may
  // already have verified that revision since the last backup checkpoint.
  let delta =
    previous && isRecentVerification(previous.scannedAt, start) ? planDelta(previous.members, current) : undefined;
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
      const size = Math.min(remaining, scope.mapping ? DEVICE_MEDIA_CHECK_BATCH_MAX : LOCAL_REPLAY_BATCH);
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
    collect(records: { item: DeviceMediaItem; version: string; status?: DeviceMediaStatusRow['status'] }[]) {
      for (const { item, version, status } of records) {
        const entry = member(item, version);
        for (const id of [entry[0], ...(entry[4] ?? [])]) {
          if (ids.has(id)) duplicate = true;
          ids.add(id);
        }
        if (!isDeviceMediaSettled(status) || !hasComponentVersions(item)) covered = false;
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
