import { ApiClient, ApiError, ClientStatus, parseApiResponse, type UploadRequestOptions } from './_client';
import {
  ALBUM_PATH,
  buildQuery,
  DEVICE_MEDIA_PATH,
  FILE_TRANSFER_PATH,
  GALLERY_TRANSFER_PATH,
  FILE_DOWNLOAD_PATH,
  DEFAULT_MIME_TYPE,
  mediaDerivativePath,
  mediaFilePath,
  mediaPath,
  resourcePath,
  PHOTO_PATH,
} from '@repo/shared/common';
import type * as Api from '@repo/shared/common';
import { File as ExpoFile, UploadType } from 'expo-file-system';
import { Platform } from 'react-native';

const uploadPath = `${DEVICE_MEDIA_PATH}/upload`;

export type FileUploadSource = globalThis.File | ExpoFile;

export function withWebLock<T>(key: string | undefined, action: () => Promise<T>): Promise<T> {
  return key && typeof navigator !== 'undefined' && navigator.locks ? navigator.locks.request(key, action) : action();
}

export const withSessionLock = <T>(key: string | undefined, action: () => Promise<T>) =>
  withWebLock(key && `stowfinch-session:${key}`, action);

function getDownloadFetch() {
  if (Platform.OS === 'web') return fetch;
  // Expo streams bytes on native. Avoid Metro's async development-bundle loader.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return (require('expo/fetch') as typeof import('expo/fetch')).fetch;
}

export class CoreApiClient extends ApiClient {
  private reconnectPromise?: Promise<boolean>;
  private unsavedRefreshToken = false;
  public serverName = '';

  private async syncRefreshToken() {
    if (this.unsavedRefreshToken) {
      await this.callbacks.saveRefreshToken(this.refreshToken);
      this.unsavedRefreshToken = false;
      return;
    }
    if (this.callbacks.loadRefreshToken) this.refreshToken = await this.callbacks.loadRefreshToken();
  }

  private authPost(path: string, body: Api.LoginRequest | Api.RefreshRequest) {
    return this.rawRequest<Api.AuthResponse>(path, { method: 'POST', body: JSON.stringify(body) }, 'auth');
  }

  public login({ email, password }: Api.LoginRequest) {
    return this.adoptAuthResponse(this.authPost('/auth/login', { email, password }));
  }

  private async saveCredentials(result: Api.AuthResponse, errorMessage: string) {
    if (
      !result ||
      typeof result.accessToken !== 'string' ||
      !result.accessToken ||
      typeof result.refreshToken !== 'string' ||
      !result.refreshToken ||
      typeof result.user?.id !== 'string' ||
      !result.user.id ||
      typeof result.user.email !== 'string' ||
      typeof result.user.role !== 'string'
    ) {
      throw new Error(errorMessage);
    }
    this.accessToken = result.accessToken;
    this.refreshToken = result.refreshToken;
    this.account = result.user;
    // Persist the rotated token before any other operation that could fail.
    this.unsavedRefreshToken = true;
    await this.syncRefreshToken();
    return result;
  }

  private async connected({ server, user }: Api.AuthResponse) {
    await this.applyServerState(server);
    this.loginError = undefined;
    this.setStatus(ClientStatus.LOGGED_IN);
    return user;
  }

  public async adoptAuthResponse(result: Api.AuthResponse | Promise<Api.AuthResponse>) {
    try {
      const session = await this.saveCredentials(await result, 'Invalid auth response');
      return await this.connected(session);
    } catch (error) {
      this.loginError = error instanceof Error ? error : new Error('Login failed');
      this.setStatus(ClientStatus.ERROR);
      throw this.loginError;
    }
  }

  public override async reconnect() {
    if (!this.reconnectPromise) {
      this.reconnectPromise = withSessionLock(this.callbacks.getRefreshLockKey?.(), async () => {
        try {
          await this.syncRefreshToken();
          if (!this.refreshToken) {
            await super.logout();
            return false;
          }
          await this.connected(await this.refreshTokens(this.refreshToken));
          return true;
        } catch (error) {
          this.loginError = error instanceof Error ? error : new Error('Refresh failed');
          if (error instanceof ApiError && error.status === 401) {
            await super.logout();
          } else {
            this.setStatus(ClientStatus.ERROR);
          }
          return false;
        }
      }).finally(() => {
        this.reconnectPromise = undefined;
      });
    }
    return this.reconnectPromise;
  }

  private async refreshTokens(refreshToken: string) {
    const refreshed = await this.authPost('/auth/refresh', { refreshToken });
    return this.saveCredentials(refreshed, 'Invalid refresh response');
  }

  public override async logout() {
    if (this.reconnectPromise) await this.reconnectPromise;
    await withSessionLock(this.callbacks.getRefreshLockKey?.(), async () => {
      const previousToken = this.refreshToken;
      if (!this.unsavedRefreshToken) await this.syncRefreshToken();
      if (this.refreshToken) {
        // A 401 means this token is already invalid. Other failures must leave the session retryable.
        const expired = (error: unknown) => {
          if (error instanceof ApiError && error.status === 401) return false;
          throw error;
        };
        const refresh = () => this.refreshToken && this.refreshTokens(this.refreshToken).catch(expired);
        const revoke = () => this.rawRequest<void>('/auth/logout', { method: 'POST' }).then(() => true, expired);
        const current = this.accessToken && previousToken === this.refreshToken;
        if (current || (await refresh())) {
          const revoked = await revoke();
          if (!revoked && (await refresh())) await revoke();
        }
      }
      await super.logout();
      this.unsavedRefreshToken = false;
    });
  }

  public readonly auth = {
    listSessions: () => this.get<Api.SessionResponse[]>('/auth/sessions'),
    revokeSession: (id: string) => this.send<void>('DELETE', resourcePath('/auth/sessions', id)),
  };

  public readonly serverState = {
    get: async () =>
      this.applyServerState(await this.rawRequest<Api.ServerStateResponse>('/server/state', { method: 'GET' })),
    update: async (dto: Api.UpdateServerStateRequest) =>
      this.applyServerState(await this.send<Api.ServerStateResponse>('PATCH', '/server/state', dto)),
  };

  private async applyServerState(state: Api.ServerStateResponse) {
    if (typeof state?.disabled !== 'boolean') throw new Error('Invalid server state response');
    const result = await this.applyServerName(state, 'Invalid server state response');
    this.setServerDisabled(state.disabled);
    return result;
  }

  public readonly settings = {
    get: async () => this.applyServerName(await this.get<Api.SettingsResponse>('/settings')),
    update: async (dto: Api.UpdateSettingsRequest) =>
      this.applyServerName(await this.send<Api.SettingsResponse>('PATCH', '/settings', dto)),
    mediaJob: () => this.get<Api.MediaJobResponse>('/settings/media/jobs'),
    hasPreviews: () => this.get<boolean>('/settings/media/has-previews'),
    startMediaJob: this.mutation<Api.StartMediaJobRequest, Api.MediaJobResponse>('/settings/media/jobs'),
  };

  private async applyServerName<T extends { serverName: string }>(response: T, error = 'Invalid settings response') {
    const serverName = typeof response?.serverName === 'string' && response.serverName.trim();
    if (!serverName) throw new Error(error);
    if (this.serverName !== serverName) {
      await this.callbacks.onServerNameChange?.(serverName);
      this.serverName = serverName;
    }
    return { ...response, serverName };
  }

  private uploadNative<T>(
    path: string,
    file: ExpoFile,
    parameters: Record<string, string>,
    options: UploadRequestOptions & { automatic?: boolean },
    fieldName: 'file' | 'chunk' | 'component'
  ) {
    return this.authenticatedRequest(async () => {
      const task = file.createUploadTask(this.buildApiUrl(path), {
        ...(fieldName === 'component'
          ? {
              uploadType: UploadType.BINARY_CONTENT,
              headers: { ...this.getAuthHeaders(), 'Content-Type': DEFAULT_MIME_TYPE },
            }
          : {
              uploadType: UploadType.MULTIPART,
              fieldName,
              headers: this.getAuthHeaders(),
              mimeType: (fieldName === 'file' && file.type) || DEFAULT_MIME_TYPE,
              parameters,
            }),
        onProgress: ({ bytesSent, totalBytes }) => options.onProgress?.({ loaded: bytesSent, total: totalBytes }),
        signal: options.signal,
        // A background session can replay automatic chunks after the account changes.
        sessionType: options.automatic ? 'foreground' : 'background',
      });
      try {
        const result = await task.uploadAsync();
        return parseApiResponse<T>(result.status, result.body);
      } finally {
        task.release();
      }
    });
  }

  private async uploadFile<T>(
    path: string,
    parameters: Record<string, string>,
    file: FileUploadSource,
    fileName: string,
    options: UploadRequestOptions
  ) {
    if (Platform.OS !== 'web' && file instanceof ExpoFile) {
      return this.uploadNative<T>(path, file, parameters, options, 'file');
    }
    if (!(file instanceof Blob)) throw new Error('Unsupported upload file');

    return this.authenticatedRequest(() => {
      const formData = new FormData();
      for (const [key, value] of Object.entries(parameters)) formData.append(key, value);
      formData.append('file', file, fileName);
      return this.rawFormDataRequest<T>(path, formData, options);
    });
  }

  private downloadResponse(
    path: string,
    selection?: Api.DownloadArchiveRequest | Api.ReadGalleryChunkRequest,
    signal?: AbortSignal
  ) {
    return this.authenticatedRequest(() =>
      this.rawRequest<Response>(
        path,
        selection ? { method: 'POST', signal, body: JSON.stringify(selection) } : {},
        'raw',
        getDownloadFetch()
      )
    );
  }

  private readTransferChunk(
    endpoint: string,
    dto: Api.ReadTransferChunkRequest | Api.ReadGalleryChunkRequest,
    signal: AbortSignal
  ) {
    return this.authenticatedRequest(async () => {
      const response = await this.rawRequest<Response>(
        endpoint,
        { method: 'POST', body: JSON.stringify(dto), signal },
        'raw'
      );
      return response.blob();
    });
  }

  public readonly fileTransfer = {
    start: this.mutation<Api.StartFileTransferRequest, Api.TransferSession>(`${FILE_TRANSFER_PATH}/start`),
    local: this.mutation<Api.LocalTransferRequest, { filePath: string }>(`${FILE_TRANSFER_PATH}/local`),
    snapshot: this.mutation<Api.TransferManifestRequest, Api.TransferSnapshot>(`${FILE_TRANSFER_PATH}/snapshot`),
    prepare: this.mutation<Api.PrepareTransferEntryRequest, { offset: number }>(`${FILE_TRANSFER_PATH}/prepare`),
    read: (dto: Api.ReadTransferChunkRequest, signal: AbortSignal) =>
      this.readTransferChunk(`${FILE_TRANSFER_PATH}/read`, dto, signal),
    write: (dto: Api.WriteTransferChunkRequest, body: Blob, signal: AbortSignal) =>
      this.authenticatedRequest(() =>
        this.rawRequest<{ offset: number }>(buildQuery(`${FILE_TRANSFER_PATH}/write`, dto), {
          method: 'POST',
          body,
          signal,
        })
      ),
    commit: this.mutation<Api.CommitTransferRequest, Api.TransferReceipt>(`${FILE_TRANSFER_PATH}/commit`),
    complete: this.mutation<Api.CompleteTransferRequest, { moved: boolean }>(`${FILE_TRANSFER_PATH}/complete`),
  };

  public readonly galleryTransfer = {
    start: this.mutation<Api.StartGalleryTransferRequest, Api.TransferSession>(`${GALLERY_TRANSFER_PATH}/start`),
    snapshot: this.mutation<Api.GallerySnapshotRequest, Api.GalleryTransferSnapshot>(
      `${GALLERY_TRANSFER_PATH}/snapshot`
    ),
    read: (dto: Api.ReadGalleryChunkRequest, signal: AbortSignal) =>
      this.readTransferChunk(`${GALLERY_TRANSFER_PATH}/read`, dto, signal),
    prepare: this.fileTransfer.prepare,
    write: this.fileTransfer.write,
    commit: this.mutation<Api.CommitGalleryTransferRequest, Api.GalleryTransferReceipt>(
      `${GALLERY_TRANSFER_PATH}/commit`
    ),
    complete: this.mutation<Api.CompleteTransferRequest, { moved: boolean }>(`${GALLERY_TRANSFER_PATH}/complete`),
  };

  public readonly files = {
    storage: () => this.get<Api.FileStorageResponse>('/files/storage'),
    refreshStorage: () => this.send<Api.FileStorageResponse>('POST', '/files/storage'),
    info: (dto: Api.FileLookupRequest) => this.get<Api.FileInfoResponse>(buildQuery('/files/info', dto)),
    findAll: this.mutation<Api.FindAllFilesRequest, Api.FileEntryResponse[]>('/files/all'),
    checkUpload: this.mutation<Api.CheckFileRequest, Api.FileUploadCheckResponse>('/files/upload-check'),
    search: (dto: Api.SearchFilesRequest, signal?: AbortSignal) =>
      this.get<Api.FileSearchResponse[]>(buildQuery('/files/search', dto), signal),
    createFile: (
      { newPath, name, shelfId, conflict }: Api.UploadFileRequest,
      file: FileUploadSource,
      options: UploadRequestOptions = {}
    ) =>
      this.uploadFile<Api.FileUploadResponse>(
        '/files',
        { newPath, name, shelfId, ...(conflict && { conflict }) },
        file,
        name,
        options
      ),
    createFolder: this.mutation<Api.CreateEntryRequest, Api.FileActionResponse>('/files/folder'),
    move: this.mutation<Api.MoveOrCopyFileRequest, Api.FileTransferResponse>('/files', 'PATCH'),
    copy: this.mutation<Api.MoveOrCopyFileRequest, Api.FileTransferResponse>('/files/copy'),
    remove: this.mutation<Api.FilePathRequest, Api.FileActionResponse>('/files', 'DELETE'),
    archive: (dto: Api.DownloadArchiveRequest, signal?: AbortSignal) =>
      this.downloadResponse('/files/archive', dto, signal),
    archiveOriginals: this.mutation<Api.ArchiveSelectionRequest, Api.GalleryArchiveEntry[]>('/files/archive/originals'),
    readArchiveChunk: (dto: Api.ReadGalleryChunkRequest, signal: AbortSignal) =>
      this.downloadResponse('/files/archive/read', dto, signal),
    downloadUrl: (dto: Api.FileLookupRequest, viewerToken?: string) =>
      this.buildApiUrl(buildQuery(FILE_DOWNLOAD_PATH, { ...dto, viewerToken })),
    // Web media elements need a scoped token. Native sends the session header.
    viewer: (dto: Api.FileLookupRequest, signal: AbortSignal) =>
      Platform.OS === 'web'
        ? this.send<Api.FileViewerResponse>('POST', '/files/viewer-token', dto, signal)
        : this.get<Api.FileViewerResponse>(buildQuery('/files', dto), signal),
    download: (dto: Api.FileLookupRequest) => this.downloadResponse(buildQuery(FILE_DOWNLOAD_PATH, dto)),
    downloadText: (dto: Api.FileLookupRequest) => this.getText(buildQuery(FILE_DOWNLOAD_PATH, dto)),
  };

  public readonly notifications = {
    list: (revision?: string) =>
      this.get<Api.NotificationFeedResponse | undefined>(buildQuery('/notifications', { revision })),
    setRead: this.mutation<Api.SetNotificationReadRequest, void>('/notifications', 'PATCH'),
    upload: this.mutation<Api.UploadNotificationRequest, void>('/notifications/upload'),
  };

  public readonly shares = {
    create: this.mutation<Api.CreateShareRequest, Api.ShareUrlResponse>('/shares'),
    list: () => this.get<Api.ShareLinkResponse[]>('/shares'),
    update: this.byId<Api.UpdateShareRequest, void>('PATCH', '/shares'),
    copy: (id: string) => this.send<Api.ShareUrlResponse>('POST', resourcePath('/shares', id, 'copy')),
    revoke: (id: string) => this.send<void>('DELETE', resourcePath('/shares', id)),
  };

  public readonly shelves = {
    create: this.mutation<Api.CreateShelfRequest, Api.ShelfResponse>('/shelves'),
    addMembers: this.byId<Api.AddShelfMembersRequest, Api.ShelfResponse>('PATCH', '/shelves', 'add_members'),
    removeMember: this.byId<Api.ShelfUserRequest, Api.ShelfResponse>('PATCH', '/shelves', 'remove_member'),
    update: this.byId<Api.UpdateShelfRequest, Api.ShelfResponse>('PATCH', '/shelves'),
    updateMember: this.byId<Api.ShelfMemberRequest, Api.ShelfResponse>('PATCH', '/shelves', 'update_member'),
    findInvites: () => this.get<Api.ShelfInviteResponse[]>('/shelves/invites'),
    respondToInvite: (id: string, action: 'accept' | 'decline') =>
      this.send<Api.ShelfInviteResponse>('POST', resourcePath('/shelves/invites', id, action)),
    leave: (id: string) => this.send<Api.ShelfResponse>('POST', resourcePath('/shelves', id, 'leave')),
    transferOwnership: this.byId<Api.ShelfUserRequest, Api.ShelfResponse>('POST', '/shelves', 'transfer_ownership'),
    findAll: () => this.get<Api.ShelfListResponse[]>('/shelves'),
    findOne: (id: string) => this.get<Api.ShelfResponse>(resourcePath('/shelves', id)),
    remove: (id: string) => this.send<Api.ShelfResponse>('DELETE', resourcePath('/shelves', id)),
  };

  public readonly trash = {
    retention: () => this.get<Api.TrashRetention>('/trash/retention'),
    updateRetention: this.mutation<Api.TrashRetention, Api.TrashRetention>('/trash/retention', 'PATCH'),
    page: this.mutation<Api.TrashPageRequest, Api.TrashPageResponse>('/trash/page'),
    change: this.mutation<Api.TrashActionRequest, Api.TrashActionResponse>('/trash', 'PATCH'),
  };

  public readonly notes = {
    storage: () => this.get<Api.NoteStorageResponse>('/notes/storage'),
    create: this.mutation<Api.CreateNoteRequest, Api.NoteResponse>('/notes'),
    findTrashed: (id: string) => this.get<Api.NoteResponse>(resourcePath('/notes', id, 'trash')),
    findAll: (dto: Api.FindNotesRequest) => this.get<Api.NoteResponse[]>(buildQuery('/notes', dto)),
    update: this.byId<Api.UpdateNoteRequest, Api.NoteResponse>('PATCH', '/notes'),
    remove: (id: string) => this.send<Api.NoteResponse>('DELETE', resourcePath('/notes', id)),
  };

  public readonly users = {
    findAll: () => this.get<Api.UserResponse[]>('/users'),
    create: this.mutation<Api.CreateUserRequest, Api.UserResponse>('/users'),
    getMe: () => this.get<Api.UserResponse>('/users/me'),
    updateMe: this.mutation<Api.UpdateProfileRequest, Api.UserResponse>('/users/me', 'PATCH'),
    changePassword: this.mutation<Api.ChangePasswordRequest, void>('/users/me/password'),
    findOne: (id: string) => this.get<Api.UserResponse>(resourcePath('/users', id)),
    update: this.byId<Api.UpdateUserRequest, Api.UserResponse>('PATCH', '/users'),
    remove: this.byId<Api.DeleteUserRequest, Api.UserResponse>('DELETE', '/users'),
    search: (query: string, signal?: AbortSignal) =>
      this.get<Api.UserSearchResponse[]>(resourcePath('/users/search', query), signal),
  };

  public readonly drive = {
    status: () => this.get<Api.DriveStatus>('/drive'),
    register: this.mutation<Api.DriveRequest, void>('/drive/register'),
    preview: () => this.send<Api.DrivePreview>('POST', '/drive/preview'),
    run: this.mutation<Api.DriveRequest, void>('/drive/run'),
    cleanupPreview: () => this.send<Api.DriveCleanup>('POST', '/drive/cleanup-preview'),
    cleanup: this.mutation<Api.DriveRequest, void>('/drive/cleanup'),
  };

  public readonly recovery = {
    driveDates: () => this.get<Api.RecoveryDate[]>('/recovery/drive/dates'),
    driveDetails: this.mutation<Api.RecoveryDetailsRequest, Api.RecoveryDetails>('/recovery/drive/details'),
    startDrive: this.mutation<Api.RecoverySelection, Api.RecoveryStatus>('/recovery/drive/start'),
    status: () => this.get<Api.RecoveryStatus>('/recovery'),
    dates: (id: string) => this.get<Api.RecoveryDate[]>(resourcePath('/recovery/dates', id)),
    details: this.mutation<Api.RecoveryDetailsRequest, Api.RecoveryDetails>('/recovery/details'),
    prepare: this.mutation<Api.PrepareRecoveryRequest, Api.RecoveryStatus>('/recovery/prepare'),
    approve: this.mutation<Api.ApproveRecoveryRequest, Api.StartRecoveryRequest>('/recovery/approve'),
    start: this.byId<Api.StartRecoveryRequest, Api.RecoveryStatus>('POST', '/recovery', 'start'),
    importLibrary: (id: string) => this.send<Api.RecoveryStatus>('POST', resourcePath('/recovery', id, 'import')),
    retry: (id: string) => this.send<Api.RecoveryStatus>('POST', resourcePath('/recovery', id, 'retry')),
    cancel: (id: string) => this.send<Api.RecoveryStatus>('POST', resourcePath('/recovery', id, 'cancel')),
  };

  public readonly backups = {
    findAll: () => this.get<Api.BackupResponse[]>('/backups'),
    updateReserve: this.mutation<Api.UpdateBackupReserveRequest, Api.BackupSpaceResponse>('/backups/space', 'PATCH'),
    previewSpace: this.mutation<Api.BackupSpacePreviewRequest, Api.BackupAllowance>('/backups/space/preview'),
    allowance: this.byId<Api.BackupAllowanceRequest, Api.BackupAllowanceRequest>('PATCH', '/backups', 'allowance'),
    recount: (id: string) => this.send('POST', resourcePath('/backups', id, 'recount')),
    createIncoming: this.mutation<Api.CreateIncomingBackupRequest, Api.BackupResponse>('/backups/incoming'),
    createOutgoing: this.mutation<Api.CreateBackupRequest, Api.BackupResponse>('/backups/outgoing'),
    update: this.byId<Api.UpdateBackupRequest, Api.BackupResponse>('PATCH', '/backups'),
    trigger: (id: string) => this.send<Api.BackupResponse>('POST', resourcePath('/backups', id, 'trigger')),
    stop: (id: string) => this.send<{ unlinked: true }>('POST', resourcePath('/backups', id, 'stop')),
    freeze: this.byId<Api.UpdateBackupFreezeRequest, { frozen: boolean }>('PATCH', '/backups', 'freeze'),
    remove: (id: string) => this.send<{ unlinked: true }>('DELETE', resourcePath('/backups', id)),
    previewHold: (id: string, holdDays: number) =>
      this.send<Api.BackupHoldPreview>('POST', resourcePath('/backups', id, 'hold', 'preview'), { holdDays }),
    updateHold: this.byId<Api.BackupHoldRequest, { holdDays: number }>('PATCH', '/backups', 'hold'),
    setSnapshotPin: (id: string, snapshot: string, dto: Api.UpdateBackupPinRequest) =>
      this.send<{ pinned: boolean }>('PATCH', resourcePath('/backups', id, 'snapshots', snapshot), dto),
    deleteSnapshot: (id: string, snapshot: string, dto: Api.DeleteBackupDataRequest) =>
      this.send<{ deleted: true }>('DELETE', resourcePath('/backups', id, 'snapshots', snapshot), dto),
    clearRetained: this.byId<Api.DeleteBackupDataRequest, { deleted: true }>('DELETE', '/backups', 'retained'),
    browse: this.byId<Api.BrowseBackupRequest, Api.BackupBrowseResponse>('POST', '/backups', 'browse'),
    restore: this.byId<Api.RestoreBackupRequest, Api.BackupRestoreResponse>('POST', '/backups', 'restore'),
  };

  public readonly gallery = {
    timeline: (dto: Api.FindGalleryImagesRequest, signal?: AbortSignal) =>
      this.get<Api.GalleryTimelineGroup[]>(buildQuery('/gallery/timeline', dto), signal),
    findAll: (dto?: Api.FindGalleryImagesRequest, signal?: AbortSignal) =>
      this.get<Api.GalleryImagePageResponse>(buildQuery('/gallery', dto), signal),
    getStats: () => this.get<Api.GalleryStatsResponse>('/gallery/stats'),
    scan: (dto?: Api.GalleryScanRequest) => this.send<Api.GalleryScanResponse>('POST', '/gallery/scan', dto),
    getScanStatus: () => this.get<Api.GalleryScanResponse>('/gallery/scan/status'),
    checkDeviceMedia: this.mutation<Api.DeviceMediaHashCheckRequest, Api.DeviceMediaHashCheckResponse>(
      `${DEVICE_MEDIA_PATH}/check`
    ),
    startDeviceMediaUpload: this.mutation<Api.DeviceMediaUploadStartRequest, Api.DeviceMediaUploadStartResponse>(
      uploadPath
    ),
    uploadDeviceMediaChunk: (
      sessionId: string,
      componentId: string,
      offset: number,
      file: ExpoFile,
      options: UploadRequestOptions & { automatic?: boolean; direct?: boolean } = {}
    ) =>
      this.uploadNative<Api.DeviceMediaUploadChunkResponse>(
        resourcePath(uploadPath, sessionId, options.direct ? 'components' : 'chunks', componentId),
        file,
        { offset: String(offset) },
        options,
        options.direct ? 'component' : 'chunk'
      ),
    finalizeDeviceMediaUpload: this.byId<Api.DeviceMediaUploadFinalizeRequest, Api.DeviceMediaUploadFinalizeResponse>(
      'POST',
      uploadPath,
      'finalize'
    ),
    cancelDeviceMediaUpload: (sessionId: string, signal?: AbortSignal) =>
      this.send<void>('DELETE', resourcePath(uploadPath, sessionId), undefined, signal),
  };

  public readonly album = {
    create: this.mutation<Api.CreateAlbumRequest, Api.AlbumResponse>(ALBUM_PATH),
    findAll: (dto?: Api.FindAlbumsRequest) => this.get<Api.AlbumSummary[]>(buildQuery(ALBUM_PATH, dto)),
    syncMembership: this.byId<Api.SyncAlbumMembershipRequest, Api.SyncAlbumMembershipResponse>(
      'POST',
      ALBUM_PATH,
      'sync-membership'
    ),
    search: (query: string, signal?: AbortSignal) =>
      this.get<Api.AlbumSearchResponse[]>(buildQuery(`${ALBUM_PATH}/search`, { query }), signal),
    addPhotos: this.byId<Api.PhotoSelectionRequest, Api.AlbumPlacementResponse>('POST', ALBUM_PATH, 'photos'),
    removePhotos: this.byId<Api.PhotoSelectionRequest, { count: number }>('DELETE', ALBUM_PATH, 'photos'),
    update: this.byId<Api.UpdateAlbumRequest, Api.AlbumResponse>('PATCH', ALBUM_PATH),
    remove: this.byId<Api.DeleteAlbumRequest, { id: string }>('DELETE', ALBUM_PATH),
  };

  public readonly photo = {
    thumbnailUrl: (id: string) => this.buildApiUrl(mediaDerivativePath(id, 'thumbnail')),
    info: (id: string, signal?: AbortSignal) => this.get<Api.MediaInfoResponse>(`${mediaPath(id)}/info`, signal),
    changeCaptureDate: this.mutation<Api.ChangeCaptureDateRequest, { count: number }>(
      `${PHOTO_PATH}/capture-date`,
      'PATCH'
    ),
    fileUrl: (id: string, viewerToken?: string, fileId?: string) =>
      this.buildApiUrl(buildQuery(mediaFilePath(id, fileId), { viewerToken })),
    previewUrl: (id: string, revision?: number, viewerToken?: string) =>
      this.buildApiUrl(buildQuery(mediaDerivativePath(id, 'preview', revision), { viewerToken })),
    viewerToken: (id: string, fileId?: string) =>
      this.send<Api.ViewerTokenResponse>('POST', `${mediaPath(id, fileId)}/viewer-token`),
    download: (id: string, fileId?: string) => this.downloadResponse(mediaFilePath(id, fileId)),
    downloadText: (id: string, fileId?: string) => this.getText(mediaFilePath(id, fileId)),
    uploadFile: (
      shelfId: string,
      file: FileUploadSource,
      fileName: string,
      options: UploadRequestOptions = {},
      conflict?: Api.UploadConflict
    ) =>
      this.uploadFile<Api.GalleryImageResponse>(
        PHOTO_PATH,
        { shelfId, ...(conflict && { conflict }), ...(fileName !== file.name && { name: fileName }) },
        file,
        fileName,
        options
      ),
    trashMany: this.mutation<Api.PhotoSelectionRequest, { count: number }>(`${PHOTO_PATH}/trash`, 'PATCH'),
  };
}
