import { apiMessageKeys } from '@repo/shared/common';

const messageKeys: Record<string, string> = {
  ...apiMessageKeys,
  // Sync history and uploads saved before the locale reorganization.
  'deviceMedia.sync.executionPaused': 'sync.paused',
  'deviceMedia.permission.denied': 'phone.permission.denied',
  'errors.deviceMediaCheck': 'phone.checkFailed',
  'errors.deviceMediaLoad': 'phone.loadFailed',
  'errors.deviceMediaPermission': 'phone.accessFailed',
  'errors.deviceMediaSyncFailed': 'sync.failed',
  'errors.deviceMediaSyncExcluded': 'sync.excluded',
  'errors.deviceMediaSyncPersist': 'sync.saveFailed',
  'errors.deviceMediaSyncSourceUnavailable': 'sync.sourceMissing',
  'errors.deviceMediaSyncTargetAlbumUnavailable': 'sync.albumMissing',
  'errors.deviceMediaSyncTargetUnavailable': 'sync.signIn',
  'errors.deviceMediaUploadLocal': 'phone.upload.missing',
  'errors.deviceMediaUploadPersist': 'phone.upload.saveFailed',
  'errors.deviceMediaUploadSingle': 'phone.upload.failed',
  'errors.deviceMediaUploadSuspended': 'phone.upload.suspended',
  'errors.deviceMediaUploadTarget': 'phone.upload.target',
};

export const messageKey = (message: string) => (Object.hasOwn(messageKeys, message) ? messageKeys[message] : message);
