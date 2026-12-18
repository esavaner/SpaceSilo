export type DeviceMediaResolvedStatus =
  'local-only' | 'partially-backed-up' | 'on-server' | 'in-server-trash' | 'deleted-on-server' | 'unknown';

export type DeviceMediaStatus =
  'unchecked' | 'checking' | 'stale' | 'unavailable' | 'unsupported' | DeviceMediaResolvedStatus;

export const deviceMediaObservationKey = ({ sourceId, assetId }: { sourceId: string; assetId: string }) =>
  `${sourceId}\0${assetId}`;

export const DEVICE_MEDIA_ROLE = /^[a-z0-9][a-z0-9_.:-]{0,63}$/;
export const DEVICE_MEDIA_FILENAME = /^(?!\.{1,2}$)[^/\\:\0]+$/;
export const DEVICE_MEDIA_FILENAME_MAX = 255;

export const DEVICE_MEDIA_CHECK_BATCH_MAX = 100;
export const DEVICE_MEDIA_COMPONENT_MAX = 16;
export const DEVICE_MEDIA_UPLOAD_CHUNK_MAX = 4 * 1024 * 1024;
// Full photos stream from the native file to disk. Multipart chunks stay memory-bounded.
export const DEVICE_MEDIA_DIRECT_UPLOAD_MAX = 20 * 1024 * 1024;
export const DEVICE_MEDIA_UPLOAD_SESSION_HOURS = 24;

export type DeviceMediaUploadSessionStatus = 'open' | 'collision' | 'committed' | 'skipped' | 'canceled' | 'expired';

export type DeviceMediaPlacementStatus = 'not-requested' | 'placed' | 'not-in-target-album';
