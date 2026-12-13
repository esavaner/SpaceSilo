import {
  DEVICE_MEDIA_CHECK_BATCH_MAX,
  DEVICE_MEDIA_UPLOAD_CHUNK_MAX,
  deviceMediaObservationKey,
  type DeviceMediaAssetCheckRequest,
  type DeviceMediaPlacementStatus,
  type DeviceMediaResolvedStatus,
  type UploadConflict,
} from '@repo/shared/common';
import type { CoreApiClient } from '../api/core.client';
import type { DeviceMediaBaseline } from './device-media-baseline';
import {
  getDeviceMediaManifestRole,
  getDeviceMediaSourceId,
  hashDeviceMediaItem,
  hashDeviceMediaItems,
  listDeviceMediaAlbums,
  listDeviceMediaPage,
  type DeviceMediaItem,
  type DeviceMediaItemHashResult,
} from './device-media-library';
import { buildDeviceMediaUploadRequest, writeDeviceMediaChunk } from './device-media-upload';
import { writeDeviceMediaPlacements } from './device-media-store';
import {
  getDeviceMediaStatusVersion,
  isDeviceMediaStatusVersionCurrent,
  loadRoutineDeviceMediaStatusCache,
  saveDeviceMediaStatusCache,
} from '../utils/device-media-status-cache';
import {
  accumulateSyncRunSummary,
  createEmptySyncRunSummary,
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
  if (options.signal?.aborted) return 'cancel';
  return options.shouldContinue ? await options.shouldContinue() : 'continue';
};

export async function transferDeviceMediaItem(options: DeviceMediaTransferOptions): Promise<DeviceMediaTransferResult> {
  options.onState?.('hashing');
  const hashed =
    options.hashed ??
    (await hashDeviceMediaItem(options.item, {
      shouldContinue: options.signal ? () => !options.signal?.aborted : options.shouldContinueHash,
      baseline: options.baseline,
    }));
  if (!options.hashed) options.baseline?.hashed(hashed);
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
  const started = await options.client.gallery.startDeviceMediaUpload(request);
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
  if (!started.session) throw new Error('errors.deviceMediaUploadSingle');

  await options.onSession?.(started.session.id);
  options.onState?.('uploading');
  const total = request.components.reduce((sum, component) => sum + component.size, 0);
  let transferred = started.session.components.reduce((sum, component) => sum + component.bytesReceived, 0);
  for (const serverComponent of started.session.components) {
    const localComponent = hashed.item.components[serverComponent.position];
    const expected = request.components[serverComponent.position];
    if (!localComponent || !expected) throw new Error('errors.deviceMediaUploadLocal');
    let offset = serverComponent.bytesReceived;
    while (offset < expected.size) {
      const control = await controlTransfer(options);
      if (control !== 'continue') {
        if (control === 'cancel') {
          await options.client.gallery
            .cancelDeviceMediaUpload(started.session.id)
            .catch((error) => console.warn('Failed to cancel device media upload session', error));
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
        const uploaded = await options.client.gallery.uploadDeviceMediaChunk(
          started.session.id,
          serverComponent.id,
          offset,
          chunk.file,
          {
            signal: options.signal,
            onProgress: ({ loaded, total: uploadTotal }) => {
              options.baseline?.progress(loaded);
              if (!uploadTotal) return;
              const partial = Math.min(length, Math.max(0, (loaded / uploadTotal) * length));
              options.onProgress?.(Math.round(((transferred + partial) / total) * 100));
            },
          }
        );
        transferred += Math.max(0, uploaded.bytesReceived - offset);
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
      await options.client.gallery
        .cancelDeviceMediaUpload(started.session.id)
        .catch((error) => console.warn('Failed to cancel device media upload session', error));
    }
    return { outcome: finalControl === 'cancel' ? 'canceled' : 'suspended', hashed };
  }

  let finalized = await options.client.gallery.finalizeDeviceMediaUpload(started.session.id, {});
  let collisionAction: 'rename' | 'skip' | undefined;
  while (finalized.outcome === 'collision' && finalized.collision) {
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
      await options.client.gallery
        .cancelDeviceMediaUpload(started.session.id)
        .catch((error) => console.warn('Failed to cancel device media upload session', error));
      return { outcome: 'canceled', hashed };
    }
    finalized = await options.client.gallery.finalizeDeviceMediaUpload(started.session.id, {
      conflict: action,
      collisionVersion: finalized.collision.version,
    });
    collisionAction = action === 'replace' ? undefined : action;
  }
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
  initialSummary?: SyncRunSummary;
  shouldContinue: () => boolean;
  shouldContinueHash?: () => boolean;
  canContinue: () => Promise<boolean>;
  uploadBatch: (items: DeviceMediaItem[], scope: DeviceMediaSyncScope) => Promise<DeviceMediaSyncUploadResult[]>;
  onScopeStart?: (scope: DeviceMediaSyncScope, index: number, total: number) => Promise<void> | void;
  onScopeComplete?: (
    scope: DeviceMediaSyncScope,
    index: number,
    result: DeviceMediaSyncBatchResult
  ) => Promise<void> | void;
  onStatusesUpdated?: (count: number) => Promise<void> | void;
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

const toCheckAsset = (hashed: DeviceMediaItemHashResult): DeviceMediaAssetCheckRequest | null => {
  const components = hashed.componentResults.flatMap(({ componentId, result }) => {
    const component = hashed.item.components.find((candidate) => candidate.identity === componentId);
    return component && result.sha256 ? [{ role: getDeviceMediaManifestRole(component), sha256: result.sha256 }] : [];
  });
  return components.length === hashed.item.components.length
    ? {
        sourceId: getDeviceMediaSourceId(hashed.item),
        assetId: hashed.item.platformAssetId,
        components,
      }
    : null;
};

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
  return failedResult(item);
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
    const membership = await options.client.album.syncMembership(mapping.targetAlbumId, {
      photoIds: ids.slice(offset, offset + DEVICE_MEDIA_CHECK_BATCH_MAX),
    });
    if (!membership.available) throw new Error('errors.deviceMediaSyncTargetAlbumUnavailable');
    for (const id of membership.photoIds) placed.add(id);
  }
  const missing = eligible.filter((record) => !placed.has(record.mediaId));
  if (missing.length) {
    await options.client.album.addPhotos(mapping.targetAlbumId, {
      photoIds: missing.map((record) => record.mediaId),
    });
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
    await options.onStatusesUpdated?.(eligible.length);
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

async function checkRunnerBatch(options: DeviceMediaSyncRunnerOptions, hashedItems: DeviceMediaItemHashResult[]) {
  const checks: Array<{
    localId: string;
    item: DeviceMediaItem;
    asset: DeviceMediaAssetCheckRequest;
  }> = [];
  const checked = new Map<string, DeviceMediaResolvedStatus>();
  const outcomes = new Map<string, DeviceMediaSyncUploadResult>();
  for (const hashed of hashedItems) {
    if (!hashed.complete) {
      outcomes.set(hashed.itemId, failedResult(hashed.item));
      continue;
    }
    const asset = toCheckAsset(hashed);
    if (!asset) {
      outcomes.set(hashed.itemId, failedResult(hashed.item));
      continue;
    }
    checks.push({ localId: hashed.itemId, item: hashed.item, asset });
  }

  for (let offset = 0; offset < checks.length; offset += DEVICE_MEDIA_CHECK_BATCH_MAX) {
    const batch = checks.slice(offset, offset + DEVICE_MEDIA_CHECK_BATCH_MAX);
    const response = await options.client.gallery.checkDeviceMedia({
      installationId: options.installationId,
      assets: batch.map(({ asset }) => asset),
    });
    const results = new Map(response.results.map((result) => [deviceMediaObservationKey(result), result]));
    await saveDeviceMediaStatusCache(
      options.profile.serverId,
      options.profile.accountId,
      batch.flatMap(({ item, asset }) => {
        const result = results.get(deviceMediaObservationKey(asset));
        return result
          ? [
              {
                item,
                status: result.status,
                mediaId: result.mediaId,
                receiptId: result.receiptId,
              },
            ]
          : [];
      })
    );
    await options.onStatusesUpdated?.(batch.length);
    for (const { localId, item, asset } of batch) {
      const result = results.get(deviceMediaObservationKey(asset));
      if (!result) {
        outcomes.set(localId, failedResult(item));
        continue;
      }
      outcomes.set(localId, outcomeFromCheckedStatus(item, result.status, result.mediaId, result.receiptId));
      checked.set(localId, result.status);
    }
  }
  return { outcomes, checked };
}

export async function runDeviceMediaSync(options: DeviceMediaSyncRunnerOptions): Promise<DeviceMediaSyncRunnerResult> {
  const scopes = getDeviceMediaSyncScopes(options.profile.mappings);
  const sourceAlbums = options.profile.mappings.length ? await listDeviceMediaAlbums() : null;
  const sourceIds = new Set(sourceAlbums?.albums.map((album) => album.id));
  const seen = new Map<string, { version: string; record: SeenDeviceMedia }>();
  let summary = options.initialSummary ?? createEmptySyncRunSummary();

  for (let index = options.startScopeIndex ?? 0; index < scopes.length; index += 1) {
    if (!options.shouldContinue()) return { summary, completed: false, waiting: false };
    if (!(await options.canContinue())) return { summary, completed: false, waiting: true };
    const scope = scopes[index];
    const mapping = scope.mapping;
    await options.onScopeStart?.(scope, index, scopes.length);

    if (
      mapping &&
      (!sourceIds.has(mapping.sourceAlbumId) ||
        !(await options.client.album.syncMembership(mapping.targetAlbumId, { photoIds: [] })).available)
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
      summary = accumulateSyncRunSummary(summary, result.summary);
      await options.onScopeComplete?.(scope, index, result);
      continue;
    }

    const scopeResults: DeviceMediaSyncUploadResult[] = [];
    let completeScope = true;
    let cursor: string | undefined;
    do {
      if (!options.shouldContinue()) return { summary, completed: false, waiting: false };
      if (!(await options.canContinue())) return { summary, completed: false, waiting: true };
      const page = await listDeviceMediaPage({
        scope: mapping ? { albumId: mapping.sourceAlbumId } : 'camera-roll',
        cursor,
        limit: 100,
        resolveDetails: false,
      });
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
      options.baseline?.inspect(page.items.length);
      const duplicateRecords: SeenDeviceMedia[] = [];
      for (const item of page.items) {
        const existing = seen.get(item.platformAssetId);
        if (existing && (await isDeviceMediaStatusVersionCurrent(existing.version, item))) {
          duplicateRecords.push(existing.record);
        } else {
          uniqueItems.push(item);
        }
      }

      const routineStatuses = await loadRoutineDeviceMediaStatusCache(
        options.profile.serverId,
        options.profile.accountId,
        uniqueItems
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
        } else if (cached && (cached.status === 'local-only' || cached.status === 'partially-backed-up')) {
          readyToUpload.push(item);
        } else {
          needsHash.push(item);
        }
      }

      const hashed = await hashDeviceMediaItems(needsHash, {
        shouldContinue: options.shouldContinueHash ?? options.shouldContinue,
        baseline: options.baseline,
      });
      if (!options.shouldContinue()) return { summary, completed: false, waiting: false };
      if (options.baseline) hashed.forEach(options.baseline.hashed);
      const hashedByItem = new Map(hashed.map((result) => [result.itemId, result]));
      const toCheck: DeviceMediaItemHashResult[] = [];
      for (const item of needsHash) {
        const result = hashedByItem.get(item.id);
        if (!result || !result.complete) {
          const record = { item, status: 'failed' as const, result: failedResult(item) };
          pageRecords.set(item.id, record);
          continue;
        }
        toCheck.push(result);
      }

      const checked = await checkRunnerBatch(options, toCheck);
      if (!options.shouldContinue()) return { summary, completed: false, waiting: false };
      for (const hashedItem of toCheck) {
        const outcome = checked.outcomes.get(hashedItem.itemId) ?? failedResult(hashedItem.item);
        const status = checked.checked.get(hashedItem.itemId) as DeviceMediaResolvedStatus | undefined;
        if (status === 'local-only' || status === 'partially-backed-up') {
          readyToUpload.push(hashedItem.item);
        } else {
          const record: SeenDeviceMedia = {
            item: hashedItem.item,
            status: status ?? 'failed',
            mediaId: outcome.mediaId,
            receiptId: outcome.receiptId,
            result: outcome,
          };
          pageRecords.set(hashedItem.itemId, record);
        }
      }

      if (readyToUpload.length) {
        const uploadResults = await options.uploadBatch(readyToUpload, scope);
        if (!options.shouldContinue()) return { summary, completed: false, waiting: false };
        const resultsByItem = new Map(uploadResults.map((result) => [result.item.id, result]));
        for (const item of readyToUpload) {
          const result = resultsByItem.get(item.id) ?? failedResult(item);
          const completed = result.status === 'uploaded';
          const record: SeenDeviceMedia = {
            item,
            status: completed ? 'on-server' : result.status === 'suspended' ? undefined : 'failed',
            mediaId: result.mediaId,
            receiptId: result.receiptId,
            placement: result.placement,
            result,
          };
          pageRecords.set(item.id, record);
          if (result.status === 'suspended') return { summary, completed: false, waiting: true };
        }
      }

      for (const [id, record] of pageRecords) {
        const cached = routineStatuses.get(id);
        const version =
          cached && cached.status !== 'unknown' ? cached.version : getDeviceMediaStatusVersion(record.item);
        seen.set(record.item.platformAssetId, {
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
        pageOutcomes = await ensureScopePlacements(options, mapping, currentRecords);
      }
      scopeResults.push(...pageOutcomes);
      cursor = page.nextCursor ?? undefined;
    } while (cursor);

    const result = summarizeDeviceMediaSyncBatch(scopeResults, completeScope);
    summary = accumulateSyncRunSummary(summary, result.summary);
    await options.onScopeComplete?.(scope, index, result);
  }

  return { summary, completed: true, waiting: false };
}

export const isDeviceMediaVideo = (item: DeviceMediaItem) =>
  item.type === 'video' || item.components.some((component) => component.type === 'video');

export async function runDeviceMediaUploadBatch<T>(
  items: DeviceMediaItem[],
  upload: (item: DeviceMediaItem) => Promise<T>
) {
  const results = new Array<T>(items.length);
  const pending = items.map((item, index) => ({ item, index }));
  const active = new Map<number, Promise<void>>();
  while (pending.length || active.size) {
    while (active.size < 3) {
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
    if (active.size) await Promise.race(active.values());
  }
  return results;
}
