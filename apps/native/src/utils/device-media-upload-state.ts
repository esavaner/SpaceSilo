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

export const prioritizeDeviceMediaUploadQueue = <T extends { status: DeviceMediaUploadStatus }>(items: T[]) => {
  const priority = (status: DeviceMediaUploadStatus) => {
    if (inFlight(status)) return 0;
    if (status === 'failed') return 1;
    if (status === 'suspended') return 2;
    if (status === 'queued') return 3;
    return 4;
  };
  const buckets: T[][] = [[], [], [], [], []];
  for (const item of items) buckets[priority(item.status)].push(item);
  return buckets.flat();
};

export const restoreDeviceMediaUploadQueue = <T extends { status: DeviceMediaUploadStatus }>(items: T[]) =>
  items.map((item) => (inFlight(item.status) ? { ...item, status: 'queued' as const } : item));
