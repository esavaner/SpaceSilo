import {
  DEVICE_MEDIA_CHECK_BATCH_MAX,
  type DeviceMediaPlacementStatus,
  type DeviceMediaResolvedStatus,
  type UploadConflict,
} from '@repo/shared/common';
import { LocalMessageError } from '../i18n/translate';
import type { CoreApiClient } from '../api/core.client';
import type { DeviceMediaBaseline } from './device-media-baseline';
import {
  buildDeviceMediaHashCacheKey,
  hashDeviceMediaItem,
  hashDeviceMediaItems,
  listDeviceMediaAlbums,
  listDeviceMediaPage,
  resolveDeviceMediaItemVersionDetails,
  type DeviceMediaItem,
  type DeviceMediaItemHashResult,
  type DeviceMediaPage,
} from './device-media-library';
import { buildDeviceMediaUploadRequest, writeDeviceMediaChunk } from './device-media-upload';
import { deviceMediaRequest, DeviceMediaUnavailable } from './device-media-request';
import { verifyDeviceMedia } from './device-media-verification';
import { beginDiscovery } from './device-media-discovery';
import { syncCreationKey } from './device-media-sync-policy';
import { createSyncProgress, type SyncProgressTracker } from './device-media-sync-progress';
import { writeDeviceMediaPlacements, type DeviceMediaStatusRow } from './device-media-store';
import {
  acknowledgedPlacement,
  deviceMediaObservation,
  getDeviceMediaStatusVersion,
  hasComponentVersions,
  isDeviceMediaStatusVersionCurrent,
  loadRoutineDeviceMediaStatusCache,
  placementKey,
} from '../utils/device-media-status-cache';
import {
  getDeviceMediaSyncScopes,
  type DeviceMediaSyncProfile,
  type DeviceMediaSyncScope,
  type SyncRunSummary,
} from '../utils/device-media-sync-state';
import {
  summarizeDeviceMediaSyncBatch,
  type DeviceMediaSyncBatchItem,
  type DeviceMediaSyncBatchResult,
} from '../utils/device-media-sync-run';

type DeviceMediaTransferControl = 'continue' | 'suspend' | 'cancel';
type DeviceMediaTransferState = 'hashing' | 'checking' | 'uploading';

// React Native's Promise fallback calls the finally handler unconditionally.
// Restored and headless runs have no in-memory timing probe.
const untimed = () => {};

export type DeviceMediaTransferOptions = {
  automatic?: boolean;
  runId?: string;
  baseline?: DeviceMediaBaseline;
  client: CoreApiClient;
  item: DeviceMediaItem;
  hashed?: DeviceMediaItemHashResult;
  clientUploadId: string;
  installationId: string;
  albumId?: string;
  placedVersion?: string;
  allowDeletionOverride?: boolean;
  collisionPolicy?: 'rename' | 'skip';
  signal?: AbortSignal;
  shouldContinueHash?: () => boolean;
  shouldContinue?: () => Promise<DeviceMediaTransferControl>;
  resolveCollision?: (collision: {
    kind: 'filename';
    suggestedName: string;
    version: string;
    canReplace: boolean;
  }) => Promise<UploadConflict | 'cancel'>;
  onState?: (state: DeviceMediaTransferState) => void;
  onHashed?: (hashed: DeviceMediaItemHashResult) => void;
  onSession?: (sessionId: string) => Promise<void> | void;
  onProgress?: (progress: number) => void;
  onCheckpoint?: (checkpoint: { componentId: string; bytesReceived: number }) => Promise<void> | void;
};

export type DeviceMediaTransferResult = {
  outcome: 'committed' | 'skipped' | 'blocked' | 'suspended' | 'canceled';
  hashed: DeviceMediaItemHashResult;
  errorKey?: string;
  mediaId?: string;
  receiptId?: string;
  placement?: DeviceMediaPlacementStatus;
  collisionAction?: 'rename' | 'skip';
  deduplicated?: boolean;
  creationKey?: string | null;
};

const controlTransfer = async (options: DeviceMediaTransferOptions): Promise<DeviceMediaTransferControl> => {
  if (options.signal?.aborted) throw new DeviceMediaUnavailable();
  return options.shouldContinue ? await options.shouldContinue() : 'continue';
};

async function resolveTransferHash(options: DeviceMediaTransferOptions) {
  // Queue entries may outlive PhotoKit's exported URLs. Resolve from the parent again.
  const source =
    options.item.platform === 'ios'
      ? { ...options.item, components: options.item.components.map((c) => ({ ...c, detailsResolved: false })) }
      : options.item;
  const prepared = options.hashed;
  if (
    prepared?.complete &&
    prepared.itemId === source.id &&
    prepared.componentResults.length === source.components.length
  ) {
    // Still inspect every source just before start, even for an in-memory handoff.
    const current = await resolveDeviceMediaItemVersionDetails(source, true);
    if (
      hasComponentVersions(current) &&
      current.components.length === prepared.componentResults.length &&
      deviceMediaObservation(options.installationId, current) ===
        deviceMediaObservation(options.installationId, prepared.item) &&
      getDeviceMediaStatusVersion(current) === getDeviceMediaStatusVersion(prepared.item) &&
      current.components.every((component, index) => {
        const { componentId, role, result } = prepared.componentResults[index];
        return (
          component.detailsResolved !== false &&
          !component.inCloud &&
          component.uri &&
          component.identity === componentId &&
          component.role === role &&
          result.size === component.size &&
          result.cacheKey === buildDeviceMediaHashCacheKey(component) &&
          result.sha256
        );
      })
    )
      return { ...prepared, item: current };
  }
  const hashed = await hashDeviceMediaItem(source, {
    shouldContinue: () => !options.signal?.aborted && options.shouldContinueHash?.() !== false,
    baseline: options.baseline,
  });
  options.baseline?.hashed(hashed);
  return hashed;
}

export async function transferDeviceMediaItem(options: DeviceMediaTransferOptions): Promise<DeviceMediaTransferResult> {
  options.onState?.('hashing');
  const hashed = await resolveTransferHash(options);
  options.onHashed?.(hashed);
  if (hashed.item.unsupported) throw new LocalMessageError('phone.upload.unsupported');
  if (!hashed.complete) throw new LocalMessageError('phone.upload.missing');

  const initialControl = await controlTransfer(options);
  if (initialControl !== 'continue') {
    return { outcome: initialControl === 'cancel' ? 'canceled' : 'suspended', hashed };
  }

  const request = buildDeviceMediaUploadRequest(hashed.item, hashed, {
    clientUploadId: options.clientUploadId,
    installationId: options.installationId,
    albumId:
      options.placedVersion && options.placedVersion === getDeviceMediaStatusVersion(hashed.item)
        ? undefined
        : options.albumId,
    allowDeletionOverride: options.allowDeletionOverride,
  });
  if (!request) throw new LocalMessageError('phone.upload.missing');
  const creationKey = options.runId && syncCreationKey(options.runId, getDeviceMediaStatusVersion(hashed.item));

  options.onState?.('checking');
  const gallery = options.client.gallery;
  const startDone = options.baseline?.time('start');
  const started = await deviceMediaRequest(
    (signal) => gallery.startDeviceMediaUpload(request, signal),
    options.signal
  ).finally(startDone ?? untimed);
  if (!started?.outcome) throw new DeviceMediaUnavailable();
  if (started.outcome === 'blocked') {
    return { outcome: 'blocked', hashed, errorKey: started.errorKey };
  }
  if (started.outcome === 'committed' || started.outcome === 'skipped') {
    return {
      outcome: started.outcome,
      hashed,
      mediaId: started.mediaId,
      receiptId: started.receiptId,
      placement: started.placement,
      collisionAction: started.outcome === 'skipped' && options.collisionPolicy === 'skip' ? 'skip' : undefined,
      creationKey: started.creationKey,
      deduplicated: started.outcome === 'committed' && (!creationKey || started.creationKey !== creationKey),
    };
  }
  if (!started.session || started.session.components.length !== request.components.length)
    throw new DeviceMediaUnavailable();

  const sessionId = started.session.id;
  const cancel = () =>
    deviceMediaRequest((signal) => gallery.cancelDeviceMediaUpload(sessionId, signal)).catch(() => undefined);
  await options.onSession?.(sessionId);
  options.onState?.('uploading');
  const total = request.components.reduce((sum, component) => sum + component.size, 0);
  let transferred = started.session.components.reduce((sum, component) => sum + component.bytesReceived, 0);
  let allowDirect = true;
  for (const serverComponent of started.session.components) {
    const localComponent = hashed.item.components[serverComponent.position];
    const expected = request.components[serverComponent.position];
    if (!localComponent || !expected) throw new LocalMessageError('phone.upload.missing');
    let offset = serverComponent.bytesReceived;
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > expected.size) throw new DeviceMediaUnavailable();
    options.baseline?.observeOffset(serverComponent.id, offset, expected.size);
    while (offset < expected.size) {
      const control = await controlTransfer(options);
      if (control !== 'continue') {
        if (control === 'cancel') {
          await cancel();
        }
        return { outcome: control === 'cancel' ? 'canceled' : 'suspended', hashed };
      }
      const chunk = writeDeviceMediaChunk(
        localComponent,
        offset,
        expected.size - offset,
        'device-upload-chunks',
        options.clientUploadId,
        'phone.upload.missing',
        allowDirect
      );
      const { length } = chunk;
      try {
        const chunkDone = options.baseline?.time('chunk');
        const uploaded = await deviceMediaRequest(
          (signal) =>
            gallery.uploadDeviceMediaChunk(sessionId, serverComponent.id, offset, chunk.file, {
              direct: chunk.direct,
              automatic: options.automatic,
              signal,
              onProgress: ({ loaded, total: uploadTotal }) => {
                if (signal.aborted) return;
                options.baseline?.progress(loaded);
                if (!uploadTotal) return;
                const partial = Math.min(length, Math.max(0, (loaded / uploadTotal) * length));
                options.onProgress?.(Math.round(((transferred + partial) / total) * 100));
              },
            }),
          options.signal,
          120_000
        ).finally(chunkDone ?? untimed);
        if (
          !Number.isSafeInteger(uploaded?.bytesReceived) ||
          uploaded.bytesReceived <= offset ||
          uploaded.bytesReceived > expected.size
        )
          throw new DeviceMediaUnavailable();
        transferred += uploaded.bytesReceived - offset;
        offset = uploaded.bytesReceived;
        options.baseline?.observeOffset(serverComponent.id, offset, expected.size);
        await options.onCheckpoint?.({ componentId: serverComponent.id, bytesReceived: offset });
        options.onProgress?.(Math.round((transferred / total) * 100));
      } catch (error) {
        // A reverse proxy may still limit request bodies to the previous chunk size.
        if (!chunk.direct || !error || typeof error !== 'object' || !('status' in error) || error.status !== 413)
          throw error;
        allowDirect = false;
      } finally {
        if (chunk.temporary && chunk.file.exists) chunk.file.delete();
      }
    }
  }

  const finalControl = await controlTransfer(options);
  if (finalControl !== 'continue') {
    if (finalControl === 'cancel') {
      await cancel();
    }
    return { outcome: finalControl === 'cancel' ? 'canceled' : 'suspended', hashed };
  }

  const finalize = (dto: Parameters<typeof gallery.finalizeDeviceMediaUpload>[1]) =>
    deviceMediaRequest(
      (signal) => gallery.finalizeDeviceMediaUpload(sessionId, { ...dto, creationKey }, signal),
      options.signal,
      120_000
    ).finally(options.baseline?.time('finalize') ?? untimed);
  let finalized = await finalize({});
  let collisions = 0;
  let collisionAction: 'rename' | 'skip' | undefined;
  while (finalized?.outcome === 'collision' && finalized.collision) {
    if (options.collisionPolicy && ++collisions > 3) throw new Error('phone.upload.failed');
    const collision = {
      kind: 'filename' as const,
      suggestedName: finalized.collision.suggestedName,
      version: finalized.collision.version,
      canReplace: finalized.collision.canReplace,
    };
    const action =
      options.collisionPolicy ??
      (options.resolveCollision
        ? await options.resolveCollision(collision)
        : (() => {
            throw new Error('phone.upload.failed');
          })());
    if (action === 'cancel') {
      await cancel();
      return { outcome: 'canceled', hashed };
    }
    const control = await controlTransfer(options);
    if (control !== 'continue') return { outcome: control === 'cancel' ? 'canceled' : 'suspended', hashed };
    finalized = await finalize({
      conflict: action,
      collisionVersion: finalized.collision.version,
    });
    collisionAction = action === 'replace' ? undefined : action;
  }
  if (finalized?.outcome !== 'committed' && finalized?.outcome !== 'skipped') throw new DeviceMediaUnavailable();
  if (finalized.outcome === 'committed') options.baseline?.committed(isDeviceMediaVideo(hashed.item));
  // The queue clears both fields in the same durable write as the terminal result.
  return {
    outcome: finalized.outcome === 'committed' ? 'committed' : 'skipped',
    hashed,
    mediaId: finalized.mediaId,
    receiptId: finalized.receiptId,
    creationKey: finalized.creationKey,
    // Older servers omit this field. Preserve their original finalize behavior.
    deduplicated: !!creationKey && finalized.creationKey !== undefined && finalized.creationKey !== creationKey,
    placement: finalized.placement,
    collisionAction,
  };
}

export type DeviceMediaSyncUploadResult = DeviceMediaSyncBatchItem & {
  item: DeviceMediaItem;
  mediaId?: string;
  receiptId?: string;
};

export type DeviceMediaSyncRunnerOptions = {
  baseline?: DeviceMediaBaseline;
  client: CoreApiClient;
  installationId: string;
  profile: DeviceMediaSyncProfile;
  runId: string;
  startScopeIndex?: number;
  signal?: AbortSignal;
  progress?: SyncProgressTracker;
  shouldContinue: () => boolean;
  shouldContinueHash?: () => boolean;
  canContinue: () => Promise<boolean>;
  uploadBatch: (
    items: DeviceMediaItem[],
    scope: DeviceMediaSyncScope,
    prepared: ReadonlyMap<string, DeviceMediaItemHashResult>,
    workers: 1 | 2 | 3,
    placedVersions: ReadonlyMap<string, string>
  ) => Promise<DeviceMediaSyncUploadResult[]>;
  onScopeStart?: (scope: DeviceMediaSyncScope, index: number, total: number) => Promise<void> | void;
  onScopeComplete?: (
    scope: DeviceMediaSyncScope,
    index: number,
    result: DeviceMediaSyncBatchResult
  ) => Promise<void> | void;
  onStatusesUpdated?: (assetIds: string[]) => void;
  onPlacementChanged?: () => void;
};

export type DeviceMediaSyncRunnerResult = {
  summary: SyncRunSummary;
  completed: boolean;
  waiting: boolean;
  waitingError?: string;
};

type ScopeOutcome = DeviceMediaSyncBatchItem & { item: Pick<DeviceMediaItem, 'platformAssetId'> };
type PlacementRecord = {
  item: ScopeOutcome['item'];
  status?: DeviceMediaResolvedStatus | 'failed';
  mediaId?: string;
  version: string;
  placementMappingIds: string[];
  result: ScopeOutcome;
};
type SeenDeviceMedia = PlacementRecord & { item: DeviceMediaItem; result: DeviceMediaSyncUploadResult };

const suppressedStatuses = new Set<DeviceMediaResolvedStatus>(['in-server-trash', 'deleted-on-server']);

const failedResult = (item: DeviceMediaItem, error = 'sync.failed'): DeviceMediaSyncUploadResult => ({
  item,
  status: 'failed',
  error,
});

const outcomeFromCheckedStatus = <T extends ScopeOutcome['item']>(
  item: T,
  row: DeviceMediaStatusRow,
  runId: string,
  progress: SyncProgressTracker
): DeviceMediaSyncBatchItem & { item: T; mediaId?: string; receiptId?: string } => {
  const { status, creationKey, version } = row;
  if (status === 'on-server') {
    // Queuing is durable before dispatch. Avoid computing keys for unchanged libraries.
    const recovered =
      creationKey && progress.hasUnfinishedAttempt(row.assetId) && creationKey === syncCreationKey(runId, version);
    return {
      item,
      status: 'uploaded',
      result: recovered ? 'uploaded' : 'deduplicated',
      mediaId: row.mediaId ?? undefined,
      receiptId: row.receiptId ?? undefined,
    };
  }
  if (suppressedStatuses.has(status)) {
    return { item, status: 'skipped', result: 'excluded', error: 'sync.excluded' };
  }
  return { item, status: 'uncertain', error: 'sync.failed' };
};

// One status read per page. Publish verified versions while slower metadata reads are still outstanding.
async function loadCachedPage(
  options: DeviceMediaSyncRunnerOptions,
  progress: SyncProgressTracker,
  items: DeviceMediaItem[]
) {
  const records = new Map<string, SeenDeviceMedia>();
  const pending: (DeviceMediaSyncUploadResult & { version: string })[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;
  let writing = Promise.resolve();

  function flush() {
    clearTimeout(timer);
    timer = undefined;
    if (!pending.length || closed || options.signal?.aborted || !options.shouldContinue()) return;
    // The tracker serializes writes. Observe timer failures now and propagate them at page exit.
    writing = progress.record(pending.splice(0));
    void writing.catch(() => {
      closed = true;
    });
    return writing;
  }

  function match(item: DeviceMediaItem, row: DeviceMediaStatusRow) {
    if (closed || (row.status !== 'on-server' && !suppressedStatuses.has(row.status))) return;
    const mediaId = row.mediaId ?? undefined;
    const result = outcomeFromCheckedStatus(item, row, options.runId, progress);
    const { status, version, placementMappingIds } = row;
    records.set(item.id, { item, status, mediaId, version, placementMappingIds, result });
    pending.push({ ...result, version });
    if (pending.length >= 25) return flush();
    timer ??= setTimeout(flush, 200);
  }

  let statuses: Map<string, DeviceMediaStatusRow>;
  try {
    statuses = await loadRoutineDeviceMediaStatusCache(
      options.profile.serverId,
      options.profile.accountId,
      items,
      Date.now(),
      options.installationId,
      match
    );
    flush();
  } finally {
    closed = true;
    clearTimeout(timer);
    await writing;
  }
  if (options.signal?.aborted || !options.shouldContinue()) throw new DeviceMediaUnavailable();
  return { statuses, records };
}

// Membership is authoritative only within this pass, for this account and target.
type AlbumTarget = {
  available?: boolean;
  membership: Map<string, 'present' | 'absent' | 'rejected'>;
};

async function checkMembership(
  options: DeviceMediaSyncRunnerOptions,
  target: AlbumTarget,
  albumId: string,
  records: PlacementRecord[]
) {
  const ids = new Set<string>();
  for (const { status, mediaId } of records) {
    if (status === 'on-server' && mediaId && !target.membership.has(mediaId)) ids.add(mediaId);
  }
  const pending = [...ids];
  // The first membership batch doubles as the availability check, even for an empty album.
  if (!pending.length && target.available !== undefined) return;
  let offset = 0;
  do {
    if (!options.shouldContinue() || !(await options.canContinue())) throw new DeviceMediaUnavailable();
    const photoIds = pending.slice(offset, offset + DEVICE_MEDIA_CHECK_BATCH_MAX);
    const membership = await deviceMediaRequest(
      (signal) => options.client.album.syncMembership(albumId, { photoIds }, signal),
      options.signal
    ).catch((error) => {
      if (error.status === 403 || error.status === 404) return null;
      throw error;
    });
    if (!membership?.available || !Array.isArray(membership.photoIds)) {
      target.available = false;
      return;
    }
    target.available = true;
    const present = new Set(membership.photoIds);
    for (const id of photoIds) target.membership.set(id, present.has(id) ? 'present' : 'absent');
    offset += photoIds.length;
  } while (offset < pending.length);
}

async function ensureScopePlacements(
  options: DeviceMediaSyncRunnerOptions,
  mapping: NonNullable<DeviceMediaSyncScope['mapping']>,
  target: AlbumTarget,
  records: PlacementRecord[]
) {
  const albumId = mapping.targetAlbumId;
  const { serverId, accountId, personalGroupId } = options.profile;
  const eligible = records.filter(
    (record): record is PlacementRecord & { mediaId: string } =>
      record.status === 'on-server' && Boolean(record.mediaId)
  );
  await checkMembership(options, target, albumId, eligible);
  const unacknowledged = eligible.filter((record) => !acknowledgedPlacement(record.placementMappingIds, mapping));
  const missing = new Set(
    unacknowledged.filter(({ mediaId }) => target.membership.get(mediaId) === 'absent').map(({ mediaId }) => mediaId)
  );
  if (target.available && missing.size) {
    if (!options.shouldContinue() || !(await options.canContinue())) throw new DeviceMediaUnavailable();
    const album = await deviceMediaRequest(
      (signal) => options.client.album.addPhotos(albumId, { photoIds: [...missing] }, signal),
      options.signal
    ).catch((error) => {
      // The server rejects the whole batch for a moved or trashed photo.
      if (error.status === 403 || error.status === 404) target.available = false;
      else if (error.status !== 400) throw error;
      return null;
    });
    const added = new Set(
      album?.id === albumId && album.groupId === personalGroupId && !album.deletedAt ? album.photoIds : []
    );
    for (const id of missing) target.membership.set(id, added.has(id) ? 'present' : 'rejected');
    if (added.size && options.shouldContinue() && !options.signal?.aborted) options.onPlacementChanged?.();
  }
  if (!options.shouldContinue() || options.signal?.aborted) throw new DeviceMediaUnavailable();
  const placed = (id?: string) => target.available && id && target.membership.get(id) === 'present';
  const changes = unacknowledged.filter(({ mediaId }) => placed(mediaId));
  if (changes.length) {
    const key = placementKey(mapping.id, albumId);
    await writeDeviceMediaPlacements(
      serverId,
      accountId,
      changes.map(({ item, version, mediaId }) => ({ assetId: item.platformAssetId, version, mediaId })),
      albumId,
      key
    );
    for (const record of changes) record.placementMappingIds.push(key);
  }
  return records.map<ScopeOutcome>(({ status, mediaId, result }) =>
    status === 'on-server' ? { ...result, placement: placed(mediaId) ? 'placed' : 'not-in-target-album' } : result
  );
}

// A single check can run ahead of the current upload batch. Hold at most one
// more batch of metadata while the server is busy. Only the transfer workers
// open chunks (three at most, one per worker).
const READY_LIMIT = 24;
type ReadyItem = { item: DeviceMediaItem; hash?: DeviceMediaItemHashResult };

async function processPage(
  options: DeviceMediaSyncRunnerOptions,
  scope: DeviceMediaSyncScope,
  progress: SyncProgressTracker,
  needsHash: DeviceMediaItem[],
  cachedUploads: DeviceMediaItem[],
  statuses: Map<string, DeviceMediaStatusRow>,
  records: Map<string, SeenDeviceMedia>,
  readAhead: () => void
) {
  let ready: ReadyItem[] = [];
  let checking: Promise<void> | undefined;
  let uploading: Promise<void> | undefined;
  let video: Promise<void> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let limit = needsHash.length ? 3 : READY_LIMIT;
  let failure: unknown;
  const active = () => !failure && !options.signal?.aborted && options.shouldContinue();
  const fail = (error: unknown) => {
    failure ??= error;
  };
  const eligible = async () => {
    if (!active()) return false;
    if (!(await options.canContinue())) throw new DeviceMediaUnavailable();
    return active();
  };

  async function upload(
    items: DeviceMediaItem[],
    prepared: Map<string, DeviceMediaItemHashResult>,
    workers: 1 | 2 | 3
  ) {
    progress.activity('uploading');
    const placedVersions = new Map<string, string>();
    if (scope.mapping) {
      for (const { id } of items) {
        const row = statuses.get(id);
        if (row && acknowledgedPlacement(row.placementMappingIds, scope.mapping)) placedVersions.set(id, row.version);
      }
    }
    const pending = options.uploadBatch(items, scope, prepared, workers, placedVersions);
    readAhead();
    const resultsByItem = new Map((await pending).map((result) => [result.item.id, result]));
    if (!options.shouldContinue()) return;
    const results = items.map((item) => resultsByItem.get(item.id) ?? { ...failedResult(item), status: 'uncertain' });
    await progress.record(results);
    for (const result of results) {
      const version = getDeviceMediaStatusVersion(result.item);
      const previous = statuses.get(result.item.id);
      records.set(result.item.id, {
        item: result.item,
        status: result.status === 'uploaded' ? 'on-server' : 'failed',
        mediaId: result.mediaId,
        version,
        placementMappingIds: previous?.version === version ? previous.placementMappingIds : [],
        result,
      });
    }
    if (results.some((result) => result.status === 'suspended')) throw new DeviceMediaUnavailable();
  }

  async function check(batch: ReadyItem[]) {
    if (!(await eligible())) return;
    const hashes = batch.flatMap(({ hash }) => (hash?.complete ? [hash] : []));
    if (hashes.length && !uploading && !video) progress.activity('checking');
    const checked = await verifyDeviceMedia(
      {
        serverId: options.profile.serverId,
        accountId: options.profile.accountId,
        installationId: options.installationId,
        check: options.client.gallery.checkDeviceMedia,
        signal: options.signal,
      },
      hashes,
      active
    ).finally((hashes.length ? options.baseline?.time('check') : undefined) ?? untimed);
    if (!active()) return;
    if (checked.size) options.onStatusesUpdated?.([...checked.values()].map((row) => row.assetId));
    const items: DeviceMediaItem[] = [];
    const outcomes: DeviceMediaSyncUploadResult[] = [];
    for (const { item, hash } of batch) {
      const row = checked.get(item.id);
      if (row) statuses.set(item.id, row);
      if (!hash || row?.status === 'local-only' || row?.status === 'partially-backed-up') {
        items.push(item);
        outcomes.push({ item, status: 'queued' });
      } else {
        const result: DeviceMediaSyncUploadResult = row
          ? outcomeFromCheckedStatus(item, row, options.runId, progress)
          : item.unsupported
            ? { item, status: 'unsupported', error: 'phone.upload.unsupported' }
            : !hash.complete
              ? { item, status: 'unavailable', error: 'phone.upload.missing' }
              : { ...failedResult(item), status: 'uncertain' };
        records.set(item.id, {
          item,
          status: row?.status ?? 'failed',
          mediaId: result.mediaId,
          version: row?.version ?? getDeviceMediaStatusVersion(item),
          placementMappingIds: row?.placementMappingIds ?? [],
          result,
        });
        outcomes.push(result);
      }
    }
    await progress.record(outcomes);
    if (!items.length) return;
    // A long video owns one slot. Keep feeding the other two across
    // batch boundaries, without starting another video or another pool.
    const videos = items.filter(isDeviceMediaVideo);
    const photos = items.filter((item) => !isDeviceMediaVideo(item));
    await uploading;
    if (videos.length) await video;
    if (!(await eligible())) return;
    const prepared = new Map(hashes.map((hash) => [hash.itemId, hash]));
    if (videos.length) {
      video = upload(videos, prepared, 1)
        .catch(fail)
        .finally(() => {
          video = undefined;
        });
    }
    if (photos.length) {
      uploading = upload(photos, prepared, video ? 2 : 3)
        .catch(fail)
        .finally(() => {
          uploading = undefined;
        });
    }
  }

  function flush() {
    if (checking || !ready.length || !active()) return;
    clearTimeout(timer);
    timer = undefined;
    const batch = ready;
    ready = [];
    limit = Math.min(READY_LIMIT, limit * 2);
    checking = check(batch)
      .catch(fail)
      .finally(() => {
        checking = undefined;
        if (ready.length >= limit || !timer) flush();
      });
  }

  async function offer(entry: ReadyItem) {
    while (active() && ready.length >= limit) await checking;
    if (!active()) return;
    ready.push(entry);
    if (ready.length >= limit) flush();
    else
      timer ??= setTimeout(() => {
        timer = undefined;
        flush();
      }, 350);
  }

  async function hash(items: DeviceMediaItem[]) {
    if (!items.length) return;
    let lastYield = performance.now();
    let remaining = items.length;
    await hashDeviceMediaItems(items, {
      baseline: options.baseline,
      shouldContinue: () =>
        !failure && !options.signal?.aborted && (options.shouldContinueHash ?? options.shouldContinue)(),
      onResult: async (hash) => {
        options.baseline?.hashed(hash);
        await offer({ item: hash.item, hash });
        // Let pending network callbacks and policy changes run on fast cache reads too.
        if (--remaining && performance.now() - lastYield >= 100) {
          await new Promise((resolve) => setTimeout(resolve, 0));
          lastYield = performance.now();
        }
      },
    });
  }

  if (needsHash.length) progress.activity('hashing');
  // Each reader owns a batched SQLite lookup. Video cannot hold the first
  // photo check hostage, and neither reader can outrun the ready queue.
  await Promise.all([
    hash(needsHash.filter((item) => !isDeviceMediaVideo(item))).catch(fail),
    hash(needsHash.filter(isDeviceMediaVideo)).catch(fail),
    (async () => {
      for (const item of cachedUploads) await offer({ item });
    })().catch(fail),
  ]);
  clearTimeout(timer);
  while (checking || (active() && ready.length)) {
    flush();
    await checking;
  }
  await Promise.all([video, uploading]);
  if (failure) throw failure;
}

export async function runDeviceMediaSync(options: DeviceMediaSyncRunnerOptions): Promise<DeviceMediaSyncRunnerResult> {
  const progress = options.progress ?? createSyncProgress();
  try {
    return await runScopes(options, progress);
  } catch (error) {
    if (error instanceof DeviceMediaUnavailable || options.signal?.aborted || !options.shouldContinue())
      return { summary: progress.summary, completed: false, waiting: options.shouldContinue() };
    throw error;
  }
}

async function runScopes(options: DeviceMediaSyncRunnerOptions, progress: SyncProgressTracker) {
  const scopes = getDeviceMediaSyncScopes(options.profile.mappings);
  const sourceAlbums = options.profile.mappings.length ? await listDeviceMediaAlbums() : null;
  const permissionDenied = () => ({
    summary: progress.summary,
    completed: false,
    waiting: true,
    waitingError: 'phone.permission.denied',
  });
  if (sourceAlbums && !sourceAlbums.permission.granted) return permissionDenied();
  const sourceIds = new Set(sourceAlbums?.albums.map((album) => album.id));
  const seen = new Map<string, SeenDeviceMedia>();
  const targets = new Map<string, AlbumTarget>();
  for (let index = options.startScopeIndex ?? 0; index < scopes.length; index += 1) {
    if (!options.shouldContinue()) return { summary: progress.summary, completed: false, waiting: false };
    if (!(await options.canContinue())) return { summary: progress.summary, completed: false, waiting: true };
    const scope = scopes[index];
    const mapping = scope.mapping;
    await options.onScopeStart?.(scope, index, scopes.length);
    progress.activity('scanning');

    const target: AlbumTarget = (mapping && targets.get(mapping.targetAlbumId)) ?? { membership: new Map() };
    if (mapping) targets.set(mapping.targetAlbumId, target);
    if (mapping && !sourceIds.has(mapping.sourceAlbumId)) {
      const result = summarizeDeviceMediaSyncBatch([{ status: 'failed', error: 'sync.sourceMissing' }], false);
      await progress.scope(scope.id, false, []);
      await options.onScopeComplete?.(scope, index, result);
      continue;
    }

    const scopeResults: ScopeOutcome[] = [];
    const discovery = await beginDiscovery(options, scope, seen).finally(
      options.baseline?.time('discovery') ?? untimed
    );
    let completeScope = true;
    // A companion may be listed before or after its owner. Reconcile actual
    // provider IDs across all pages, even without a native history token.
    const unmatched = new Map<string, number>();
    const account = (id: string, delta: number) => {
      const count = (unmatched.get(id) ?? 0) + delta;
      if (count) unmatched.set(id, count);
      else unmatched.delete(id);
    };
    let cursor: string | undefined;
    let companions: DeviceMediaPage['companions'];
    const discover = (cursor?: string) =>
      listDeviceMediaPage({
        scope: mapping ? { albumId: mapping.sourceAlbumId } : 'camera-roll',
        cursor,
        companions,
        shouldContinue: options.shouldContinue,
        limit: DEVICE_MEDIA_CHECK_BATCH_MAX,
        resolveDetails: false,
      }).finally(options.baseline?.time('discovery') ?? untimed);
    let next: ReturnType<typeof discover> | undefined;
    let changes = discovery?.page;
    do {
      if (!options.shouldContinue()) return { summary: progress.summary, completed: false, waiting: false };
      if (!(await options.canContinue())) return { summary: progress.summary, completed: false, waiting: true };
      // Dispatch changed items first. Reconcile retained versions in bounded
      // batches, including live placement even when the library didn't change.
      if (!changes && discovery?.hasCached) {
        const cached = await discovery.readCached();
        if (!options.shouldContinue() || options.signal?.aborted) throw new DeviceMediaUnavailable();
        if (cached) {
          options.baseline?.reused(cached.length);
          const records = cached.map((row) => {
            const item = { platformAssetId: row.assetId };
            const mediaId = row.mediaId ?? undefined;
            const result = outcomeFromCheckedStatus(item, row, options.runId, progress);
            return { ...row, item, mediaId, result };
          });
          await progress.record(records.map(({ result, version }) => ({ ...result, version })));
          if (mapping) {
            progress.activity('placing');
            scopeResults.push(...(await ensureScopePlacements(options, mapping, target, records)));
          } else {
            scopeResults.push(...records.map(({ result }) => result));
          }

          if (target.available === false) break;
          continue;
        }
        // The paged replay replaces this scope summary. The run ledger
        // deduplicates versions already published for this run.
        scopeResults.length = 0;
      }
      if (cursor) progress.activity('scanning');
      const page = changes ?? (await (next ?? discover(cursor)));
      companions = page.companions;
      if (!changes) options.baseline?.page();
      changes = undefined;
      next = undefined;
      if (!options.shouldContinue() || options.signal?.aborted) throw new DeviceMediaUnavailable();
      if (!page.permission.granted) return permissionDenied();
      if (page.error) {
        completeScope = false;
        break;
      }
      if (page.permission.accessPrivileges === 'limited' || (page.hasMore && !page.nextCursor)) {
        completeScope = false;
      }
      const uniqueItems: DeviceMediaItem[] = [];
      const pageIds = new Set<string>();
      options.baseline?.inspect(page.items.length);
      const duplicateRecords: SeenDeviceMedia[] = [];
      for (const item of page.items) {
        const observation = deviceMediaObservation(options.installationId, item);
        if (pageIds.has(observation)) continue;
        pageIds.add(observation);
        const existing = seen.get(observation);
        if (existing && (await isDeviceMediaStatusVersionCurrent(existing.version, item))) {
          duplicateRecords.push(existing);
        } else {
          uniqueItems.push(item);
        }
      }

      const { statuses: routineStatuses, records: pageRecords } = await loadCachedPage(options, progress, uniqueItems);
      const needsHash: DeviceMediaItem[] = [];
      const readyToUpload: DeviceMediaItem[] = [];
      for (const item of uniqueItems) {
        if (pageRecords.has(item.id)) continue;
        const cached = routineStatuses.get(item.id);
        if (
          cached &&
          hasComponentVersions(item) &&
          (cached.status === 'local-only' || cached.status === 'partially-backed-up')
        ) {
          readyToUpload.push(item);
        } else {
          needsHash.push(item);
        }
      }

      if (mapping && target.available === undefined && (page.items.length || !discovery?.hasCached)) {
        await checkMembership(options, target, mapping.targetAlbumId, [...pageRecords.values(), ...duplicateRecords]);
      }
      if (target.available === false) break;
      await processPage(options, scope, progress, needsHash, readyToUpload, routineStatuses, pageRecords, () => {
        if (page.nextCursor && !next) {
          next = discover(page.nextCursor);
          // Surface a read failure when consuming this page, even if upload pauses first.
          void next.catch(() => undefined);
        }
      });
      if (!options.shouldContinue() || options.signal?.aborted || !(await options.canContinue()))
        throw new DeviceMediaUnavailable();

      for (const record of pageRecords.values()) {
        // Only this scope's uploads can supply a placement. Both upload paths persist it with the receipt.
        if (mapping && record.status === 'on-server' && record.mediaId) {
          if (record.result.placement === 'placed') {
            target.membership.set(record.mediaId, 'present');
            record.placementMappingIds.push(placementKey(mapping.id, mapping.targetAlbumId));
          } else if (record.result.placement === 'not-in-target-album') {
            target.membership.set(record.mediaId, 'rejected');
          }
        }
        seen.set(deviceMediaObservation(options.installationId, record.item), {
          ...record,
          result: record.result.status === 'uploaded' ? { ...record.result, result: 'deduplicated' } : record.result,
        });
      }
      const currentRecords = [...pageRecords.values(), ...duplicateRecords];
      if (currentRecords.length !== page.items.length) completeScope = false;
      if (page.assetIds) {
        for (const id of page.assetIds) account(id, 1);
        for (const { item } of currentRecords) {
          for (const part of item.components) {
            if (part.role !== 'live-photo-video') account(part.platformAssetId, -1);
          }
        }
      }
      discovery?.collect(currentRecords);
      let pageOutcomes: ScopeOutcome[] = currentRecords.map((record) => record.result);
      if (mapping && currentRecords.length) {
        progress.activity('placing');
        pageOutcomes = await ensureScopePlacements(options, mapping, target, currentRecords);
      }
      if (!options.shouldContinue()) return { summary: progress.summary, completed: false, waiting: false };
      scopeResults.push(...pageOutcomes);
      if (page.nextCursor && page.nextCursor === cursor) {
        completeScope = false;
        break;
      }
      if (mapping && currentRecords.length && !target.available) break;
      cursor = page.nextCursor ?? undefined;
    } while (cursor || discovery?.hasCached);

    if (target.available === false || unmatched.size) completeScope = false;
    if (discovery)
      completeScope = await discovery.finish(completeScope).finally(options.baseline?.time('discovery') ?? untimed);
    const result = summarizeDeviceMediaSyncBatch(scopeResults, completeScope);
    if (target.available === false) result.error = 'sync.albumMissing';
    await progress.scope(scope.id, completeScope, mapping ? scopeResults : []);
    await options.onScopeComplete?.(scope, index, result);
  }

  return { summary: await progress.finish(), completed: true, waiting: false };
}

export const isDeviceMediaVideo = (item: DeviceMediaItem) =>
  item.type === 'video' || item.components.some((component) => component.type === 'video');

export async function runDeviceMediaUploadBatch<T>(
  items: DeviceMediaItem[],
  upload: (item: DeviceMediaItem) => Promise<T>,
  workers: 1 | 2 | 3 = 3
) {
  const results = new Array<T>(items.length);
  const pending = items.map((item, index) => ({ item, index }));
  const active = new Map<number, Promise<void>>();
  while (pending.length || active.size) {
    while (active.size < workers) {
      const videoActive = [...active.keys()].some((index) => isDeviceMediaVideo(items[index]));
      const nextIndex = pending.findIndex(({ item }) => !isDeviceMediaVideo(item) || !videoActive);
      if (nextIndex < 0) break;
      const [{ item, index }] = pending.splice(nextIndex, 1);
      const task = upload(item)
        .then((result) => {
          results[index] = result;
        })
        .finally(() => active.delete(index));
      active.set(index, task);
    }
    if (active.size) {
      try {
        await Promise.race(active.values());
      } catch (error) {
        await Promise.allSettled(active.values());
        throw error;
      }
    }
  }
  return results;
}
