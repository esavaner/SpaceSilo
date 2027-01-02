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

type QueryValue = string | number | boolean | null | undefined;
export function buildQuery<K extends string>(path: string, query?: Partial<Record<K, QueryValue | QueryValue[]>>) {
  if (!query) return path;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    for (const item of Array.isArray(value) ? value : [value]) {
      if (item != null) params.append(key, String(item));
    }
  }
  const suffix = params.toString();
  return suffix ? path + (path.includes('?') ? '&' : '?') + suffix : path;
}

// Older wire identifiers remain valid alongside their locale keys.
const aliases = {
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
  'api.photosThumbnailErrorNotFound': 'api.photo.noPreview',
  'api.photosUploadCannotReplace': 'api.photo.noReplace',
  'api.photosUploadCollision': 'api.photo.exists',
  'api.serverDisabled': 'api.server.disabled',
  'api.settingsMaxUploadSizeInvalid': 'api.server.uploadLimit',
  'api.settingsMediaBusy': 'api.server.mediaBusy',
  'api.settingsPreviewMode': 'api.server.previewMode',
  'api.settingsServerNameRequired': 'api.server.name',
  'api.setupServerNameRequired': 'api.server.name',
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
} as const;

// New messages use the locale key directly.
const localeKeys = [
  ...Object.values(aliases),
  'api.backup.syncFailed',
  'api.backup.driveNotConfigured',
  'api.backup.driveMissing',
  'api.backup.driveNotEmpty',
  'api.backup.driveInvalid',
  'api.backup.driveReadOnly',
  'api.backup.driveRecovery',
  'api.backup.freshRequired',
  'api.backup.recovering',
  'api.backup.importFailed',
  'api.backup.indexFailed',
  'api.backup.albumsFailed',
  'api.backup.alreadyPublished',
  'api.backup.memberMissing',
  'api.backup.memberAmbiguous',
  'api.backup.memberUnsupported',
  'api.backup.syncReview',
  'api.backup.importCollision',
  'api.backup.approvalExpired',
  'api.backup.captureChanged',
  'api.backup.entireLibrary',
  'api.backup.damaged',
  'api.backup.changed',
  'api.backup.pinned',
  'api.backup.held',
  'api.backup.frozen',
  'api.backup.lastComplete',
  'api.backup.cleanupFailed',
  'api.backup.unlinkFirst',
  'api.backup.interrupted',
  'api.backup.lowSpace',
  'api.backup.allowance',
  'api.backup.accounting',
  'api.backup.overcommitted',
  'api.backup.spaceUnavailable',
  'api.backup.peer',
  'api.backup.pending',
  'api.backup.https',
  'api.backup.timeout',
  'api.backup.invalidRetention',
  'api.file.sourceChanged',
  'api.file.verificationFailed',
  'api.photo.cleanupPending',
  'api.photo.purgeChanged',
  'api.photo.transferConflict',
  'api.photo.transferIncomplete',
  'api.share.changed',
  'api.share.expiry',
  'api.share.password',
  'api.share.unavailable',
  'api.upload.storageFull',
  'api.upload.writeFailed',
] as const;

export type ApiMessageKey = keyof typeof aliases | (typeof localeKeys)[number];
export const apiMessageKeys = {
  ...Object.fromEntries(localeKeys.map((key) => [key, key])),
  ...aliases,
} as Readonly<Record<ApiMessageKey, string>>;

export type ApiMessage = {
  message: ApiMessageKey;
  params?: { maxBytes: number };
};

export type ApiErrorResponse = ApiMessage & {
  statusCode: number;
  timestamp: string;
  path: string;
};

const isApiMessageKey = (key: unknown): key is ApiMessageKey =>
  typeof key === 'string' && Object.hasOwn(apiMessageKeys, key);

// Pick only the public parameters for this message at both HTTP boundaries.
export function readApiMessage(value: unknown): ApiMessage | undefined {
  const message = isRecord(value) ? value.message : value;
  if (!isApiMessageKey(message)) return;
  if (apiMessageKeys[message] !== 'api.file.tooLarge') return { message };

  if (!isRecord(value) || !isRecord(value.params)) return;
  const { maxBytes } = value.params;
  if (isNonNegativeSafeInteger(maxBytes) && maxBytes > 0) return { message, params: { maxBytes } };
}
