export const deviceMediaResolvedStatuses = [
  'local-only',
  'partially-backed-up',
  'on-server',
  'in-server-trash',
  'deleted-on-server',
  'unknown',
] as const;

export type DeviceMediaResolvedStatus = (typeof deviceMediaResolvedStatuses)[number];

export const deviceMediaStatuses = [
  'unchecked',
  'checking',
  'stale',
  'unavailable',
  ...deviceMediaResolvedStatuses,
] as const;

export type DeviceMediaStatus = (typeof deviceMediaStatuses)[number];

export const deviceMediaObservationKey = ({ sourceId, assetId }: { sourceId: string; assetId: string }) =>
  `${sourceId}\0${assetId}`;

export const DEVICE_MEDIA_CHECK_BATCH_MAX = 100;
export const DEVICE_MEDIA_COMPONENT_MAX = 16;
export const DEVICE_MEDIA_UPLOAD_CHUNK_MAX = 4 * 1024 * 1024;
export const DEVICE_MEDIA_UPLOAD_SESSION_HOURS = 24;

export const deviceMediaUploadSessionStatuses = [
  'open',
  'collision',
  'committed',
  'skipped',
  'canceled',
  'expired',
] as const;

export type DeviceMediaUploadSessionStatus = (typeof deviceMediaUploadSessionStatuses)[number];

export const deviceMediaPlacementStatuses = ['not-requested', 'placed', 'not-in-target-album'] as const;

export type DeviceMediaPlacementStatus = (typeof deviceMediaPlacementStatuses)[number];
