import type { DeviceMediaResolvedStatus, DeviceMediaStatus } from '@repo/shared/common';
import type { DeviceMediaUploadStatus } from './device-media-upload-state';

export type DeviceMediaPermissionInput = {
  granted: boolean;
  canAskAgain: boolean;
  limited: boolean;
};

export type DeviceMediaPermissionMode = 'ready' | 'limited' | 'request' | 'settings';
export type DeviceMediaCapability = 'available' | 'expo-go' | 'unsupported';
export type DeviceMediaGalleryStatusTone =
  'healthy' | 'checking' | 'uploading' | 'unchecked' | 'stale' | 'local-only' | 'attention';
export type DeviceMediaGalleryBadgeStatus = DeviceMediaStatus | 'uploading' | 'failed';

export const getDeviceMediaUploadBadgeStatus = (status: DeviceMediaUploadStatus) => {
  switch (status) {
    case 'queued':
    case 'hashing':
    case 'checking':
    case 'uploading':
      return 'uploading';
    case 'failed':
    case 'collision':
      return 'failed';
    default:
      return undefined;
  }
};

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

export const resolveDeviceMediaCheckStatus = (
  status: DeviceMediaResolvedStatus | undefined,
  complete = true
): DeviceMediaStatus => {
  if (!complete || !status) return 'unknown';
  return status;
};

export const getDeviceMediaGalleryStatusTone = (
  status: DeviceMediaGalleryBadgeStatus
): DeviceMediaGalleryStatusTone => {
  if (status === 'on-server') return 'healthy';
  if (
    status === 'checking' ||
    status === 'uploading' ||
    status === 'unchecked' ||
    status === 'stale' ||
    status === 'local-only'
  )
    return status;
  return 'attention';
};
