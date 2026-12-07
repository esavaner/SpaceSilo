export const deviceMediaResolvedStatuses = [
  'local-only',
  'partially-backed-up',
  'on-server',
  'in-server-trash',
  'deleted-on-server',
  'unknown',
] as const;

export type DeviceMediaResolvedStatus = (typeof deviceMediaResolvedStatuses)[number];

export const deviceMediaStatuses = ['unchecked', 'checking', ...deviceMediaResolvedStatuses] as const;

export type DeviceMediaStatus = (typeof deviceMediaStatuses)[number];

export const DEVICE_MEDIA_CHECK_BATCH_MAX = 100;
export const DEVICE_MEDIA_COMPONENT_MAX = 16;
