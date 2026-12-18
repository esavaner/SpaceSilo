import {
  DEVICE_MEDIA_DIRECT_UPLOAD_MAX,
  DEVICE_MEDIA_UPLOAD_CHUNK_MAX,
  type DeviceMediaUploadStartRequest,
} from '@repo/shared/common';
import { Directory, File, FileMode, Paths } from 'expo-file-system';
import {
  getDeviceMediaManifestRole,
  getDeviceMediaSourceId,
  type DeviceMediaItem,
  type DeviceMediaItemHashResult,
} from './device-media-library';

export const buildDeviceMediaUploadRequest = (
  item: DeviceMediaItem,
  hashed: DeviceMediaItemHashResult,
  options: Pick<
    DeviceMediaUploadStartRequest,
    'clientUploadId' | 'installationId' | 'albumId' | 'allowDeletionOverride'
  >
): DeviceMediaUploadStartRequest | null => {
  if (
    !hashed.complete ||
    item.unsupported ||
    !item.components.length ||
    hashed.componentResults.length !== item.components.length
  )
    return null;
  const components: DeviceMediaUploadStartRequest['components'] = [];
  for (const [index, source] of item.components.entries()) {
    const { componentId, result } = hashed.componentResults[index];
    if (componentId !== source.identity || !source.filename || !result.sha256 || !result.size) return null;
    components.push({
      role: getDeviceMediaManifestRole(source),
      sha256: result.sha256,
      filename: source.filename,
      size: result.size,
      modifiedAt: source.modificationTime ? new Date(source.modificationTime) : undefined,
    });
  }
  return {
    ...options,
    sourceId: getDeviceMediaSourceId(item),
    assetId: item.platformAssetId,
    components,
    capturedAt: item.creationTime !== null ? new Date(item.creationTime) : undefined,
  };
};

export const writeDeviceMediaChunk = (
  component: DeviceMediaItem['components'][number],
  offset: number,
  remaining: number,
  directoryName: string,
  uploadId: string,
  errorMessage: string,
  allowDirect = true
) => {
  if (!component.uri) throw new Error(errorMessage);
  const localFile = component.uri.startsWith('file://');
  const direct =
    allowDirect &&
    component.type === 'photo' &&
    remaining <= DEVICE_MEDIA_DIRECT_UPLOAD_MAX &&
    (localFile || (component.platform === 'android' && component.uri.startsWith('content://')));
  if (
    offset === 0 &&
    remaining === component.size &&
    (direct || (localFile && remaining <= DEVICE_MEDIA_UPLOAD_CHUNK_MAX))
  ) {
    return { file: new File(component.uri), temporary: false, length: remaining, direct };
  }
  const length = Math.min(DEVICE_MEDIA_UPLOAD_CHUNK_MAX, remaining);
  const directory = new Directory(Paths.cache, 'SpaceSilo', directoryName);
  const identity = component.identity.replace(/[^a-z0-9_-]/gi, '_');
  const file = new File(directory, `${uploadId}-${identity}.chunk`);
  const handle = new File(component.uri).open(FileMode.ReadOnly);
  try {
    directory.create({ intermediates: true, idempotent: true });
    handle.offset = offset;
    const bytes = handle.readBytesSync(length);
    if (bytes.byteLength !== length) throw new Error(errorMessage);
    file.writeSync(bytes);
    return { file, temporary: true, length, direct: false };
  } finally {
    handle.close();
  }
};
