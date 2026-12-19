import type { DeviceMediaItem } from '../lib/device-media-library';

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

const inFlight = (status: DeviceMediaUploadStatus) =>
  ['hashing', 'checking', 'collision', 'uploading'].includes(status);

export const restoreDeviceMediaUploadQueue = <T extends { status: DeviceMediaUploadStatus }>(items: T[]) =>
  items.map((item) => (inFlight(item.status) ? { ...item, status: 'queued' as const } : item));
