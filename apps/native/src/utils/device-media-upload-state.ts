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

export const prioritizeDeviceMediaUploadQueue = <T extends { status: DeviceMediaUploadStatus }>(items: T[]) => {
  const priority = (status: DeviceMediaUploadStatus) => {
    if (['hashing', 'checking', 'collision', 'uploading'].includes(status)) return 0;
    if (status === 'failed') return 1;
    if (status === 'suspended') return 2;
    if (status === 'queued') return 3;
    return 4;
  };
  const buckets: T[][] = [[], [], [], [], []];
  for (const item of items) buckets[priority(item.status)].push(item);
  return buckets.flat();
};

export const partitionDeviceMediaUploadItems = <T extends object>(items: T[]) => {
  const isAutomatic = (item: T) => 'automatic' in item && Boolean(item.automatic);
  return {
    automatic: items.filter(isAutomatic),
    manual: items.filter((item) => !isAutomatic(item)),
  };
};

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
