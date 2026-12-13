import type { DeviceMediaResolvedStatus, DeviceMediaStatus } from '@repo/shared/common';
import {
  hashDeviceMediaItem,
  resolveDeviceMediaItemVersionDetails,
  type DeviceMediaItem,
  type DeviceMediaItemHashResult,
} from './device-media-library';
import { readDeviceMediaStatuses, type DeviceMediaStatusRow } from './device-media-store';
import { matchesObservation, verifyDeviceMedia, type VerificationTarget } from './device-media-verification';
import {
  DEVICE_MEDIA_RECONCILIATION_INTERVAL_MS,
  hasComponentVersions,
  isFreshDeviceMediaStatus,
} from '../utils/device-media-status-cache';

export type GalleryEvidence = {
  status: DeviceMediaStatus;
  mediaId?: string;
  previous?: DeviceMediaResolvedStatus;
};

type Job = {
  item: DeviceMediaItem;
  row?: DeviceMediaStatusRow;
  force: boolean;
  done: boolean;
};

const hasVideo = ({ item }: Job) => item.components.some((component) => component.type === 'video');
const stale = (row?: DeviceMediaStatusRow): GalleryEvidence =>
  row ? { status: 'stale', previous: row.status } : { status: 'unknown' };

// Scope every callback to one live demand, even if a later page reuses the same asset ID.
export function createGalleryVerification(
  target: VerificationTarget,
  online: boolean,
  publish: (updates: Record<string, GalleryEvidence>, progress: { current: number; total: number } | null) => void,
  onError: (retry: string[]) => void
) {
  const jobs = new Map<string, Job>();
  let queue: Job[] = [];
  let ready: { job: Job; hash: DeviceMediaItemHashResult }[] = [];
  let reading = 0;
  let checking: Job[] | undefined;
  let flushTimer: ReturnType<typeof setTimeout> | undefined;
  let expiry: ReturnType<typeof setTimeout> | undefined;
  const active = (job: Job) => jobs.get(job.item.id) === job;
  const report = (updates: Record<string, GalleryEvidence>) => {
    const total = jobs.size;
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
    publish(updates, finished.length === total ? null : { current: finished.length, total });
  };
  const accept = (job: Job, row: DeviceMediaStatusRow): GalleryEvidence => {
    job.done = true;
    job.row = row;
    return { status: row.status, mediaId: row.status === 'on-server' ? (row.mediaId ?? undefined) : undefined };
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
      if (row && !job.force && isFreshDeviceMediaStatus(row)) {
        resolved = await resolveDeviceMediaItemVersionDetails(item);
        if (!active(job)) return;
        if (
          hasComponentVersions(resolved) &&
          resolved.components.every((c) => c.detailsResolved !== false) &&
          matchesObservation(row, resolved, target.installationId)
        ) {
          report({ [item.id]: accept(job, row) });
          return;
        }
      }
      const hash = await hashDeviceMediaItem(resolved, { shouldContinue: () => active(job) });
      if (!active(job)) return;
      if (hash.complete) {
        ready.push({ job, hash });
      } else {
        job.done = true;
        report({ [item.id]: { status: 'unavailable' } });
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

  async function hydrate(added: Job[]) {
    const rows = await readDeviceMediaStatuses(
      target.serverId,
      target.accountId,
      added.map(({ item }) => item.platformAssetId)
    );
    const updates: Record<string, GalleryEvidence> = {};
    const pending: Job[] = [];
    for (const job of added) {
      if (!active(job)) continue;
      const { item } = job;
      const row = rows.get(item.platformAssetId);
      job.row = row;
      if (item.availability !== 'available') {
        job.done = true;
        updates[item.id] = { status: 'unavailable' };
      } else if (!online) {
        job.done = true;
        updates[item.id] = row ? stale(row) : { status: 'unchecked' };
      } else if (
        !job.force &&
        row &&
        isFreshDeviceMediaStatus(row) &&
        hasComponentVersions(item) &&
        item.components.every((c) => c.detailsResolved !== false) &&
        matchesObservation(row, item, target.installationId)
      ) {
        updates[item.id] = accept(job, row);
      } else {
        updates[item.id] = row ? stale(row) : { status: 'checking' };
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

  function update(items: DeviceMediaItem[], force = new Set<string>()) {
    const visible = new Set(items);
    for (const [id, job] of jobs) {
      if (!visible.has(job.item) || force.has(id) || (job.done && job.row && !isFreshDeviceMediaStatus(job.row)))
        jobs.delete(id);
    }
    if (checking && !checking.some(active)) checking = undefined;
    ready = ready.filter(({ job }) => active(job));
    queue = queue.filter(active);
    const added: Job[] = [];
    for (const item of items) {
      if (jobs.has(item.id)) continue;
      const job = { item, force: force.has(item.id), done: false };
      jobs.set(item.id, job);
      added.push(job);
    }
    if (!items.length) {
      clearTimeout(flushTimer);
      flushTimer = undefined;
    }
    pump();
    if (added.length)
      void hydrate(added).catch(() => {
        const failed = added.filter(active);
        for (const job of failed) job.done = true;
        if (failed.length) {
          report(Object.fromEntries(failed.map(({ item }) => [item.id, { status: 'unknown' }])));
          onError(failed.map(({ item }) => item.id));
        }
      });
    else report({});
  }

  async function reload() {
    const snapshot = [...jobs.values()];
    const rows = await readDeviceMediaStatuses(
      target.serverId,
      target.accountId,
      snapshot.map(({ item }) => item.platformAssetId)
    );
    const changed = snapshot.filter((job) => {
      const row = rows.get(job.item.platformAssetId);
      return (
        active(job) &&
        row &&
        (row.observation !== job.row?.observation ||
          row.version !== job.row?.version ||
          row.lastVerifiedAt !== job.row?.lastVerifiedAt ||
          row.status !== job.row?.status ||
          row.mediaId !== job.row?.mediaId)
      );
    });
    if (!changed.length) return;
    const items = [...jobs.values()].map(({ item }) => item);
    for (const job of changed) jobs.delete(job.item.id);
    update(items);
  }

  return { update, reload };
}
