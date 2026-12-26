import type { DeviceMediaResolvedStatus, DeviceMediaStatus } from '@repo/shared/common';
import {
  buildDeviceMediaHashCacheKey,
  hashDeviceMediaItem,
  readCameraRollMembers,
  resolveDeviceMediaItemVersionDetails,
  type DeviceMediaItem,
  type DeviceMediaItemHashResult,
} from './device-media-library';
import { readDeviceMediaStatuses, readGalleryCandidates, type DeviceMediaStatusRow } from './device-media-store';
import { matchesObservation, verifyDeviceMedia, type VerificationTarget } from './device-media-verification';
import {
  DEVICE_MEDIA_RECONCILIATION_INTERVAL_MS,
  deviceMediaObservation,
  getDeviceMediaStatusVersion,
  hasComponentVersions,
  isFreshDeviceMediaStatus,
} from '../utils/device-media-status-cache';

export type GalleryEvidence = {
  status: DeviceMediaStatus;
  mediaId?: string;
  movedTo?: DeviceMediaStatusRow['movedTo'];
  verifiedAt?: number;
  previous?: DeviceMediaResolvedStatus;
};

const evidence = (row: DeviceMediaStatusRow): GalleryEvidence => ({
  status: row.status,
  mediaId: row.status === 'on-server' ? (row.mediaId ?? undefined) : undefined,
  movedTo: row.movedTo,
  verifiedAt: row.lastVerifiedAt,
});

const isPairCandidate = (row: DeviceMediaStatusRow, item: DeviceMediaItem, installationId: string) =>
  Boolean((row.status === 'on-server' && row.mediaId) || row.movedTo) &&
  row.modificationTime === item.modificationTime &&
  row.observation === deviceMediaObservation(installationId, item);

export type GalleryReservation = {
  assetId: string;
  lastVerifiedAt: number;
  movedShelfId?: string;
  movedVersion?: string;
};

// A reservation postpones the server tile until the real page can check all
// components. It never creates a local item or supplies a verification result.
export async function findGalleryReservations(
  target: Pick<VerificationTarget, 'serverId' | 'accountId' | 'installationId'>,
  mediaIds: string[],
  loaded: ReadonlySet<string>,
  onCandidates?: (candidates: Map<string, string>) => void
) {
  const { serverId, accountId, installationId } = target;
  const rows = await readGalleryCandidates(serverId, accountId, installationId, mediaIds);
  const fresh = rows.filter((row) => isFreshDeviceMediaStatus(row));
  // Release unrelated IDs as soon as SQLite answers, even if the native
  // membership query stalls. Loaded assets use their full page observation.
  onCandidates?.(new Map(fresh.map((row) => [row.mediaId, row.assetId])));
  const ids = new Set<string>();
  const candidates = fresh
    .filter((row) => !loaded.has(row.assetId))
    .map((row) => {
      const saved: string[] | { keys: string[] } = JSON.parse(row.version);
      const parts = (Array.isArray(saved) ? saved : saved.keys).map((key) => {
        const [id]: [string] = JSON.parse(key);
        const live = id === row.assetId + ':live-photo-video';
        const parent = live ? row.assetId : id;
        ids.add(parent);
        return { key, id, parent, live };
      });
      return { row, parts };
    });
  const members = await readCameraRollMembers([...ids]);
  const reservations = new Map<string, GalleryReservation>();
  for (const { row, parts } of candidates) {
    const { assetId, sourceId, mediaId, lastVerifiedAt } = row;
    if (!parts.some((part) => part.id === assetId)) continue;
    const unchanged = parts.every(({ key, id, parent, live }) => {
      const member = members.get(parent);
      if (!member?.changeVersion || member.sourceId !== sourceId) return false;
      const size = live ? member.pairedSize : member.size;
      return (
        size != null &&
        key ===
          buildDeviceMediaHashCacheKey({
            platformAssetId: id,
            modificationTime: member.modificationTime,
            size,
            changeVersion: member.changeVersion,
          })
      );
    });
    if (unchanged)
      reservations.set(mediaId, {
        assetId,
        lastVerifiedAt,
        ...(row.movedShelfId && row.movedVersion
          ? { movedShelfId: row.movedShelfId, movedVersion: row.movedVersion }
          : {}),
      });
  }
  return reservations;
}

// Restore only confirmed pairs from the incoming Camera Roll page. A missing size
// or unresolved companion needs local metadata, never a hash or HTTP request here.
export async function restoreGalleryPairs(
  target: Pick<VerificationTarget, 'serverId' | 'accountId' | 'installationId'>,
  items: DeviceMediaItem[],
  active: (item: DeviceMediaItem) => boolean,
  onReady?: (pairs: Record<string, GalleryEvidence>) => void
) {
  const { serverId, accountId, installationId } = target;
  const stored = await readDeviceMediaStatuses(
    serverId,
    accountId,
    items.map((item) => item.platformAssetId)
  );
  const pairs: Record<string, GalleryEvidence> = {};
  const unresolved: DeviceMediaItem[] = [];
  for (const item of items) {
    const row = stored.get(item.platformAssetId);
    if (
      !active(item) ||
      item.availability !== 'available' ||
      !row ||
      !isFreshDeviceMediaStatus(row) ||
      !isPairCandidate(row, item, installationId)
    )
      continue;
    if (item.components.some((part) => !part.changeVersion)) continue;
    if (!hasComponentVersions(item)) unresolved.push(item);
    else if (matchesObservation(row, item, installationId)) pairs[item.id] = evidence(row);
  }
  if (!unresolved.length) return pairs;
  // Never queue a known pair behind another asset's slow provider read.
  if (Object.keys(pairs).length) onReady?.({ ...pairs });
  const pending = unresolved.values();
  const restore = async () => {
    for (const item of pending) {
      if (!active(item)) continue;
      const row = stored.get(item.platformAssetId)!;
      const resolved = await resolveDeviceMediaItemVersionDetails(item).catch(() => undefined);
      if (
        resolved &&
        hasComponentVersions(resolved) &&
        matchesObservation(row, resolved, installationId) &&
        active(item)
      ) {
        pairs[item.id] = evidence(row);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, unresolved.length) }, restore));
  return pairs;
}

type Job = {
  item: DeviceMediaItem;
  row?: DeviceMediaStatusRow;
  force: boolean;
  done: boolean;
};

const hasVideo = ({ item }: Job) => item.components.some((component) => component.type === 'video');
const stale = (row?: DeviceMediaStatusRow): GalleryEvidence =>
  row?.observation ? { status: 'stale', previous: row.status } : { status: 'unknown' };

// Scope every callback to one live demand, even if a later page reuses the same asset ID.
export function createGalleryVerification(
  target: VerificationTarget,
  online: boolean,
  publish: (updates: Record<string, GalleryEvidence>) => void,
  onError: (retry: string[]) => void
) {
  const jobs = new Map<string, Job>();
  // Keep the last four library pages of resolved evidence, never the work itself.
  const recent = new Map<string, { input: string; row: DeviceMediaStatusRow }>();
  const inputKey = (item: DeviceMediaItem) =>
    JSON.stringify([
      deviceMediaObservation(target.installationId, item),
      item.modificationTime,
      getDeviceMediaStatusVersion(item),
      item.components.map((c) => [c.uri, c.availability, c.inCloud, c.detailsResolved]),
    ]);
  let queue: Job[] = [];
  let ready: { job: Job; hash: DeviceMediaItemHashResult }[] = [];
  let reading = 0;
  let checking: Job[] | undefined;
  let flushTimer: ReturnType<typeof setTimeout> | undefined;
  let expiry: ReturnType<typeof setTimeout> | undefined;
  const active = (job: Job) => jobs.get(job.item.id) === job;
  const report = (updates: Record<string, GalleryEvidence>) => {
    const finished = [...jobs.values()].filter((job) => job.done);
    clearTimeout(expiry);
    const now = Date.now();
    const due = Math.min(
      ...finished.flatMap(({ row }) =>
        row && isFreshDeviceMediaStatus(row, now) ? [row.lastVerifiedAt + DEVICE_MEDIA_RECONCILIATION_INTERVAL_MS] : []
      )
    );
    if (online && Number.isFinite(due)) {
      expiry = setTimeout(() => {
        update([...jobs.values()].map(({ item }) => item));
      }, due - now);
    }
    if (Object.keys(updates).length) publish(updates);
  };
  const accept = (job: Job, row: DeviceMediaStatusRow): GalleryEvidence => {
    job.done = true;
    job.row = row;
    recent.delete(job.item.id);
    recent.set(job.item.id, { input: inputKey(job.item), row });
    if (recent.size > 160) recent.delete(recent.keys().next().value!);
    return evidence(row);
  };

  async function flush() {
    clearTimeout(flushTimer);
    flushTimer = undefined;
    if (checking) return;
    const batch = ready.filter(({ job }) => active(job));
    ready = [];
    if (!batch.length) return;
    const dispatched = batch.map(({ job }) => job);
    checking = dispatched;
    try {
      const rows = await verifyDeviceMedia(
        target,
        batch.map(({ hash }) => hash),
        (item) => batch.some(({ job }) => job.item.id === item.id && active(job)),
        batch.some(({ job }) => job.force)
      );
      const updates: Record<string, GalleryEvidence> = {};
      for (const { job } of batch) {
        if (!active(job)) continue;
        const row = rows.get(job.item.id);
        job.done = true;
        updates[job.item.id] = row ? accept(job, row) : stale(job.row);
      }
      if (Object.keys(updates).length) report(updates);
    } catch {
      const updates: Record<string, GalleryEvidence> = {};
      for (const { job } of batch) {
        if (!active(job)) continue;
        job.done = true;
        updates[job.item.id] = stale(job.row);
      }
      if (Object.keys(updates).length) {
        report(updates);
        onError(Object.keys(updates));
      }
    } finally {
      if (checking === dispatched) checking = undefined;
      pump();
    }
  }

  async function prepare(job: Job) {
    const { item, row } = job;
    try {
      let resolved = item;
      if (
        row &&
        !job.force &&
        isFreshDeviceMediaStatus(row) &&
        !hasComponentVersions(item) &&
        item.components.every((part) => part.changeVersion)
      ) {
        resolved = await resolveDeviceMediaItemVersionDetails(item);
        if (!active(job)) return;
        if (hasComponentVersions(resolved) && matchesObservation(row, resolved, target.installationId)) {
          report({ [item.id]: accept(job, row) });
          return;
        }
        recent.delete(item.id);
        report({ [item.id]: { status: 'checking', previous: row.status } });
      }
      const hash = await hashDeviceMediaItem(resolved, { fromListing: true, shouldContinue: () => active(job) });
      if (!active(job)) return;
      if (hash.complete) {
        ready.push({ job, hash });
      } else {
        job.done = true;
        report({ [item.id]: { status: hash.item.unsupported ? 'unsupported' : 'unavailable' } });
      }
    } catch {
      if (!active(job)) return;
      job.done = true;
      report({ [item.id]: stale(row) });
      onError([item.id]);
    }
  }

  function pump() {
    // Limit both native work and queued HTTP input. Flush a lone ready photo even
    // while the other resolver is waiting on a video or cloud-only asset.
    while (reading < 2 && ready.length + reading < 4 && queue.length) {
      const job = queue.shift()!;
      if (!active(job)) continue;
      reading++;
      void prepare(job).finally(() => {
        reading--;
        pump();
      });
    }
    if (checking || !ready.length) return;
    if (ready.length >= 4 || (!reading && !queue.length)) void flush();
    else flushTimer ??= setTimeout(() => void flush(), 24);
  }

  async function hydrate(added: Job[], refreshing = false) {
    const stored = await readDeviceMediaStatuses(
      target.serverId,
      target.accountId,
      added.map(({ item }) => item.platformAssetId)
    );
    const updates: Record<string, GalleryEvidence> = {};
    const pending: Job[] = [];
    for (const job of added) {
      if (!active(job)) continue;
      const { item } = job;
      const row = stored.get(item.platformAssetId);
      job.row = row;
      // Restore can make a destination visible again without changing the phone or
      // the Personal receipt. Recheck on first display, keeping a fresh pair in place.
      const revisit =
        !job.force &&
        row?.receiptId &&
        !recent.has(item.id) &&
        (row.status === 'in-server-trash' || row.status === 'deleted-on-server');
      if (revisit) job.force = true;
      if (item.availability !== 'available') {
        job.done = true;
        updates[item.id] = { status: item.unsupported ? 'unsupported' : 'unavailable' };
      } else if (!online) {
        job.done = true;
        updates[item.id] = row ? stale(row) : { status: 'unchecked' };
      } else if (
        !job.force &&
        row &&
        isFreshDeviceMediaStatus(row) &&
        hasComponentVersions(item) &&
        matchesObservation(row, item, target.installationId)
      ) {
        updates[item.id] = accept(job, row);
      } else {
        const last = recent.get(item.id);
        // Revalidate lightweight observations without flashing a stale badge on reverse scroll.
        const keep =
          row &&
          (last
            ? last.input === inputKey(item) &&
              last.row.observation === row.observation &&
              last.row.version === row.version &&
              last.row.mediaId === row.mediaId &&
              last.row.movedTo?.mediaId === row.movedTo?.mediaId &&
              last.row.status === row.status
            : isPairCandidate(row, item, target.installationId) &&
              (!hasComponentVersions(item) || matchesObservation(row, item, target.installationId)));
        // Splitting a fresh pair during pull-to-refresh can push the device
        // tile offscreen and cancel the very check that would restore it.
        const refreshPair = (refreshing || revisit) && row && isPairCandidate(row, item, target.installationId);
        if ((job.force && !refreshPair) || !row || !isFreshDeviceMediaStatus(row) || !keep) {
          recent.delete(item.id);
          // A previous result is only a fallback if this check fails.
          updates[item.id] = { status: 'checking', previous: row?.status };
        }
        pending.push(job);
      }
    }
    if (Object.keys(updates).length) report(updates);
    if (!pending.length) return;
    // Give cached badges a paint and discard transient fling demand before resolving details.
    setTimeout(() => {
      queue.push(...pending.filter(active));
      queue.sort((a, b) => Number(hasVideo(a)) - Number(hasVideo(b)));
      pump();
    }, 32);
  }

  function update(items: DeviceMediaItem[], force: ReadonlySet<string> | 'refresh' = new Set<string>()) {
    const visible = new Set(items);
    const forced = (id: string) => force === 'refresh' || force.has(id);
    for (const [id, job] of jobs) {
      if (!visible.has(job.item) || forced(id) || (job.done && job.row && !isFreshDeviceMediaStatus(job.row)))
        jobs.delete(id);
    }
    if (checking && !checking.some(active)) checking = undefined;
    ready = ready.filter(({ job }) => active(job));
    queue = queue.filter(active);
    const added: Job[] = [];
    for (const item of items) {
      if (jobs.has(item.id)) continue;
      const job = { item, force: forced(item.id), done: false };
      jobs.set(item.id, job);
      added.push(job);
    }
    if (!items.length) {
      clearTimeout(flushTimer);
      flushTimer = undefined;
    }
    pump();
    if (added.length)
      void hydrate(added, force === 'refresh').catch(() => {
        const failed = added.filter(active);
        for (const job of failed) job.done = true;
        if (failed.length) {
          report(Object.fromEntries(failed.map(({ item }) => [item.id, { status: 'unknown' }])));
          onError(failed.map(({ item }) => item.id));
        }
      });
    else report({});
  }

  async function reload(assetIds?: string[]) {
    const ids = assetIds && new Set(assetIds);
    const replacements: Job[] = [];
    for (const { item } of jobs.values()) {
      if (ids && !ids.has(item.platformAssetId)) continue;
      const job = { item, done: false, force: false };
      jobs.set(item.id, job);
      replacements.push(job);
    }
    if (!replacements.length) return;
    if (checking && !checking.some(active)) checking = undefined;
    await hydrate(replacements);
    pump();
  }

  return { update, reload, has: (id: string) => jobs.has(id) };
}
