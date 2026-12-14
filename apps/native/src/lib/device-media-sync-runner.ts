import {
  DEVICE_MEDIA_CHECK_BATCH_MAX,
  DEVICE_MEDIA_UPLOAD_CHUNK_MAX,
  type DeviceMediaPlacementStatus,
  type DeviceMediaResolvedStatus,
  type UploadConflict,
} from '@repo/shared/common';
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
} from './device-media-library';
import { buildDeviceMediaUploadRequest, writeDeviceMediaChunk } from './device-media-upload';
import { deviceMediaRequest, DeviceMediaUnavailable } from './device-media-request';
import { verifyDeviceMedia } from './device-media-verification';
import { createSyncProgress, type SyncProgressTracker } from './device-media-sync-progress';
import { writeDeviceMediaPlacements } from './device-media-store';
import {
  deviceMediaObservation,
  getDeviceMediaStatusVersion,
  hasComponentVersions,
  isDeviceMediaStatusVersionCurrent,
  loadRoutineDeviceMediaStatusCache,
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

export type DeviceMediaTransferOptions = {
  automatic?: boolean;
  baseline?: DeviceMediaBaseline;
  client: CoreApiClient;
  item: DeviceMediaItem;
  hashed?: DeviceMediaItemHashResult;
  clientUploadId: string;
  installationId: string;
  albumId?: string;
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
  onSession?: (sessionId?: string) => Promise<void> | void;
  onProgress?: (progress: number) => void;
  onCheckpoint?: (checkpoint: { componentId: string; bytesReceived: number } | undefined) => Promise<void> | void;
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
  if (!hashed.complete) throw new Error('errors.deviceMediaUploadLocal');

  const initialControl = await controlTransfer(options);
  if (initialControl !== 'continue') {
    return { outcome: initialControl === 'cancel' ? 'canceled' : 'suspended', hashed };
  }

  const request = buildDeviceMediaUploadRequest(hashed.item, hashed, {
    clientUploadId: options.clientUploadId,
    installationId: options.installationId,
    albumId: options.albumId,
    allowDeletionOverride: options.allowDeletionOverride,
  });
  if (!request) throw new Error('errors.deviceMediaUploadLocal');

  options.onState?.('checking');
  const gallery = options.client.gallery;
  const startDone = options.baseline?.time('start');
  const started = await deviceMediaRequest(
    (signal) => gallery.startDeviceMediaUpload(request, signal),
    options.signal
  ).finally(startDone);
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
      deduplicated: started.outcome === 'committed',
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
  for (const serverComponent of started.session.components) {
    const localComponent = hashed.item.components[serverComponent.position];
    const expected = request.components[serverComponent.position];
    if (!localComponent || !expected) throw new Error('errors.deviceMediaUploadLocal');
    let offset = serverComponent.bytesReceived;
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > expected.size) throw new DeviceMediaUnavailable();
    while (offset < expected.size) {
      const control = await controlTransfer(options);
      if (control !== 'continue') {
        if (control === 'cancel') {
          await cancel();
        }
        return { outcome: control === 'cancel' ? 'canceled' : 'suspended', hashed };
      }
      const length = Math.min(DEVICE_MEDIA_UPLOAD_CHUNK_MAX, expected.size - offset);
      const chunk = writeDeviceMediaChunk(
        localComponent,
        offset,
        length,
        'device-upload-chunks',
        options.clientUploadId,
        'errors.deviceMediaUploadLocal'
      );
      try {
        const chunkDone = options.baseline?.time('chunk');
        const uploaded = await deviceMediaRequest(
          (signal) =>
            gallery.uploadDeviceMediaChunk(sessionId, serverComponent.id, offset, chunk.file, {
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
        ).finally(chunkDone);
        if (
          !Number.isSafeInteger(uploaded?.bytesReceived) ||
          uploaded.bytesReceived <= offset ||
          uploaded.bytesReceived > expected.size
        )
          throw new DeviceMediaUnavailable();
        options.baseline?.acknowledged(uploaded.bytesReceived - offset);
        transferred += uploaded.bytesReceived - offset;
        offset = uploaded.bytesReceived;
        await options.onCheckpoint?.({ componentId: serverComponent.id, bytesReceived: offset });
        options.onProgress?.(Math.round((transferred / total) * 100));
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
      (signal) => gallery.finalizeDeviceMediaUpload(sessionId, dto, signal),
      options.signal,
      120_000
    ).finally(options.baseline?.time('finalize'));
  let finalized = await finalize({});
  let collisions = 0;
  let collisionAction: 'rename' | 'skip' | undefined;
  while (finalized?.outcome === 'collision' && finalized.collision) {
    if (options.collisionPolicy && ++collisions > 3) throw new Error('errors.deviceMediaUploadSingle');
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
            throw new Error('errors.deviceMediaUploadSingle');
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
  await options.onSession?.();
  await options.onCheckpoint?.(undefined);
  return {
    outcome: finalized.outcome === 'committed' ? 'committed' : 'skipped',
    hashed,
    mediaId: finalized.mediaId,
    receiptId: finalized.receiptId,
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
    workers: 1 | 2 | 3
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
};

type SeenDeviceMedia = {
  item: DeviceMediaItem;
  status?: DeviceMediaResolvedStatus | 'failed';
  mediaId?: string;
  receiptId?: string;
  placement?: DeviceMediaPlacementStatus;
  result: DeviceMediaSyncUploadResult;
};

const suppressedStatuses = new Set<DeviceMediaResolvedStatus>(['in-server-trash', 'deleted-on-server']);

const failedResult = (item: DeviceMediaItem, error = 'errors.deviceMediaSyncFailed'): DeviceMediaSyncUploadResult => ({
  item,
  status: 'failed',
  error,
});

const outcomeFromCheckedStatus = (
  item: DeviceMediaItem,
  status: DeviceMediaResolvedStatus,
  mediaId?: string,
  receiptId?: string
): DeviceMediaSyncUploadResult => {
  if (status === 'on-server') {
    return { item, status: 'uploaded', result: 'deduplicated', mediaId, receiptId };
  }
  if (suppressedStatuses.has(status)) {
    return { item, status: 'skipped', result: 'excluded', error: 'errors.deviceMediaSyncExcluded' };
  }
  return { ...failedResult(item), status: 'uncertain' };
};

async function ensureScopePlacements(
  options: DeviceMediaSyncRunnerOptions,
  mapping: NonNullable<DeviceMediaSyncScope['mapping']>,
  records: SeenDeviceMedia[]
) {
  const eligible = records.filter(
    (record): record is SeenDeviceMedia & { status: 'on-server'; mediaId: string } =>
      record.status === 'on-server' && Boolean(record.mediaId)
  );
  const ids = eligible.map((record) => record.mediaId);
  const placed = new Set<string>();
  for (let offset = 0; offset < ids.length; offset += DEVICE_MEDIA_CHECK_BATCH_MAX) {
    const membership = await deviceMediaRequest(
      (signal) =>
        options.client.album.syncMembership(
          mapping.targetAlbumId,
          {
            photoIds: ids.slice(offset, offset + DEVICE_MEDIA_CHECK_BATCH_MAX),
          },
          signal
        ),
      options.signal
    );
    if (!membership.available) throw new Error('errors.deviceMediaSyncTargetAlbumUnavailable');
    for (const id of membership.photoIds) placed.add(id);
  }
  const missing = eligible.filter((record) => !placed.has(record.mediaId));
  if (missing.length) {
    if (!options.shouldContinue() || !(await options.canContinue())) throw new DeviceMediaUnavailable();
    await deviceMediaRequest(
      (signal) =>
        options.client.album.addPhotos(
          mapping.targetAlbumId,
          {
            photoIds: missing.map((record) => record.mediaId),
          },
          signal
        ),
      options.signal
    );
    options.onPlacementChanged?.();
  }
  if (eligible.length) {
    await writeDeviceMediaPlacements(
      options.profile.serverId,
      options.profile.accountId,
      eligible.map((record) => ({
        assetId: record.item.platformAssetId,
        placedAlbumIds: [mapping.targetAlbumId],
        placementMappingIds: [mapping.id],
      }))
    );
  }
  const eligibleByItem = new Set(eligible.map((record) => record.item.id));
  return records.map((record) =>
    record.status === 'on-server' && !record.mediaId
      ? { ...record.result, placement: 'not-in-target-album' as const }
      : eligibleByItem.has(record.item.id)
        ? {
            ...record.result,
            placement: 'placed' as const,
          }
        : record.result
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
    const pending = options.uploadBatch(items, scope, prepared, workers);
    readAhead();
    const resultsByItem = new Map((await pending).map((result) => [result.item.id, result]));
    if (!options.shouldContinue()) return;
    const results = items.map((item) => resultsByItem.get(item.id) ?? { ...failedResult(item), status: 'uncertain' });
    await progress.record(results);
    for (const result of results) {
      records.set(result.item.id, {
        item: result.item,
        status: result.status === 'uploaded' ? 'on-server' : 'failed',
        mediaId: result.mediaId,
        receiptId: result.receiptId,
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
    ).finally(hashes.length ? options.baseline?.time('check') : undefined);
    if (!active()) return;
    if (checked.size) options.onStatusesUpdated?.([...checked.values()].map((row) => row.assetId));
    const items: DeviceMediaItem[] = [];
    const outcomes: DeviceMediaSyncUploadResult[] = [];
    for (const { item, hash } of batch) {
      const row = checked.get(item.id);
      if (!hash || row?.status === 'local-only' || row?.status === 'partially-backed-up') {
        items.push(item);
        outcomes.push({ item, status: 'queued' });
      } else {
        const result = row
          ? outcomeFromCheckedStatus(item, row.status, row.mediaId ?? undefined, row.receiptId ?? undefined)
          : { ...failedResult(item), status: 'uncertain' };
        records.set(item.id, {
          item,
          status: row?.status ?? 'failed',
          mediaId: result.mediaId,
          receiptId: result.receiptId,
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
  const sourceIds = new Set(sourceAlbums?.albums.map((album) => album.id));
  const seen = new Map<string, { version: string; record: SeenDeviceMedia }>();
  for (let index = options.startScopeIndex ?? 0; index < scopes.length; index += 1) {
    if (!options.shouldContinue()) return { summary: progress.summary, completed: false, waiting: false };
    if (!(await options.canContinue())) return { summary: progress.summary, completed: false, waiting: true };
    const scope = scopes[index];
    const mapping = scope.mapping;
    await options.onScopeStart?.(scope, index, scopes.length);
    progress.activity('scanning');

    if (
      mapping &&
      (!sourceIds.has(mapping.sourceAlbumId) ||
        !(
          await deviceMediaRequest(
            (signal) => options.client.album.syncMembership(mapping.targetAlbumId, { photoIds: [] }, signal),
            options.signal
          )
        ).available)
    ) {
      const result = summarizeDeviceMediaSyncBatch(
        [
          {
            status: 'failed',
            error: sourceIds.has(mapping.sourceAlbumId)
              ? 'errors.deviceMediaSyncTargetAlbumUnavailable'
              : 'errors.deviceMediaSyncSourceUnavailable',
          },
        ],
        false
      );
      await progress.scope(scope.id, false, []);
      await options.onScopeComplete?.(scope, index, result);
      continue;
    }

    const scopeResults: DeviceMediaSyncUploadResult[] = [];
    let completeScope = true;
    let cursor: string | undefined;
    const discover = (cursor?: string) =>
      listDeviceMediaPage({
        scope: mapping ? { albumId: mapping.sourceAlbumId } : 'camera-roll',
        cursor,
        limit: DEVICE_MEDIA_CHECK_BATCH_MAX,
        resolveDetails: false,
      }).finally(options.baseline?.time('discovery'));
    let next: ReturnType<typeof discover> | undefined;
    do {
      if (!options.shouldContinue()) return { summary: progress.summary, completed: false, waiting: false };
      if (!(await options.canContinue())) return { summary: progress.summary, completed: false, waiting: true };
      if (cursor) progress.activity('scanning');
      const page = await (next ?? discover(cursor));
      next = undefined;
      if (!options.shouldContinue() || options.signal?.aborted) throw new DeviceMediaUnavailable();
      if (page.error) {
        completeScope = false;
        break;
      }
      if (
        !page.permission.granted ||
        page.permission.accessPrivileges === 'limited' ||
        (page.hasMore && !page.nextCursor)
      ) {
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
          duplicateRecords.push(existing.record);
        } else {
          uniqueItems.push(item);
        }
      }

      const routineStatuses = await loadRoutineDeviceMediaStatusCache(
        options.profile.serverId,
        options.profile.accountId,
        uniqueItems,
        Date.now(),
        options.installationId
      );
      const needsHash: DeviceMediaItem[] = [];
      const readyToUpload: DeviceMediaItem[] = [];
      const pageRecords = new Map<string, SeenDeviceMedia>();
      for (const item of uniqueItems) {
        const cached = routineStatuses.get(item.id);
        if (cached && (cached.status === 'on-server' || suppressedStatuses.has(cached.status))) {
          const result = outcomeFromCheckedStatus(
            item,
            cached.status,
            cached.mediaId ?? undefined,
            cached.receiptId ?? undefined
          );
          const record: SeenDeviceMedia = {
            item,
            status: cached.status,
            mediaId: cached.mediaId ?? undefined,
            receiptId: cached.receiptId ?? undefined,
            result,
          };
          pageRecords.set(item.id, record);
        } else if (
          cached &&
          hasComponentVersions(item) &&
          (cached.status === 'local-only' || cached.status === 'partially-backed-up')
        ) {
          readyToUpload.push(item);
        } else {
          needsHash.push(item);
        }
      }

      await progress.record(
        Array.from(pageRecords, ([id, record]) => ({ ...record.result, version: routineStatuses.get(id)?.version }))
      );
      await processPage(options, scope, progress, needsHash, readyToUpload, pageRecords, () => {
        if (page.nextCursor && !next) {
          next = discover(page.nextCursor);
          // Surface a read failure when consuming this page, even if upload pauses first.
          void next.catch(() => undefined);
        }
      });
      if (!options.shouldContinue() || options.signal?.aborted || !(await options.canContinue()))
        throw new DeviceMediaUnavailable();

      for (const [id, record] of pageRecords) {
        const cached = routineStatuses.get(id);
        const version =
          cached && (cached.status === 'on-server' || suppressedStatuses.has(cached.status))
            ? cached.version
            : getDeviceMediaStatusVersion(record.item);
        seen.set(deviceMediaObservation(options.installationId, record.item), {
          version,
          record:
            record.result.status === 'uploaded'
              ? { ...record, result: { ...record.result, result: 'deduplicated' } }
              : record,
        });
      }
      const currentRecords = [...pageRecords.values(), ...duplicateRecords];
      let pageOutcomes = currentRecords.map((record) => record.result);
      if (mapping) {
        progress.activity('placing');
        pageOutcomes = await ensureScopePlacements(options, mapping, currentRecords);
      }
      if (!options.shouldContinue()) return { summary: progress.summary, completed: false, waiting: false };
      scopeResults.push(...pageOutcomes);
      cursor = page.nextCursor ?? undefined;
    } while (cursor);

    const result = summarizeDeviceMediaSyncBatch(scopeResults, completeScope);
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
