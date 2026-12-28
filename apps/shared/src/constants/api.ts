import { isNonNegativeSafeInteger, isRecord } from './common';

export const CORE_PORT = 3100;
export const HOME_META_NAME = 'stowfinch-home';
export const PREVIEW_TRUNCATED_HEADER = 'X-Preview-Truncated';
export const API_PREFIX = 'api';
export const API_PREFIX_PATH = `/${API_PREFIX}`;
export const GUEST_API_PATH = `${API_PREFIX_PATH}/guest`;
export const resourcePath = (base: string, ...segments: string[]) =>
  base + '/' + segments.map(encodeURIComponent).join('/');
export const guestApiPath = (id: string) => resourcePath(GUEST_API_PATH, id);
export const ALBUM_PATH = '/gallery/album';
export const DEVICE_MEDIA_PATH = '/gallery/device-media';
export const FILE_TRANSFER_PATH = '/files/transfer';
export const GALLERY_TRANSFER_PATH = '/gallery/transfer';
export const FILE_DOWNLOAD_PATH = '/files/download';
export const PHOTO_PATH = '/gallery/photo';
export const mediaPath = (id: string, fileId?: string) =>
  fileId ? resourcePath(PHOTO_PATH, id, 'components', fileId) : resourcePath(PHOTO_PATH, id);
export const mediaFilePath = (id: string, fileId?: string) => mediaPath(id, fileId) + '/file';
export const mediaDerivativePath = (id: string, kind: 'thumbnail' | 'preview', revision?: number) =>
  mediaPath(id) + '/' + kind + (revision === undefined ? '' : '?v=' + revision);
export const SERVER_DISABLED_MESSAGE = 'api.serverDisabled';

// Stable wire identifiers and their locale keys. New messages use the same key for both.
export const apiMessageKeys = {
  'api.albumsCycle': 'api.album.cycle',
  'api.albumsErrorNotFound': 'api.album.notFound',
  'api.albumsShelfMismatch': 'api.album.shelf',
  'api.albumsParentErrorNotFound': 'api.album.noParent',
  'api.albumsPhotosMissing': 'api.photo.missing',
  'api.albumsSelfParent': 'api.album.selfParent',
  'api.authInvalidCredentials': 'api.auth.credentials',
  'api.authInvalidRefreshToken': 'api.auth.token',
  'api.authSessionNotFound': 'api.auth.noSession',
  'api.authUserAlreadyExists': 'api.auth.duplicate',
  'api.backupsAlreadyRunning': 'api.backup.running',
  'api.backupsDestinationLabelRequired': 'api.backup.target',
  'api.backupsDuplicatePair': 'api.backup.duplicate',
  'api.backupsErrorNotFound': 'api.backup.notFound',
  'api.backupsInvalidSchedule': 'api.backup.schedule',
  'api.backupsInvalidServerUrl': 'api.backup.url',
  'api.backupsManageUnauthorized': 'api.backup.denied',
  'api.backupsOutgoingTriggerOnly': 'api.backup.outgoing',
  'api.backup.syncFailed': 'api.backup.syncFailed',
  'api.backup.damaged': 'api.backup.damaged',
  'api.backup.changed': 'api.backup.changed',
  'api.backup.cleanupFailed': 'api.backup.cleanupFailed',
  'api.backup.unlinkFirst': 'api.backup.unlinkFirst',
  'api.backup.interrupted': 'api.backup.interrupted',
  'api.backup.peer': 'api.backup.peer',
  'api.backup.pending': 'api.backup.pending',
  'api.backup.https': 'api.backup.https',
  'api.backup.timeout': 'api.backup.timeout',
  'api.backup.invalidRetention': 'api.backup.invalidRetention',
  'api.backupsSelectMediaType': 'api.backup.media',
  'api.backupsServerKeyRequired': 'api.backup.key',
  'api.backupsServersMustDiffer': 'api.backup.sameServer',
  'api.backupsSourceLabelRequired': 'api.backup.source',
  'api.commonConflict': 'api.conflict',
  'api.commonErrorBadRequest': 'api.badRequest',
  'api.commonErrorNotFound': 'api.notFound',
  'api.commonFieldMustBeBoolean': 'api.boolean',
  'api.commonForbidden': 'api.forbidden',
  'api.commonInternalServerError': 'api.internal',
  'api.commonTooManyRequests': 'api.rateLimit',
  'api.commonUnauthorized': 'api.unauthorized',
  'api.deviceMediaBackupAgainRequired': 'api.upload.confirm',
  'api.deviceMediaBackupUnverifiable': 'api.upload.unverified',
  'api.deviceMediaFileRequired': 'api.upload.noChunk',
  'api.deviceMediaInvalidManifest': 'api.upload.manifest',
  'api.deviceMediaInvalidUploadIdentity': 'api.upload.identity',
  'api.deviceMediaPurgedRestore': 'api.upload.purged',
  'api.deviceMediaUploadBusy': 'api.upload.busy',
  'api.deviceMediaUploadCanceled': 'api.upload.canceled',
  'api.deviceMediaUploadChecksum': 'api.upload.checksum',
  'api.deviceMediaUploadChunkLimit': 'api.upload.chunkSize',
  'api.deviceMediaUploadChunkRange': 'api.upload.offset',
  'api.deviceMediaUploadCollisionChanged': 'api.upload.collision',
  'api.deviceMediaUploadComponentNotFound': 'api.upload.noPart',
  'api.deviceMediaUploadExpired': 'api.upload.expired',
  'api.deviceMediaUploadIdentityChanged': 'api.upload.changed',
  'api.deviceMediaUploadIncomplete': 'api.upload.incomplete',
  'api.deviceMediaUploadLimit': 'api.upload.tooLarge',
  'api.deviceMediaUploadNotFound': 'api.upload.notFound',
  'api.deviceMediaUploadNotOpen': 'api.upload.closed',
  'api.filesCopySuccess': 'api.file.copied',
  'api.filesCreateFileSuccess': 'api.file.created',
  'api.filesCreateFolderSuccess': 'api.file.folderCreated',
  'api.filesFileErrorNotFound': 'api.file.notFound',
  'api.filesFileRequired': 'api.file.required',
  'api.filesInvalidPath': 'api.file.path',
  'api.filesMoveSuccess': 'api.file.moved',
  'api.filesRangeUnsatisfiable': 'api.file.range',
  'api.filesRemoveSuccess': 'api.file.removed',
  'api.file.sourceChanged': 'api.file.sourceChanged',
  'api.file.verificationFailed': 'api.file.verificationFailed',
  'api.filesUploadCannotReplaceFolder': 'api.file.isFolder',
  'api.filesUploadCollision': 'api.file.exists',
  'api.filesUploadSkipped': 'api.file.skipped',
  'api.filesUploadTooLarge': 'api.file.tooLarge',
  'api.galleryScanFailed': 'api.scan.failed',
  'api.galleryScanFileFailed': 'api.scan.file',
  'api.galleryScanShelfFailed': 'api.scan.shelf',
  'api.galleryScanInProgress': 'api.scan.running',
  'api.galleryScanOrganizeFailed': 'api.scan.organize',
  'api.shelvesAccessDenied': 'api.shelf.denied',
  'api.shelvesDuplicateId': 'api.shelf.duplicate',
  'api.shelvesErrorNotFound': 'api.shelf.notFound',
  'api.shelvesInviteErrorNotFound': 'api.shelf.noInvite',
  'api.shelvesMembersInvalid': 'api.shelf.members',
  'api.shelvesOwnerCannotLeave': 'api.shelf.ownerLeave',
  'api.shelvesPersonalMembersForbidden': 'api.shelf.personal',
  'api.notesContentRequired': 'api.note.empty',
  'api.notesErrorNotFound': 'api.note.notFound',
  'api.notesStaleUpdate': 'api.note.stale',
  'api.photosCaptureDate': 'api.photo.captureDate',
  'api.photosErrorNotFound': 'api.photo.notFound',
  'api.photosFileRequired': 'api.photo.required',
  'api.photosInvalidPath': 'api.photo.path',
  'api.photosPhotosMissing': 'api.photo.missing',
  'api.photo.cleanupPending': 'api.photo.cleanupPending',
  'api.photo.purgeChanged': 'api.photo.purgeChanged',
  'api.photosThumbnailErrorNotFound': 'api.photo.noPreview',
  'api.photo.transferConflict': 'api.photo.transferConflict',
  'api.photo.transferIncomplete': 'api.photo.transferIncomplete',
  'api.photosUploadCannotReplace': 'api.photo.noReplace',
  'api.photosUploadCollision': 'api.photo.exists',
  'api.serverDisabled': 'api.server.disabled',
  'api.settingsMaxUploadSizeInvalid': 'api.server.uploadLimit',
  'api.settingsMediaBusy': 'api.server.mediaBusy',
  'api.settingsPreviewMode': 'api.server.previewMode',
  'api.settingsServerNameRequired': 'api.server.name',
  'api.setupServerNameRequired': 'api.server.name',
  'api.share.changed': 'api.share.changed',
  'api.share.expiry': 'api.share.expiry',
  'api.share.password': 'api.share.password',
  'api.share.unavailable': 'api.share.unavailable',
  'api.usersAccessDenied': 'api.user.denied',
  'api.usersAccountStateChangeForbidden': 'api.user.selfState',
  'api.usersCurrentPasswordInvalid': 'api.user.password',
  'api.usersPasswordTooLong': 'password.rule.bytes',
  'api.usersPasswordWeak': 'password.weak',
  'api.usersErrorNotFound': 'api.user.notFound',
  'api.usersOwnerDeleteForbidden': 'api.user.ownerDelete',
  'api.usersOwnerRoleForbidden': 'api.user.ownerRole',
  'api.usersOwnerStateChangeForbidden': 'api.user.ownerState',
  'api.usersRoleChangeForbidden': 'api.user.role',
  'api.usersSelfCredentialsFlowRequired': 'api.user.credentials',
  'setup.required': 'api.setup.required',
  'setup.alreadyConfigured': 'api.setup.configured',
  'setup.originNotAllowed': 'api.setup.origin',
  'api.upload.canceled': 'api.upload.canceled',
  'api.upload.storageFull': 'api.upload.storageFull',
  'api.upload.tooLarge': 'api.upload.tooLarge',
  'api.upload.writeFailed': 'api.upload.writeFailed',
} as const;

export type ApiMessageKey = keyof typeof apiMessageKeys | (typeof apiMessageKeys)[keyof typeof apiMessageKeys];
export type ApiMessage = {
  message: ApiMessageKey;
  params?: { maxBytes: number };
};

export type ApiErrorResponse = ApiMessage & {
  statusCode: number;
  timestamp: string;
  path: string;
};

const knownKeys = new Set<string>([...Object.keys(apiMessageKeys), ...Object.values(apiMessageKeys)]);
const isApiMessageKey = (key: unknown): key is ApiMessageKey => typeof key === 'string' && knownKeys.has(key);

// Pick only the public parameters for this message at both HTTP boundaries.
export function readApiMessage(value: unknown): ApiMessage | undefined {
  const message = isRecord(value) ? value.message : value;
  if (!isApiMessageKey(message)) return;
  if (message !== 'api.filesUploadTooLarge' && message !== 'api.file.tooLarge') return { message };

  if (!isRecord(value) || !isRecord(value.params)) return;
  const { maxBytes } = value.params;
  if (isNonNegativeSafeInteger(maxBytes) && maxBytes > 0) return { message, params: { maxBytes } };
}
