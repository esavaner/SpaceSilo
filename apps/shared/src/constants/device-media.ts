import { SUPPORTED_VIDEO_EXTENSIONS } from './gallery';
import { filenameExtension } from './mime';

export type DeviceMediaResolvedStatus =
  'local-only' | 'partially-backed-up' | 'on-server' | 'in-server-trash' | 'deleted-on-server' | 'unknown';

export type DeviceMediaStatus =
  'unchecked' | 'checking' | 'stale' | 'unavailable' | 'unsupported' | DeviceMediaResolvedStatus;

// Both states require explicit approval before a phone can back the item up again.
export const isDeletedOnServer = (status?: DeviceMediaResolvedStatus) =>
  status === 'in-server-trash' || status === 'deleted-on-server';
export const isDeviceMediaSettled = (status?: DeviceMediaResolvedStatus) =>
  status === 'on-server' || isDeletedOnServer(status);

export const deviceMediaObservationKey = ({ sourceId, assetId }: { sourceId: string; assetId: string }) =>
  `${sourceId}\0${assetId}`;

export const DEVICE_MEDIA_ROLE = /^[a-z0-9][a-z0-9_.:-]{0,63}$/;
export const DEVICE_MEDIA_FILENAME_MAX = 255;

export const DEVICE_MEDIA_CHECK_BATCH_MAX = 100;
export const DEVICE_MEDIA_COMPONENT_MAX = 16;
export const DEVICE_MEDIA_UPLOAD_CHUNK_MAX = 4 * 1024 * 1024;
// Full photos stream from the native file to disk. Multipart chunks stay memory-bounded.
export const DEVICE_MEDIA_DIRECT_UPLOAD_MAX = 20 * 1024 * 1024;
export const DEVICE_MEDIA_UPLOAD_SESSION_HOURS = 24;

export type DeviceMediaUploadSessionStatus = 'open' | 'collision' | 'committed' | 'skipped' | 'canceled';

export type DeviceMediaPlacementStatus = 'not-requested' | 'placed' | 'not-in-target-album';

// Scans infer paired videos by extension. Phone libraries also identify Live Photo pairs directly.
export function storedComponentRole(filename: string, main: boolean, pairedVideo?: boolean) {
  if (main) return 'main';
  const extension = filenameExtension(filename);
  if (pairedVideo ?? SUPPORTED_VIDEO_EXTENSIONS.has(extension)) return 'paired-video';
  return `sidecar:${extension.slice(1) || 'unknown'}`;
}

// Publication gives every component the same stem, so extensions must be unique.
export const componentExtensions = (components: readonly { filename: string }[]) =>
  new Set(components.map(({ filename }) => filenameExtension(filename)));
