import type { DeviceMediaResolvedStatus, DeviceMediaStatus } from '@repo/shared/common';

export type DeviceMediaPermissionInput = {
  granted: boolean;
  canAskAgain: boolean;
  limited: boolean;
};

export type DeviceMediaPermissionMode = 'ready' | 'limited' | 'request' | 'settings';
export type DeviceMediaCapability = 'available' | 'expo-go' | 'unsupported';
export type DeviceMediaGalleryStatusTone = 'healthy' | 'pending' | 'disabled' | 'attention';

export const resolveDeviceMediaCapability = (
  platform: string,
  appOwnership: string | null,
  isTv = false
): DeviceMediaCapability => {
  if (isTv || (platform !== 'ios' && platform !== 'android')) {
    return 'unsupported';
  }
  return appOwnership === 'expo' ? 'expo-go' : 'available';
};

export const getDeviceMediaPermissionMode = (
  permission: DeviceMediaPermissionInput | null
): DeviceMediaPermissionMode => {
  if (!permission) return 'request';
  if (permission.granted) {
    return permission.limited ? 'limited' : 'ready';
  }
  return permission.canAskAgain ? 'request' : 'settings';
};

export const shouldAutoRequestDeviceMediaPermission = (permission: { granted: boolean; status: string } | null) =>
  Boolean(permission && !permission.granted && permission.status === 'undetermined');

export const shouldDisableDeviceMediaAfterPermission = (permission: { granted: boolean; status: string } | null) =>
  Boolean(permission && !permission.granted && permission.status !== 'undetermined');

export const getInitialDeviceMediaStatus = (complete: boolean): DeviceMediaStatus =>
  complete ? 'unchecked' : 'unknown';

export const shouldCheckDeviceMedia = (complete: boolean) => complete;

export const resolveDeviceMediaCheckStatus = (
  status: DeviceMediaResolvedStatus | undefined,
  complete = true
): DeviceMediaStatus => {
  if (!complete || !status) return 'unknown';
  return status;
};

export const getDeviceMediaGalleryStatusTone = (status: DeviceMediaStatus): DeviceMediaGalleryStatusTone => {
  if (status === 'on-server') return 'healthy';
  if (status === 'checking') return 'pending';
  if (status === 'unchecked') return 'disabled';
  return 'attention';
};
