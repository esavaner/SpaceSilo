import {
  ApiClient,
  ApiError,
  ClientStatus,
  createApiError,
  parseApiResponse,
  type ApiClientOptions,
  type UploadRequestOptions,
} from './_client';
import { buildQuery } from '../utils/requests';
import {
  type AddGroupMemberRequest,
  type AddGroupMembersRequest,
  type AddPhotosToAlbumRequest,
  type AlbumBulkActionResponse,
  type AlbumResponse,
  type AlbumSearchResponse,
  type SyncAlbumMembershipRequest,
  type SyncAlbumMembershipResponse,
  type AuthResponse,
  type BackupResponse,
  type ChangePasswordRequest,
  type CopyFileRequest,
  type CreateAlbumRequest,
  type CreateBackupRequest,
  type CreateFileRequest,
  type CreateUserRequest,
  type DeleteAlbumRequest,
  type DeleteAllTrashedAlbumsRequest,
  type UploadFileRequest,
  type CreateGroupRequest,
  type CreateFolderRequest,
  type DownloadFileRequest,
  type FileActionResponse,
  type FileInfoResponse,
  type FileUploadCheckResponse,
  type FileUploadResponse,
  type FileEntryResponse,
  type FileResponse,
  type FindAlbumsRequest,
  type FindAllFilesRequest,
  type FindFileRequest,
  type FindGalleryImagesRequest,
  type GalleryImageResponse,
  type GalleryImagePageResponse,
  type GalleryScanRequest,
  type GalleryScanResponse,
  type GalleryStatsResponse,
  type GroupInviteResponse,
  type GroupResponse,
  type MoveFileRequest,
  type NoteResponse,
  type MediaBulkActionRequest,
  type MediaBulkActionResponse,
  type MediaBulkScopeRequest,
  type MediaInfoResponse,
  type RefreshResponse,
  type RemoveGroupMemberRequest,
  type RemoveFileRequest,
  type RemovePhotosFromAlbumRequest,
  type SearchFilesRequest,
  type SettingsResponse,
  type ServerStateResponse,
  type SessionResponse,
  type CreateNoteRequest,
  type UpdateAlbumRequest,
  type UpdateBackupRequest,
  type UpdateGroupRequest,
  type UpdateGroupMemberRequest,
  type UpdateNoteRequest,
  type UpdateProfileRequest,
  type DeleteUserRequest,
  type DeviceMediaHashCheckRequest,
  type DeviceMediaHashCheckResponse,
  type DeviceMediaUploadChunkResponse,
  type DeviceMediaUploadFinalizeRequest,
  type DeviceMediaUploadFinalizeResponse,
  type DeviceMediaUploadStartRequest,
  type DeviceMediaUploadStartResponse,
  type UpdateUserRequest,
  type TransferGroupOwnershipRequest,
  type UserResponse,
  type UserSearchResponse,
  type UpdateSettingsRequest,
  type UpdateServerStateRequest,
  type FileSearchResponse,
  type ViewerTokenResponse,
  type UploadConflict,
} from '@repo/shared/common';
import { File as ExpoFile, UploadType } from 'expo-file-system';
import { Platform } from 'react-native';

export const endpoints = {
  auth: '/auth',
  login: '/auth/login',
  refresh: '/auth/refresh',
  logout: '/auth/logout',
  sessions: '/auth/sessions',
  users: '/users',
  backups: '/backups',
  groups: '/groups',
  notes: '/notes',
  files: '/files',
  gallery: '/gallery',
  album: '/gallery/album',
  photo: '/gallery/photo',
  settings: '/settings',
  serverState: '/server/state',
};

export type Options = ApiClientOptions & {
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

export class CoreApiClient extends ApiClient<UserResponse> {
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
    if (options.email && options.password) {
      void this.startLogin(() => this.login(options.email!, options.password!));
    }
  }

  private async syncRefreshToken() {
    if (this.unsavedRefreshToken) {
      await this.saveRefreshToken(this.refreshToken);
      this.unsavedRefreshToken = false;
      return;
    }
    if (this.loadRefreshToken) {
      this.refreshToken = await this.loadRefreshToken();
    }
  }

  private rawJsonPost(path: string, body: unknown) {
    return fetch(this.buildApiUrl(path), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  }

  private async login(email: string, password: string) {
    const response = await this.rawJsonPost(endpoints.login, { email, password });
    if (!response.ok) {
      const error = await createApiError(response);
      this.markServerDisabledError(error);
      throw error;
    }
    await this.applyAuthResponse((await response.json()) as AuthResponse);
  }

  private setSessionCredentials(result: AuthResponse | RefreshResponse | null | undefined, errorMessage: string) {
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

  private async applyAuthResponse(result: AuthResponse) {
    const refreshToken = this.setSessionCredentials(result, 'Invalid auth response');
    await this.saveRefreshToken(refreshToken);
    await this.serverState.get();
  }

  public adoptAuthResponse(result: AuthResponse) {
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
    if (!refreshToken) {
      return false;
    }
    const response = await this.rawJsonPost(endpoints.refresh, { refreshToken });
    if (!response.ok) {
      const error = await createApiError(response);
      this.markServerDisabledError(error);
      throw error;
    }
    const refreshed = (await response.json()) as RefreshResponse | null;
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
      if (!this.refreshToken) {
        await super.logout();
        this.unsavedRefreshToken = false;
        return;
      }

      const refreshForLogout = async () => {
        try {
          return await this.refreshTokens();
        } catch (error) {
          if (error instanceof ApiError && error.status === 401) return false;
          throw error;
        }
      };

      if ((!this.accessToken || previousToken !== this.refreshToken) && !(await refreshForLogout())) {
        await super.logout();
        this.unsavedRefreshToken = false;
        return;
      }

      try {
        await this.rawRequest<void>(endpoints.logout, { method: 'POST' });
      } catch (error) {
        if (!(error instanceof ApiError) || error.status !== 401) throw error;
        if (await refreshForLogout()) {
          try {
            await this.rawRequest<void>(endpoints.logout, { method: 'POST' });
          } catch (retryError) {
            if (!(retryError instanceof ApiError) || retryError.status !== 401) throw retryError;
          }
        }
      }
      await super.logout();
      this.unsavedRefreshToken = false;
    });
  }

  public readonly auth = {
    listSessions: () => this.get<SessionResponse[]>(endpoints.sessions),
    revokeSession: (id: string) => this.delete<undefined, void>(`${endpoints.sessions}/${encodeURIComponent(id)}`),
  };

  public readonly serverState = {
    get: async () => {
      const state = await this.rawRequest<ServerStateResponse>(endpoints.serverState, { method: 'GET' });
      return this.applyServerState(state);
    },
    update: async (dto: UpdateServerStateRequest) => {
      const state = await this.patch<UpdateServerStateRequest, ServerStateResponse>(endpoints.serverState, dto);
      return this.applyServerState(state);
    },
  };

  private async applyServerState(state: ServerStateResponse) {
    if (
      !state ||
      typeof state.disabled !== 'boolean' ||
      typeof state.serverName !== 'string' ||
      !state.serverName.trim()
    ) {
      throw new Error('Invalid server state response');
    }
    const serverName = await this.applyServerName(state.serverName);
    this.setServerDisabled(state.disabled);
    return { ...state, serverName };
  }

  public readonly settings = {
    get: async () => this.applySettings(await this.get<SettingsResponse>(endpoints.settings)),
    update: async (dto: UpdateSettingsRequest) =>
      this.applySettings(await this.patch<UpdateSettingsRequest, SettingsResponse>(endpoints.settings, dto)),
  };

  private async applySettings(settings: SettingsResponse) {
    if (!settings || typeof settings.serverName !== 'string' || !settings.serverName.trim()) {
      throw new Error('Invalid settings response');
    }
    const serverName = await this.applyServerName(settings.serverName);
    return { ...settings, serverName };
  }

  private async applyServerName(serverName: string) {
    const normalized = serverName.trim();
    if (!normalized) throw new Error('Invalid server name response');
    if (this.serverName === normalized) return normalized;
    await this.onServerNameChange?.(normalized);
    this.serverName = normalized;
    return normalized;
  }

  private async uploadFileNative(
    dto: UploadFileRequest,
    file: ExpoFile,
    options: UploadRequestOptions
  ): Promise<FileUploadResponse> {
    const task = file.createUploadTask(this.buildApiUrl(endpoints.files), {
      uploadType: UploadType.MULTIPART,
      fieldName: 'file',
      headers: this.getAuthHeaders(),
      mimeType: file.type || 'application/octet-stream',
      parameters: {
        newPath: dto.newPath,
        name: dto.name,
        groupId: dto.groupId,
        ...(dto.conflict ? { conflict: dto.conflict } : {}),
      },
      onProgress: ({ bytesSent, totalBytes }) => options.onProgress?.({ loaded: bytesSent, total: totalBytes }),
      signal: options.signal,
      sessionType: 'background',
    });

    try {
      const result = await task.uploadAsync();
      return parseApiResponse<FileUploadResponse>(result.status, '', result.body);
    } finally {
      task.release();
    }
  }

  private async uploadDeviceMediaChunkNative(
    sessionId: string,
    componentId: string,
    offset: number,
    file: ExpoFile,
    options: UploadRequestOptions & { automatic?: boolean }
  ): Promise<DeviceMediaUploadChunkResponse> {
    const task = file.createUploadTask(
      this.buildApiUrl(
        `${endpoints.gallery}/device-media/upload/${encodeURIComponent(sessionId)}/chunks/${encodeURIComponent(componentId)}`
      ),
      {
        uploadType: UploadType.MULTIPART,
        fieldName: 'chunk',
        headers: this.getAuthHeaders(),
        mimeType: 'application/octet-stream',
        parameters: { offset: String(offset) },
        onProgress: ({ bytesSent, totalBytes }) => options.onProgress?.({ loaded: bytesSent, total: totalBytes }),
        signal: options.signal,
        // Automatic chunks must stop with the policy owner. An iOS background
        // session can outlive that process and replay after its account changes.
        sessionType: options.automatic ? 'foreground' : 'background',
      }
    );

    try {
      const result = await task.uploadAsync();
      return parseApiResponse<DeviceMediaUploadChunkResponse>(result.status, '', result.body);
    } finally {
      task.release();
    }
  }

  private async uploadGalleryFileNative(
    groupId: string,
    file: ExpoFile,
    options: UploadRequestOptions,
    conflict?: UploadConflict
  ): Promise<GalleryImageResponse> {
    const task = file.createUploadTask(this.buildApiUrl(endpoints.photo), {
      uploadType: UploadType.MULTIPART,
      fieldName: 'file',
      headers: this.getAuthHeaders(),
      mimeType: file.type || 'application/octet-stream',
      parameters: { groupId, ...(conflict ? { conflict } : {}) },
      onProgress: ({ bytesSent, totalBytes }) => options.onProgress?.({ loaded: bytesSent, total: totalBytes }),
      signal: options.signal,
      sessionType: 'background',
    });

    try {
      const result = await task.uploadAsync();
      return parseApiResponse<GalleryImageResponse>(result.status, '', result.body);
    } finally {
      task.release();
    }
  }

  public readonly files = {
    find: (dto: FindFileRequest) => this.get<FileResponse>(buildQuery(endpoints.files, { ...dto })),
    info: (dto: FindFileRequest) => this.get<FileInfoResponse>(buildQuery(`${endpoints.files}/info`, { ...dto })),
    findAll: (dto: FindAllFilesRequest) =>
      this.post<FindAllFilesRequest, FileEntryResponse[]>(`${endpoints.files}/all`, dto),
    checkUpload: (dto: CreateFileRequest, config?: RequestInit) =>
      this.post<CreateFileRequest, FileUploadCheckResponse>(`${endpoints.files}/upload-check`, dto, config),
    search: (dto: SearchFilesRequest) =>
      this.get<FileSearchResponse[]>(buildQuery(`${endpoints.files}/search`, { ...dto })),
    createFile: async (
      dto: UploadFileRequest,
      file: FileUploadSource,
      fileName: string,
      options: UploadRequestOptions = {}
    ) => {
      if (Platform.OS !== 'web' && file instanceof ExpoFile) {
        return this.authenticatedRequest(() => this.uploadFileNative(dto, file, options));
      }
      if (!(file instanceof Blob)) {
        throw new Error('Unsupported upload file');
      }
      return this.postFormDataWithProgress<FileUploadResponse>(
        endpoints.files,
        () => {
          const formData = new FormData();
          formData.append('newPath', dto.newPath);
          formData.append('name', dto.name);
          formData.append('groupId', dto.groupId);
          if (dto.conflict) formData.append('conflict', dto.conflict);
          formData.append('file', file, fileName);
          return formData;
        },
        options
      );
    },
    createFolder: (dto: CreateFolderRequest) =>
      this.post<CreateFolderRequest, FileActionResponse>(`${endpoints.files}/folder`, dto),
    move: (dto: MoveFileRequest) => this.patch<MoveFileRequest, FileActionResponse>(endpoints.files, dto),
    copy: (dto: CopyFileRequest) => this.post<CopyFileRequest, FileActionResponse>(`${endpoints.files}/copy`, dto),
    remove: (dto: RemoveFileRequest) => this.delete<RemoveFileRequest, FileActionResponse>(endpoints.files, dto),
    downloadUrl: (dto: DownloadFileRequest, viewerToken?: string) =>
      this.buildApiUrl(buildQuery(`${endpoints.files}/download`, { ...dto, viewerToken })),
    viewerToken: (dto: DownloadFileRequest) =>
      this.post<DownloadFileRequest, ViewerTokenResponse>(`${endpoints.files}/viewer-token`, dto),
    download: (dto: DownloadFileRequest) => this.getBlob(buildQuery(`${endpoints.files}/download`, { ...dto })),
    downloadText: (dto: DownloadFileRequest) => this.getText(buildQuery(`${endpoints.files}/download`, { ...dto })),
  };

  public readonly groups = {
    create: (dto: CreateGroupRequest) => this.post<CreateGroupRequest, GroupResponse>(endpoints.groups, dto),
    addMember: (id: string, dto: AddGroupMemberRequest) =>
      this.patch<AddGroupMemberRequest, GroupResponse>(`${endpoints.groups}/${id}/add_member`, dto),
    addMembers: (id: string, dto: AddGroupMembersRequest) =>
      this.patch<AddGroupMembersRequest, GroupResponse>(`${endpoints.groups}/${id}/add_members`, dto),
    removeMember: (id: string, dto: RemoveGroupMemberRequest) =>
      this.patch<RemoveGroupMemberRequest, GroupResponse>(`${endpoints.groups}/${id}/remove_member`, dto),
    update: (id: string, dto: UpdateGroupRequest) =>
      this.patch<UpdateGroupRequest, GroupResponse>(`${endpoints.groups}/${id}`, dto),
    updateMember: (id: string, dto: UpdateGroupMemberRequest) =>
      this.patch<UpdateGroupMemberRequest, GroupResponse>(`${endpoints.groups}/${id}/update_member`, dto),
    findInvites: () => this.get<GroupInviteResponse[]>(`${endpoints.groups}/invites`),
    acceptInvite: (inviteId: string) =>
      this.post<undefined, GroupInviteResponse>(`${endpoints.groups}/invites/${encodeURIComponent(inviteId)}/accept`),
    declineInvite: (inviteId: string) =>
      this.post<undefined, GroupInviteResponse>(`${endpoints.groups}/invites/${encodeURIComponent(inviteId)}/decline`),
    leave: (id: string) => this.post<undefined, GroupResponse>(`${endpoints.groups}/${encodeURIComponent(id)}/leave`),
    transferOwnership: (id: string, dto: TransferGroupOwnershipRequest) =>
      this.post<TransferGroupOwnershipRequest, GroupResponse>(
        `${endpoints.groups}/${encodeURIComponent(id)}/transfer_ownership`,
        dto
      ),
    findUserGroups: () => this.get<GroupResponse[]>(endpoints.groups),
    findAll: () => this.get<GroupResponse[]>(`${endpoints.groups}/all`),
    findOne: (id: string) => this.get<GroupResponse>(`${endpoints.groups}/${id}`),
    remove: (id: string) => this.delete<undefined, GroupResponse>(`${endpoints.groups}/${id}`),
  };

  public readonly notes = {
    create: (dto: CreateNoteRequest) => this.post<CreateNoteRequest, NoteResponse>(endpoints.notes, dto),
    findAll: () => this.get<NoteResponse[]>(endpoints.notes),
    findOne: (id: string) => this.get<NoteResponse>(`${endpoints.notes}/${id}`),
    update: (id: string, dto: UpdateNoteRequest) =>
      this.patch<UpdateNoteRequest, NoteResponse>(`${endpoints.notes}/${id}`, dto),
    remove: (id: string) => this.delete<undefined, NoteResponse>(`${endpoints.notes}/${id}`),
  };

  public readonly users = {
    findAll: () => this.get<UserResponse[]>(endpoints.users),
    create: (dto: CreateUserRequest) => this.post<CreateUserRequest, UserResponse>(endpoints.users, dto),
    getMe: () => this.get<UserResponse>(`${endpoints.users}/me`),
    updateMe: (dto: UpdateProfileRequest) =>
      this.patch<UpdateProfileRequest, UserResponse>(`${endpoints.users}/me`, dto),
    changePassword: (dto: ChangePasswordRequest) =>
      this.post<ChangePasswordRequest, void>(`${endpoints.users}/me/password`, dto),
    findOne: (id: string) => this.get<UserResponse>(`${endpoints.users}/${id}`),
    update: (id: string, dto: UpdateUserRequest) =>
      this.patch<UpdateUserRequest, UserResponse>(`${endpoints.users}/${id}`, dto),
    remove: (id: string, dto: DeleteUserRequest) =>
      this.delete<DeleteUserRequest, UserResponse>(`${endpoints.users}/${id}`, dto),
    search: (query: string) => this.get<UserSearchResponse[]>(`${endpoints.users}/search/${encodeURIComponent(query)}`),
  };

  public readonly backups = {
    findAll: () => this.get<BackupResponse[]>(endpoints.backups),
    createIncoming: (dto: CreateBackupRequest) =>
      this.post<CreateBackupRequest, BackupResponse>(`${endpoints.backups}/incoming`, dto),
    createOutgoing: (dto: CreateBackupRequest) =>
      this.post<CreateBackupRequest, BackupResponse>(`${endpoints.backups}/outgoing`, dto),
    update: (id: string, dto: UpdateBackupRequest) =>
      this.patch<UpdateBackupRequest, BackupResponse>(`${endpoints.backups}/${id}`, dto),
    trigger: (id: string) => this.post<undefined, BackupResponse>(`${endpoints.backups}/${id}/trigger`),
    remove: (id: string) => this.delete<undefined, BackupResponse>(`${endpoints.backups}/${id}`),
  };

  public readonly gallery = {
    findAll: (dto?: FindGalleryImagesRequest) =>
      this.get<GalleryImagePageResponse>(buildQuery(endpoints.gallery, { ...(dto ?? {}) })),
    getStats: () => this.get<GalleryStatsResponse>(`${endpoints.gallery}/stats`),
    scan: (dto?: GalleryScanRequest) =>
      this.post<GalleryScanRequest, GalleryScanResponse>(`${endpoints.gallery}/scan`, dto),
    getScanStatus: () => this.get<GalleryScanResponse>(`${endpoints.gallery}/scan/status`),
    checkDeviceMedia: (dto: DeviceMediaHashCheckRequest, signal?: AbortSignal) =>
      this.post<DeviceMediaHashCheckRequest, DeviceMediaHashCheckResponse>(
        `${endpoints.gallery}/device-media/check`,
        dto,
        { signal }
      ),
    startDeviceMediaUpload: (dto: DeviceMediaUploadStartRequest, signal?: AbortSignal) =>
      this.post<DeviceMediaUploadStartRequest, DeviceMediaUploadStartResponse>(
        `${endpoints.gallery}/device-media/upload`,
        dto,
        { signal }
      ),
    uploadDeviceMediaChunk: (
      sessionId: string,
      componentId: string,
      offset: number,
      file: ExpoFile,
      options: UploadRequestOptions & { automatic?: boolean } = {}
    ) =>
      this.authenticatedRequest(() => this.uploadDeviceMediaChunkNative(sessionId, componentId, offset, file, options)),
    finalizeDeviceMediaUpload: (sessionId: string, dto: DeviceMediaUploadFinalizeRequest, signal?: AbortSignal) =>
      this.post<DeviceMediaUploadFinalizeRequest, DeviceMediaUploadFinalizeResponse>(
        `${endpoints.gallery}/device-media/upload/${encodeURIComponent(sessionId)}/finalize`,
        dto,
        { signal }
      ),
    cancelDeviceMediaUpload: (sessionId: string, signal?: AbortSignal) =>
      this.delete<undefined, void>(
        `${endpoints.gallery}/device-media/upload/${encodeURIComponent(sessionId)}`,
        undefined,
        { signal }
      ),
  };

  public readonly album = {
    create: (dto: CreateAlbumRequest) => this.post<CreateAlbumRequest, AlbumResponse>(endpoints.album, dto),
    findAll: (dto?: FindAlbumsRequest) => this.get<AlbumResponse[]>(buildQuery(endpoints.album, { ...(dto ?? {}) })),
    syncMembership: (id: string, dto: SyncAlbumMembershipRequest, signal?: AbortSignal) =>
      this.post<SyncAlbumMembershipRequest, SyncAlbumMembershipResponse>(
        `${endpoints.album}/${encodeURIComponent(id)}/sync-membership`,
        dto,
        { signal }
      ),
    search: (query: string, groupId?: string) =>
      this.get<AlbumSearchResponse[]>(buildQuery(`${endpoints.album}/search`, { query, groupId })),
    findOne: (id: string) => this.get<AlbumResponse>(`${endpoints.album}/${id}`),
    addPhotos: (id: string, dto: AddPhotosToAlbumRequest, signal?: AbortSignal) =>
      this.post<AddPhotosToAlbumRequest, AlbumResponse>(`${endpoints.album}/${id}/photos`, dto, { signal }),
    removePhotos: (id: string, dto: RemovePhotosFromAlbumRequest) =>
      this.delete<RemovePhotosFromAlbumRequest, AlbumResponse>(
        `${endpoints.album}/${encodeURIComponent(id)}/photos`,
        dto
      ),
    update: (id: string, dto: UpdateAlbumRequest) =>
      this.patch<UpdateAlbumRequest, AlbumResponse>(`${endpoints.album}/${id}`, dto),
    restore: (id: string) => this.patch<undefined, AlbumResponse>(`${endpoints.album}/${id}/restore`),
    remove: (id: string, dto: DeleteAlbumRequest) =>
      this.delete<DeleteAlbumRequest, AlbumResponse>(`${endpoints.album}/${id}`, dto),
    removeAllTrashed: (dto: DeleteAllTrashedAlbumsRequest = {}) =>
      this.delete<DeleteAllTrashedAlbumsRequest, AlbumBulkActionResponse>(`${endpoints.album}/trash`, dto),
  };

  public readonly photo = {
    findOne: (id: string) => this.get<GalleryImageResponse>(`${endpoints.photo}/${id}`),
    info: (id: string) => this.get<MediaInfoResponse>(`${endpoints.photo}/${id}/info`),
    fileUrl: (id: string, viewerToken?: string) =>
      this.buildApiUrl(buildQuery(`${endpoints.photo}/${encodeURIComponent(id)}/file`, { viewerToken })),
    previewUrl: (id: string, viewerToken?: string) =>
      this.buildApiUrl(buildQuery(`${endpoints.photo}/${encodeURIComponent(id)}/preview`, { viewerToken })),
    viewerToken: (id: string) =>
      this.post<undefined, ViewerTokenResponse>(`${endpoints.photo}/${encodeURIComponent(id)}/viewer-token`),
    download: (id: string) => this.getBlob(`${endpoints.photo}/${encodeURIComponent(id)}/file`),
    downloadText: (id: string) => this.getText(`${endpoints.photo}/${encodeURIComponent(id)}/file`),
    uploadFile: async (
      groupId: string,
      file: FileUploadSource,
      fileName: string,
      options: UploadRequestOptions = {},
      conflict?: UploadConflict
    ) => {
      if (Platform.OS !== 'web' && file instanceof ExpoFile) {
        return this.authenticatedRequest(() => this.uploadGalleryFileNative(groupId, file, options, conflict));
      }
      if (!(file instanceof Blob)) {
        throw new Error('Unsupported upload file');
      }
      return this.postFormDataWithProgress<GalleryImageResponse>(
        endpoints.photo,
        () => {
          const formData = new FormData();
          formData.append('groupId', groupId);
          if (conflict) formData.append('conflict', conflict);
          formData.append('file', file, fileName);
          return formData;
        },
        options
      );
    },
    trashMany: (dto: MediaBulkActionRequest) =>
      this.patch<MediaBulkActionRequest, MediaBulkActionResponse>(`${endpoints.photo}/trash`, dto),
    restoreMany: (dto: MediaBulkActionRequest) =>
      this.patch<MediaBulkActionRequest, MediaBulkActionResponse>(`${endpoints.photo}/restore`, dto),
    restoreAll: (dto: MediaBulkScopeRequest = {}) =>
      this.patch<MediaBulkScopeRequest, MediaBulkActionResponse>(`${endpoints.photo}/restore-all`, dto),
    removeManyPermanently: (dto: MediaBulkActionRequest) =>
      this.delete<MediaBulkActionRequest, MediaBulkActionResponse>(`${endpoints.photo}/permanent`, dto),
    removeAllTrashed: (dto: MediaBulkScopeRequest = {}) =>
      this.delete<MediaBulkScopeRequest, MediaBulkActionResponse>(`${endpoints.photo}/trash`, dto),
    remove: (id: string) => this.delete<undefined, unknown>(`${endpoints.photo}/${id}`),
  };
}
