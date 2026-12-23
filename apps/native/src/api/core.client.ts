import {
  ApiClient,
  ApiError,
  ClientStatus,
  buildQuery,
  createApiError,
  parseApiResponse,
  type ApiClientOptions,
  type UploadRequestOptions,
} from './_client';
import type * as Api from '@repo/shared/common';
import { File as ExpoFile, UploadType } from 'expo-file-system';
import { Platform } from 'react-native';

const endpoints = {
  login: '/auth/login',
  refresh: '/auth/refresh',
  logout: '/auth/logout',
  sessions: '/auth/sessions',
  users: '/users',
  backups: '/backups',
  groups: '/groups',
  shares: '/shares',
  notes: '/notes',
  notifications: '/notifications',
  files: '/files',
  gallery: '/gallery',
  album: '/gallery/album',
  photo: '/gallery/photo',
  settings: '/settings',
  serverState: '/server/state',
};

type Options = ApiClientOptions & {
  email?: string;
  password?: string;
  loadRefreshToken?: () => Promise<string | undefined>;
  getRefreshLockKey?: () => string | undefined;
  onServerNameChange?: (serverName: string) => void | Promise<void>;
};

export type FileUploadSource = globalThis.File | ExpoFile;

export function withSessionLock<T>(key: string | undefined, action: () => Promise<T>): Promise<T> {
  if (key && typeof navigator !== 'undefined' && navigator.locks) {
    return navigator.locks.request(`spacesilo-session:${key}`, action);
  }
  return action();
}

const mediaPath = (id: string, fileId?: string) =>
  `${endpoints.photo}/${encodeURIComponent(id)}${fileId ? `/components/${encodeURIComponent(fileId)}` : ''}`;

function getDownloadFetch() {
  if (Platform.OS === 'web') return fetch;
  // Expo streams bytes on native. Avoid Metro's async development-bundle loader.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return (require('expo/fetch') as typeof import('expo/fetch')).fetch;
}

export class CoreApiClient extends ApiClient {
  private readonly loadRefreshToken?: Options['loadRefreshToken'];
  private readonly getRefreshLockKey?: Options['getRefreshLockKey'];
  private readonly onServerNameChange?: Options['onServerNameChange'];
  private reconnectPromise?: Promise<boolean>;
  private unsavedRefreshToken = false;
  public serverName = '';

  constructor(options: Options) {
    super(options);
    this.loadRefreshToken = options.loadRefreshToken;
    this.getRefreshLockKey = options.getRefreshLockKey;
    this.onServerNameChange = options.onServerNameChange;
    const { email, password } = options;
    if (email && password) void this.startLogin(() => this.login(email, password));
  }

  private async syncRefreshToken() {
    if (this.unsavedRefreshToken) {
      await this.saveRefreshToken(this.refreshToken);
      this.unsavedRefreshToken = false;
      return;
    }
    if (this.loadRefreshToken) this.refreshToken = await this.loadRefreshToken();
  }

  private authPost<T>(path: string, body: unknown) {
    return this.rawRequest<T>(path, { method: 'POST', body: JSON.stringify(body) }, 'auth');
  }

  private async login(email: string, password: string) {
    await this.applyAuthResponse(await this.authPost<Api.AuthResponse>(endpoints.login, { email, password }));
  }

  private setSessionCredentials(result: Api.AuthResponse | null | undefined, errorMessage: string) {
    if (
      !result ||
      typeof result.accessToken !== 'string' ||
      !result.accessToken ||
      typeof result.refreshToken !== 'string' ||
      !result.refreshToken ||
      typeof result.user !== 'object' ||
      !result.user ||
      typeof result.user.id !== 'string' ||
      typeof result.user.email !== 'string' ||
      typeof result.user.role !== 'string'
    ) {
      throw new Error(errorMessage);
    }
    this.accessToken = result.accessToken;
    this.refreshToken = result.refreshToken;
    this.account = result.user;
    if (result.user.role !== 'owner') this.setServerDisabled(false);
    return result.refreshToken;
  }

  private async applyAuthResponse(result: Api.AuthResponse) {
    const refreshToken = this.setSessionCredentials(result, 'Invalid auth response');
    await this.saveRefreshToken(refreshToken);
    await this.serverState.get();
  }

  public adoptAuthResponse(result: Api.AuthResponse) {
    return this.startLogin(() => this.applyAuthResponse(result));
  }

  public override async reconnect() {
    if (!this.reconnectPromise) {
      this.reconnectPromise = withSessionLock(this.getRefreshLockKey?.(), async () => {
        try {
          await this.syncRefreshToken();
          if (!this.refreshToken) {
            await super.logout();
            return false;
          }
          await this.refreshTokens();
          await this.serverState.get();
          this.status = ClientStatus.LOGGED_IN;
          this.loginError = undefined;
          this.notifyStatusChange();
          return true;
        } catch (error) {
          this.loginError = error instanceof Error ? error : new Error('Refresh failed');
          if (error instanceof ApiError && error.status === 401) {
            await super.logout();
          } else {
            this.status = ClientStatus.ERROR;
            this.notifyStatusChange();
          }
          return false;
        }
      }).finally(() => {
        this.reconnectPromise = undefined;
      });
    }
    return this.reconnectPromise;
  }

  private async refreshTokens() {
    const refreshToken = this.refreshToken;
    if (!refreshToken) return false;
    const refreshed = await this.authPost<Api.AuthResponse | null>(endpoints.refresh, { refreshToken });
    const nextRefreshToken = this.setSessionCredentials(refreshed, 'Invalid refresh response');
    this.unsavedRefreshToken = true;
    await this.saveRefreshToken(nextRefreshToken);
    this.unsavedRefreshToken = false;
    return true;
  }

  public override async logout() {
    if (this.reconnectPromise) await this.reconnectPromise;
    await withSessionLock(this.getRefreshLockKey?.(), async () => {
      const previousToken = this.refreshToken;
      if (!this.unsavedRefreshToken) await this.syncRefreshToken();
      if (this.refreshToken) {
        // A 401 means this token is already invalid. Other failures must leave the session retryable.
        const expired = (error: unknown) => {
          if (error instanceof ApiError && error.status === 401) return false;
          throw error;
        };
        const refresh = () => this.refreshTokens().catch(expired);
        const revoke = () => this.rawRequest<void>(endpoints.logout, { method: 'POST' }).then(() => true, expired);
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
    listSessions: () => this.get<Api.SessionResponse[]>(endpoints.sessions),
    revokeSession: (id: string) => this.send<void>('DELETE', `${endpoints.sessions}/${encodeURIComponent(id)}`),
  };

  public readonly serverState = {
    get: async () =>
      this.applyServerState(await this.rawRequest<Api.ServerStateResponse>(endpoints.serverState, { method: 'GET' })),
    update: async (dto: Api.UpdateServerStateRequest) =>
      this.applyServerState(await this.send<Api.ServerStateResponse>('PATCH', endpoints.serverState, dto)),
  };

  private async applyServerState(state: Api.ServerStateResponse) {
    if (typeof state?.disabled !== 'boolean') throw new Error('Invalid server state response');
    const result = await this.applyServerName(state, 'Invalid server state response');
    this.setServerDisabled(state.disabled);
    return result;
  }

  public readonly settings = {
    get: async () => this.applyServerName(await this.get<Api.SettingsResponse>(endpoints.settings)),
    update: async (dto: Api.UpdateSettingsRequest) =>
      this.applyServerName(await this.send<Api.SettingsResponse>('PATCH', endpoints.settings, dto)),
    mediaJob: () => this.get<Api.MediaJobResponse>(`${endpoints.settings}/media/jobs`),
    hasPreviews: () => this.get<boolean>(`${endpoints.settings}/media/has-previews`),
    startMediaJob: (dto: Api.StartMediaJobRequest) =>
      this.send<Api.MediaJobResponse>('POST', `${endpoints.settings}/media/jobs`, dto),
  };

  private async applyServerName<T extends { serverName: string }>(response: T, error = 'Invalid settings response') {
    const serverName = typeof response?.serverName === 'string' && response.serverName.trim();
    if (!serverName) throw new Error(error);
    if (this.serverName !== serverName) {
      await this.onServerNameChange?.(serverName);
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
              headers: { ...this.getAuthHeaders(), 'Content-Type': 'application/octet-stream' },
            }
          : {
              uploadType: UploadType.MULTIPART,
              fieldName,
              headers: this.getAuthHeaders(),
              mimeType: (fieldName === 'file' && file.type) || 'application/octet-stream',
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

    return this.postFormDataWithProgress<T>(
      path,
      () => {
        const formData = new FormData();
        for (const [key, value] of Object.entries(parameters)) formData.append(key, value);
        formData.append('file', file, fileName);
        return formData;
      },
      options
    );
  }

  private downloadResponse(
    path: string,
    selection?: Api.DownloadArchiveRequest | Api.ReadGalleryChunkRequest,
    signal?: AbortSignal
  ) {
    return this.authenticatedRequest(async () => {
      const fetchStream = getDownloadFetch();
      const response = await fetchStream(
        this.buildApiUrl(path),
        selection
          ? {
              method: 'POST',
              signal,
              headers: { ...this.getAuthHeaders(), 'Content-Type': 'application/json' },
              body: JSON.stringify(selection),
            }
          : { headers: this.getAuthHeaders() }
      );
      if (!response.ok) throw await createApiError(response);
      return response;
    });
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
    start: (dto: Api.StartFileTransferRequest, signal: AbortSignal) =>
      this.send<Api.TransferSession>('POST', '/files/transfer/start', dto, signal),
    local: (dto: Api.LocalTransferRequest, signal: AbortSignal) =>
      this.send<{ filePath: string }>('POST', '/files/transfer/local', dto, signal),
    snapshot: (dto: Api.TransferManifestRequest, signal: AbortSignal) =>
      this.send<Api.TransferSnapshot>('POST', '/files/transfer/snapshot', dto, signal),
    prepare: (dto: Api.PrepareTransferEntryRequest, signal: AbortSignal) =>
      this.send<{ offset: number }>('POST', '/files/transfer/prepare', dto, signal),
    read: (dto: Api.ReadTransferChunkRequest, signal: AbortSignal) =>
      this.readTransferChunk('/files/transfer/read', dto, signal),
    write: (dto: Api.WriteTransferChunkRequest, body: Blob, signal: AbortSignal) =>
      this.authenticatedRequest(async () => {
        const response = await fetch(this.buildApiUrl(buildQuery('/files/transfer/write', { ...dto })), {
          method: 'POST',
          body,
          signal,
          headers: { ...this.getAuthHeaders(), 'Content-Type': 'application/octet-stream' },
        });
        if (!response.ok) throw await createApiError(response);
        return (await response.json()) as { offset: number };
      }),
    commit: (dto: Api.CommitTransferRequest, signal: AbortSignal) =>
      this.send<Api.TransferReceipt>('POST', '/files/transfer/commit', dto, signal),
    complete: (dto: Api.CompleteTransferRequest, signal: AbortSignal) =>
      this.send<{ moved: boolean }>('POST', '/files/transfer/complete', dto, signal),
  };

  public readonly galleryTransfer = {
    start: (dto: Api.StartGalleryTransferRequest, signal: AbortSignal) =>
      this.send<Api.TransferSession>('POST', '/gallery/transfer/start', dto, signal),
    snapshot: (dto: Api.GallerySnapshotRequest, signal: AbortSignal) =>
      this.send<Api.GalleryTransferSnapshot>('POST', '/gallery/transfer/snapshot', dto, signal),
    read: (dto: Api.ReadGalleryChunkRequest, signal: AbortSignal) =>
      this.readTransferChunk('/gallery/transfer/read', dto, signal),
    prepare: this.fileTransfer.prepare,
    write: this.fileTransfer.write,
    commit: (dto: Api.CommitGalleryTransferRequest, signal: AbortSignal) =>
      this.send<Api.GalleryTransferReceipt>('POST', '/gallery/transfer/commit', dto, signal),
    complete: (dto: Api.CompleteTransferRequest, signal: AbortSignal) =>
      this.send<{ moved: boolean }>('POST', '/gallery/transfer/complete', dto, signal),
  };

  public readonly files = {
    storage: () => this.get<Api.FileStorageResponse>(`${endpoints.files}/storage`),
    refreshStorage: () => this.send<Api.FileStorageResponse>('POST', `${endpoints.files}/storage`),
    info: (dto: Api.FileLookupRequest) =>
      this.get<Api.FileInfoResponse>(buildQuery(`${endpoints.files}/info`, { ...dto })),
    findAll: (dto: Api.FindAllFilesRequest) =>
      this.send<Api.FileEntryResponse[]>('POST', `${endpoints.files}/all`, dto),
    checkUpload: (dto: Api.CheckFileRequest, signal?: AbortSignal) =>
      this.send<Api.FileUploadCheckResponse>('POST', `${endpoints.files}/upload-check`, dto, signal),
    search: (dto: Api.SearchFilesRequest) =>
      this.get<Api.FileSearchResponse[]>(buildQuery(`${endpoints.files}/search`, { ...dto })),
    createFile: (
      dto: Api.UploadFileRequest,
      file: FileUploadSource,
      fileName: string,
      options: UploadRequestOptions = {}
    ) =>
      this.uploadFile<Api.FileUploadResponse>(
        endpoints.files,
        {
          newPath: dto.newPath,
          name: dto.name,
          groupId: dto.groupId,
          ...(dto.conflict ? { conflict: dto.conflict } : {}),
        },
        file,
        fileName,
        options
      ),
    createFolder: (dto: Api.CreateEntryRequest) =>
      this.send<Api.FileActionResponse>('POST', `${endpoints.files}/folder`, dto),
    move: (dto: Api.MoveOrCopyFileRequest) => this.send<Api.FileTransferResponse>('PATCH', endpoints.files, dto),
    copy: (dto: Api.MoveOrCopyFileRequest) =>
      this.send<Api.FileTransferResponse>('POST', `${endpoints.files}/copy`, dto),
    remove: (dto: Api.FilePathRequest) => this.send<Api.FileActionResponse>('DELETE', endpoints.files, dto),
    archive: (dto: Api.DownloadArchiveRequest, signal?: AbortSignal) =>
      this.downloadResponse(`${endpoints.files}/archive`, dto, signal),
    archiveOriginals: (dto: Api.ArchiveSelectionRequest, signal: AbortSignal) =>
      this.send<Api.GalleryArchiveEntry[]>('POST', `${endpoints.files}/archive/originals`, dto, signal),
    readArchiveChunk: (dto: Api.ReadGalleryChunkRequest, signal: AbortSignal) =>
      this.downloadResponse(`${endpoints.files}/archive/read`, dto, signal),
    downloadUrl: (dto: Api.FileLookupRequest, viewerToken?: string) =>
      this.buildApiUrl(buildQuery(`${endpoints.files}/download`, { ...dto, viewerToken })),
    viewerToken: (dto: Api.FileLookupRequest) =>
      this.send<Api.ViewerTokenResponse>('POST', `${endpoints.files}/viewer-token`, dto),
    download: (dto: Api.FileLookupRequest) =>
      this.downloadResponse(buildQuery(`${endpoints.files}/download`, { ...dto })),
    downloadText: (dto: Api.FileLookupRequest) => this.getText(buildQuery(`${endpoints.files}/download`, { ...dto })),
  };

  public readonly notifications = {
    list: (revision?: string) =>
      this.get<Api.NotificationFeedResponse | undefined>(buildQuery(endpoints.notifications, { revision })),
    setRead: (dto: Api.SetNotificationReadRequest) => this.send<void>('PATCH', endpoints.notifications, dto),
    upload: (dto: Api.UploadNotificationRequest) => this.send<void>('POST', `${endpoints.notifications}/upload`, dto),
  };

  public readonly shares = {
    create: (dto: Api.CreateShareRequest) => this.send<Api.ShareUrlResponse>('POST', endpoints.shares, dto),
    list: () => this.get<Api.ShareLinkResponse[]>(endpoints.shares),
    update: (id: string, settings: Api.UpdateShareRequest) =>
      this.send<void>('PATCH', `${endpoints.shares}/${encodeURIComponent(id)}`, settings),
    copy: (id: string) => this.send<Api.ShareUrlResponse>('POST', `${endpoints.shares}/${encodeURIComponent(id)}/copy`),
    revoke: (id: string) => this.send<void>('DELETE', `${endpoints.shares}/${encodeURIComponent(id)}`),
  };

  public readonly groups = {
    create: (dto: Api.CreateGroupRequest) => this.send<Api.GroupResponse>('POST', endpoints.groups, dto),
    addMembers: (id: string, dto: Api.AddGroupMembersRequest) =>
      this.send<Api.GroupResponse>('PATCH', `${endpoints.groups}/${id}/add_members`, dto),
    removeMember: (id: string, dto: Api.GroupUserRequest) =>
      this.send<Api.GroupResponse>('PATCH', `${endpoints.groups}/${id}/remove_member`, dto),
    update: (id: string, dto: Api.UpdateGroupRequest) =>
      this.send<Api.GroupResponse>('PATCH', `${endpoints.groups}/${id}`, dto),
    updateMember: (id: string, dto: Api.GroupMemberRequest) =>
      this.send<Api.GroupResponse>('PATCH', `${endpoints.groups}/${id}/update_member`, dto),
    findInvites: () => this.get<Api.GroupInviteResponse[]>(`${endpoints.groups}/invites`),
    respondToInvite: (id: string, action: 'accept' | 'decline') =>
      this.send<Api.GroupInviteResponse>('POST', `${endpoints.groups}/invites/${encodeURIComponent(id)}/${action}`),
    leave: (id: string) => this.send<Api.GroupResponse>('POST', `${endpoints.groups}/${encodeURIComponent(id)}/leave`),
    transferOwnership: (id: string, dto: Api.GroupUserRequest) =>
      this.send<Api.GroupResponse>('POST', `${endpoints.groups}/${encodeURIComponent(id)}/transfer_ownership`, dto),
    findUserGroups: () => this.get<Api.GroupListResponse[]>(endpoints.groups),
    findAll: () => this.get<Api.GroupListResponse[]>(`${endpoints.groups}/all`),
    findOne: (id: string) => this.get<Api.GroupResponse>(`${endpoints.groups}/${id}`),
    remove: (id: string) => this.send<Api.GroupResponse>('DELETE', `${endpoints.groups}/${id}`),
  };

  public readonly trash = {
    retention: () => this.get<Api.TrashRetention>('/trash/retention'),
    updateRetention: (dto: Api.TrashRetention) => this.send<Api.TrashRetention>('PATCH', '/trash/retention', dto),
    page: (dto: Api.TrashPageRequest) => this.send<Api.TrashPageResponse>('POST', '/trash/page', dto),
    change: (dto: Api.TrashActionRequest) => this.send<{ count: number; renamed?: number }>('PATCH', '/trash', dto),
  };

  public readonly notes = {
    create: (dto: Api.CreateNoteRequest) => this.send<Api.NoteResponse>('POST', endpoints.notes, dto),
    findTrashed: (id: string) => this.get<Api.NoteResponse>(`${endpoints.notes}/${id}/trash`),
    findAll: (dto: Api.FindNotesRequest) => this.get<Api.NoteResponse[]>(buildQuery(endpoints.notes, { ...dto })),
    update: (id: string, dto: Api.UpdateNoteRequest) =>
      this.send<Api.NoteResponse>('PATCH', `${endpoints.notes}/${id}`, dto),
    remove: (id: string) => this.send<Api.NoteResponse>('DELETE', `${endpoints.notes}/${id}`),
  };

  public readonly users = {
    findAll: () => this.get<Api.UserResponse[]>(endpoints.users),
    create: (dto: Api.CreateUserRequest) => this.send<Api.UserResponse>('POST', endpoints.users, dto),
    getMe: () => this.get<Api.UserResponse>(`${endpoints.users}/me`),
    updateMe: (dto: Api.UpdateProfileRequest) => this.send<Api.UserResponse>('PATCH', `${endpoints.users}/me`, dto),
    changePassword: (dto: Api.ChangePasswordRequest) => this.send<void>('POST', `${endpoints.users}/me/password`, dto),
    findOne: (id: string) => this.get<Api.UserResponse>(`${endpoints.users}/${id}`),
    update: (id: string, dto: Api.UpdateUserRequest) =>
      this.send<Api.UserResponse>('PATCH', `${endpoints.users}/${id}`, dto),
    remove: (id: string, dto: Api.DeleteUserRequest) =>
      this.send<Api.UserResponse>('DELETE', `${endpoints.users}/${id}`, dto),
    search: (query: string) =>
      this.get<Api.UserSearchResponse[]>(`${endpoints.users}/search/${encodeURIComponent(query)}`),
  };

  public readonly backups = {
    findAll: () => this.get<Api.BackupResponse[]>(endpoints.backups),
    createIncoming: (dto: Api.CreateBackupRequest) =>
      this.send<Api.BackupResponse>('POST', `${endpoints.backups}/incoming`, dto),
    createOutgoing: (dto: Api.CreateBackupRequest) =>
      this.send<Api.BackupResponse>('POST', `${endpoints.backups}/outgoing`, dto),
    update: (id: string, dto: Api.UpdateBackupRequest) =>
      this.send<Api.BackupResponse>('PATCH', `${endpoints.backups}/${encodeURIComponent(id)}`, dto),
    trigger: (id: string) =>
      this.send<Api.BackupResponse>('POST', `${endpoints.backups}/${encodeURIComponent(id)}/trigger`),
    remove: (id: string) => this.send<{ unlinked: true }>('DELETE', `${endpoints.backups}/${encodeURIComponent(id)}`),
    browse: (id: string, dto: Api.BrowseBackupRequest, signal?: AbortSignal) =>
      this.send<Api.BackupBrowseResponse>('POST', `${endpoints.backups}/${encodeURIComponent(id)}/browse`, dto, signal),
    restore: (id: string, dto: Api.RestoreBackupRequest) =>
      this.send<Api.BackupRestoreResponse>('POST', `${endpoints.backups}/${encodeURIComponent(id)}/restore`, dto),
  };

  public readonly gallery = {
    timeline: (dto: Api.FindGalleryImagesRequest, signal?: AbortSignal) =>
      this.get<Api.GalleryTimelineGroup[]>(buildQuery(`${endpoints.gallery}/timeline`, { ...dto }), signal),
    findAll: (dto?: Api.FindGalleryImagesRequest, signal?: AbortSignal) =>
      this.get<Api.GalleryImagePageResponse>(buildQuery(endpoints.gallery, { ...dto }), signal),
    getStats: () => this.get<Api.GalleryStatsResponse>(`${endpoints.gallery}/stats`),
    scan: (dto?: Api.GalleryScanRequest) =>
      this.send<Api.GalleryScanResponse>('POST', `${endpoints.gallery}/scan`, dto),
    getScanStatus: () => this.get<Api.GalleryScanResponse>(`${endpoints.gallery}/scan/status`),
    checkDeviceMedia: (dto: Api.DeviceMediaHashCheckRequest, signal?: AbortSignal) =>
      this.send<Api.DeviceMediaHashCheckResponse>('POST', `${endpoints.gallery}/device-media/check`, dto, signal),
    startDeviceMediaUpload: (dto: Api.DeviceMediaUploadStartRequest, signal?: AbortSignal) =>
      this.send<Api.DeviceMediaUploadStartResponse>('POST', `${endpoints.gallery}/device-media/upload`, dto, signal),
    uploadDeviceMediaChunk: (
      sessionId: string,
      componentId: string,
      offset: number,
      file: ExpoFile,
      options: UploadRequestOptions & { automatic?: boolean; direct?: boolean } = {}
    ) =>
      this.uploadNative<Api.DeviceMediaUploadChunkResponse>(
        `${endpoints.gallery}/device-media/upload/${encodeURIComponent(sessionId)}/${options.direct ? 'components' : 'chunks'}/${encodeURIComponent(componentId)}`,
        file,
        { offset: String(offset) },
        options,
        options.direct ? 'component' : 'chunk'
      ),
    finalizeDeviceMediaUpload: (sessionId: string, dto: Api.DeviceMediaUploadFinalizeRequest, signal?: AbortSignal) =>
      this.send<Api.DeviceMediaUploadFinalizeResponse>(
        'POST',
        `${endpoints.gallery}/device-media/upload/${encodeURIComponent(sessionId)}/finalize`,
        dto,
        signal
      ),
    cancelDeviceMediaUpload: (sessionId: string, signal?: AbortSignal) =>
      this.send<void>(
        'DELETE',
        `${endpoints.gallery}/device-media/upload/${encodeURIComponent(sessionId)}`,
        undefined,
        signal
      ),
  };

  public readonly album = {
    create: (dto: Api.CreateAlbumRequest) => this.send<Api.AlbumResponse>('POST', endpoints.album, dto),
    findAll: (dto?: Api.FindAlbumsRequest) => this.get<Api.AlbumSummary[]>(buildQuery(endpoints.album, { ...dto })),
    syncMembership: (id: string, dto: Api.SyncAlbumMembershipRequest, signal?: AbortSignal) =>
      this.send<Api.SyncAlbumMembershipResponse>(
        'POST',
        `${endpoints.album}/${encodeURIComponent(id)}/sync-membership`,
        dto,
        signal
      ),
    search: (query: string, groupId?: string) =>
      this.get<Api.AlbumSearchResponse[]>(buildQuery(`${endpoints.album}/search`, { query, groupId })),
    addPhotos: (id: string, dto: Api.PhotoSelectionRequest, signal?: AbortSignal) =>
      this.send<Api.AlbumPlacementResponse>('POST', `${endpoints.album}/${id}/photos`, dto, signal),
    removePhotos: (id: string, dto: Api.PhotoSelectionRequest) =>
      this.send<Api.AlbumResponse>('DELETE', `${endpoints.album}/${encodeURIComponent(id)}/photos`, dto),
    update: (id: string, dto: Api.UpdateAlbumRequest) =>
      this.send<Api.AlbumResponse>('PATCH', `${endpoints.album}/${id}`, dto),
    remove: (id: string, dto: Api.DeleteAlbumRequest) =>
      this.send<Api.AlbumResponse>('DELETE', `${endpoints.album}/${id}`, dto),
  };

  public readonly photo = {
    thumbnailUrl: (id: string) => this.buildApiUrl(`${mediaPath(id)}/thumbnail`),
    info: (id: string, signal?: AbortSignal) =>
      this.get<Api.MediaInfoResponse>(`${endpoints.photo}/${id}/info`, signal),
    changeCaptureDate: (dto: Api.ChangeCaptureDateRequest) =>
      this.send<{ count: number }>('PATCH', `${endpoints.photo}/capture-date`, dto),
    fileUrl: (id: string, viewerToken?: string, fileId?: string) =>
      this.buildApiUrl(buildQuery(`${mediaPath(id, fileId)}/file`, { viewerToken })),
    previewUrl: (id: string, revision?: number, viewerToken?: string) =>
      this.buildApiUrl(
        buildQuery(`${endpoints.photo}/${encodeURIComponent(id)}/preview`, { v: revision, viewerToken })
      ),
    viewerToken: (id: string, fileId?: string) =>
      this.send<Api.ViewerTokenResponse>('POST', `${mediaPath(id, fileId)}/viewer-token`),
    download: (id: string, fileId?: string) => this.downloadResponse(`${mediaPath(id, fileId)}/file`),
    downloadText: (id: string, fileId?: string) => this.getText(`${mediaPath(id, fileId)}/file`),
    uploadFile: (
      groupId: string,
      file: FileUploadSource,
      fileName: string,
      options: UploadRequestOptions = {},
      conflict?: Api.UploadConflict
    ) =>
      this.uploadFile<Api.GalleryImageResponse>(
        endpoints.photo,
        { groupId, ...(conflict ? { conflict } : {}) },
        file,
        fileName,
        options
      ),
    trashMany: (dto: Api.PhotoSelectionRequest) =>
      this.send<Api.MediaBulkActionResponse>('PATCH', `${endpoints.photo}/trash`, dto),
  };
}
