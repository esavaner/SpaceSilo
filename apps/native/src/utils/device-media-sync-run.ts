import {
  accumulateSyncRunSummary,
  createEmptySyncRunSummary,
  resolveSyncMappingHealth,
  type DeviceMediaSyncMappingHealth,
  type DeviceMediaSyncProfile,
  type SyncRunSummary,
} from './device-media-sync-state';

export type DeviceMediaSyncBatchItem = {
  status: string;
  error?: string;
  placement?: 'not-requested' | 'placed' | 'not-in-target-album';
  collisionAction?: 'rename' | 'skip';
  result?: 'uploaded' | 'deduplicated' | 'excluded';
};

export type DeviceMediaSyncBatchResult = {
  summary: SyncRunSummary;
  health: DeviceMediaSyncMappingHealth;
  error: string | null;
  completeScope: boolean;
};

export const recordDeviceMediaSyncScope = (
  profile: DeviceMediaSyncProfile,
  mappingId: string,
  result: DeviceMediaSyncBatchResult
): DeviceMediaSyncProfile => ({
  ...profile,
  mappings: profile.mappings.map((mapping) =>
    mapping.id === mappingId
      ? {
          ...mapping,
          status: result.health,
          lastError: result.error,
          lastVerifiedAt: result.completeScope ? Date.now() : mapping.lastVerifiedAt,
        }
      : mapping
  ),
});

export const verifyDeviceMediaSyncPlacement = (
  item: DeviceMediaSyncBatchItem & { mediaId?: string },
  targetPhotoIds: ReadonlySet<string>,
  alreadyAcknowledged: boolean
) =>
  alreadyAcknowledged && item.placement === 'not-requested' && (!item.mediaId || !targetPhotoIds.has(item.mediaId))
    ? { ...item, placement: 'not-in-target-album' as const }
    : item;

export const summarizeDeviceMediaSyncBatch = (
  items: DeviceMediaSyncBatchItem[],
  completeScope: boolean
): DeviceMediaSyncBatchResult => {
  let summary = createEmptySyncRunSummary();
  let unresolvedPlacement = false;
  let incomplete = !completeScope;

  for (const item of items) {
    if (item.status === 'uncertain') {
      summary = accumulateSyncRunSummary(summary, { uncertain: 1, attention: 1 });
      incomplete = true;
    } else if (item.status === 'failed' || item.status === 'suspended') {
      summary = accumulateSyncRunSummary(summary, { failed: 1, attention: 1 });
      incomplete = true;
    } else if (item.status === 'canceled') {
      summary = accumulateSyncRunSummary(summary, { canceled: 1 });
      incomplete = true;
    } else if (item.status === 'skipped' && item.collisionAction === 'skip') {
      summary = accumulateSyncRunSummary(summary, { collisionsSkipped: 1, attention: 1 });
      incomplete = true;
    } else if (item.status === 'skipped' || item.result === 'excluded') {
      summary = accumulateSyncRunSummary(summary, { excluded: 1, attention: 1 });
      incomplete = true;
    } else if (item.status === 'uploaded') {
      summary = accumulateSyncRunSummary(summary, {
        ...(item.result === 'deduplicated' ? { deduplicated: 1 } : { uploaded: 1 }),
        ...(item.collisionAction === 'rename' ? { collisionsKept: 1 } : {}),
      });
    }

    if (item.placement === 'not-in-target-album') {
      unresolvedPlacement = true;
      summary.attention += 1;
    }
  }

  const health = resolveSyncMappingHealth({
    completeScope,
    requiredComponentsVerified: !incomplete,
    placementResolved: !unresolvedPlacement,
    incomplete,
    unresolvedPlacement,
  });
  const error = items.find((item) => item.error)?.error ?? null;
  return { summary, health, error, completeScope };
};
