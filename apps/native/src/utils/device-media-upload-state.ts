import type { DeviceMediaItem } from '../lib/device-media-library';
import { isUploadFinished } from './upload-summary';

export const isDeviceMediaVideo = (item: DeviceMediaItem) =>
  item.type === 'video' || item.components.some((component) => component.type === 'video');

export const deviceMediaUploadComponents = (item: DeviceMediaItem) =>
  item.components.map((c) => [c.identity, c.role, c.filename, c.modificationTime, c.size, c.changeVersion]);

export type DeviceMediaUploadStatus =
  | 'queued'
  | 'hashing'
  | 'checking'
  | 'uploading'
  | 'collision'
  | 'uploaded'
  | 'skipped'
  | 'failed'
  | 'canceled'
  | 'suspended';

export const isDeviceMediaUploadTerminal = (status: DeviceMediaUploadStatus) =>
  status === 'uploaded' || status === 'skipped' || status === 'canceled';

export function restoreDeviceMediaUploadQueue<T extends { status: DeviceMediaUploadStatus; automatic?: unknown }>(
  items: T[]
) {
  return items.map((item) => {
    let { status } = item;
    if (!isUploadFinished(status) && status !== 'suspended') status = item.automatic ? 'suspended' : 'queued';
    return { ...item, status, progress: status === 'uploaded' || status === 'skipped' ? 100 : 0 };
  });
}
