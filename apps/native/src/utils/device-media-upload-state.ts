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

export const canRunDeviceMediaUpload = (status: DeviceMediaUploadStatus) => status === 'queued';

export const restoreDeviceMediaUploadQueue = <
  T extends { status: DeviceMediaUploadStatus; serverId: string; accountId: string },
>(
  items: T[]
) =>
  items.map((item) => ({
    ...item,
    status:
      item.status === 'hashing' ||
      item.status === 'checking' ||
      item.status === 'uploading' ||
      item.status === 'collision'
        ? ('queued' as const)
        : item.status,
  }));

export const cancelDeviceMediaUploadItem = <T extends { status: DeviceMediaUploadStatus; error?: string }>(
  item: T
): Omit<T, 'status' | 'error'> & { status: 'canceled'; error: undefined } => ({
  ...item,
  status: 'canceled',
  error: undefined,
});

export const getDeviceMediaUploadProgress = (items: Array<{ status: DeviceMediaUploadStatus; progress: number }>) => {
  const completed = items.filter((item) => item.status === 'uploaded' || item.status === 'skipped').length;
  return {
    completed,
    progress: items.length
      ? Math.round(items.reduce((sum, item) => sum + Math.max(0, Math.min(100, item.progress)), 0) / items.length)
      : 0,
  };
};
