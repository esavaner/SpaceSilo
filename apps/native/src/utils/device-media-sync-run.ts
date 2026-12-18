import type { DeviceMediaPlacementStatus } from '@repo/shared/common';
import type { DeviceMediaSyncProfile } from './device-media-sync-state';

export type DeviceMediaSyncBatchItem = {
  status: string;
  error?: string;
  placement?: DeviceMediaPlacementStatus;
  collisionAction?: 'rename' | 'skip';
  result?: 'uploaded' | 'deduplicated' | 'excluded';
};

export type DeviceMediaSyncBatchResult = {
  health: 'healthy' | 'attention';
  error: string | null;
};

export const recordDeviceMediaSyncScope = (
  profile: DeviceMediaSyncProfile,
  mappingId: string,
  result?: DeviceMediaSyncBatchResult
): DeviceMediaSyncProfile => ({
  ...profile,
  mappings: profile.mappings.map((mapping) =>
    mapping.id === mappingId
      ? {
          ...mapping,
          status: result?.health ?? 'pending',
          lastError: result?.error ?? null,
          lastVerifiedAt: result?.health === 'healthy' ? Date.now() : mapping.lastVerifiedAt,
        }
      : mapping
  ),
});

export const summarizeDeviceMediaSyncBatch = (
  items: DeviceMediaSyncBatchItem[],
  completeScope: boolean
): DeviceMediaSyncBatchResult => {
  const incomplete = items.some(
    (item) =>
      ['uncertain', 'unsupported', 'unavailable', 'failed', 'suspended', 'canceled', 'skipped'].includes(item.status) ||
      item.result === 'excluded' ||
      item.placement === 'not-in-target-album'
  );
  return {
    health: completeScope && !incomplete ? 'healthy' : 'attention',
    error: items.find((item) => item.error)?.error ?? null,
  };
};
