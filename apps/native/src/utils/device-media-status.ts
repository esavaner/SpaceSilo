import type { DeviceMediaStatus } from '@repo/shared/common';
import type { DeviceMediaUploadStatus } from './device-media-upload-state';

export type DeviceMediaGalleryBadgeStatus = Exclude<DeviceMediaStatus, 'unchecked' | 'checking'> | 'failed' | 'moved';

export const getDeviceMediaGalleryBadgeStatus = (
  status: DeviceMediaStatus | undefined,
  upload?: DeviceMediaUploadStatus
): DeviceMediaGalleryBadgeStatus | undefined => {
  if (status === 'on-server') return status;
  if (upload === 'failed' || upload === 'collision') return 'failed';
  return status === 'unchecked' || status === 'checking' ? undefined : status;
};

export const resolveDeviceMediaCapability = (platform: string, appOwnership: string | null, isTv = false) => {
  if (isTv || (platform !== 'ios' && platform !== 'android')) return 'unsupported';
  return appOwnership === 'expo' ? 'expo-go' : 'available';
};
