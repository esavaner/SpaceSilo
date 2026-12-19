import type { DeviceMediaStatus } from '@repo/shared/common';
import type { DeviceMediaUploadStatus } from './device-media-upload-state';

export type DeviceMediaCapability = 'available' | 'expo-go' | 'unsupported';
export type DeviceMediaGalleryStatusTone = 'healthy' | 'stale' | 'local-only' | 'attention' | 'moved';
export type DeviceMediaGalleryBadgeStatus = Exclude<DeviceMediaStatus, 'unchecked' | 'checking'> | 'failed' | 'moved';

export const getDeviceMediaGalleryBadgeStatus = (
  status: DeviceMediaStatus | undefined,
  upload?: DeviceMediaUploadStatus
): DeviceMediaGalleryBadgeStatus | undefined => {
  if (status === 'on-server') return status;
  if (upload === 'failed' || upload === 'collision') return 'failed';
  return status === 'unchecked' || status === 'checking' ? undefined : status;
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

export const getDeviceMediaGalleryStatusTone = (
  status: DeviceMediaGalleryBadgeStatus
): DeviceMediaGalleryStatusTone => {
  if (status === 'on-server') return 'healthy';
  if (status === 'stale' || status === 'local-only' || status === 'moved') return status;
  return 'attention';
};
