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
import type {
  FindNotesRequest,
  TrashActionRequest,
  TrashPageRequest,
  TrashPageResponse,
  AddGroupMembersRequest,
  ArchiveSelectionRequest,
  AlbumPhotosRequest,
  AlbumResponse,
  AlbumSearchResponse,
  SyncAlbumMembershipRequest,
  SyncAlbumMembershipResponse,
  AuthResponse,
  BackupBrowseResponse,
  BackupRestoreResponse,
  BackupResponse,
  BrowseBackupRequest,
  ChangePasswordRequest,
  CopyFileRequest,
  CreateAlbumRequest,
  CreateBackupRequest,
  CheckFileRequest,
  CreateUserRequest,
  DeleteAlbumRequest,
  UploadFileRequest,
  CreateGroupRequest,
  CreateShareRequest,
  ShareLinkResponse,
  UpdateShareRequest,
  ShareUrlResponse,
  CreateFolderRequest,
  DownloadArchiveRequest,
  DownloadFileRequest,
  FileActionResponse,
  FileInfoResponse,
  FileTransferResponse,
  FileStorageResponse,
  FileUploadCheckResponse,
  FileUploadResponse,
  FileEntryResponse,
  FindAlbumsRequest,
  FindAllFilesRequest,
  FindFileRequest,
  FindGalleryImagesRequest,
  GalleryArchiveEntry,
  GalleryImageResponse,
  GalleryImagePageResponse,
  GalleryTimelineGroup,
  GalleryScanRequest,
  GalleryScanResponse,
  GalleryStatsResponse,
  CommitGalleryTransferRequest,
  GallerySnapshotRequest,
  GalleryTransferReceipt,
  GalleryTransferSnapshot,
  ReadGalleryChunkRequest,
  StartGalleryTransferRequest,
  GroupInviteResponse,
  GroupResponse,
  MoveFileRequest,
  NoteResponse,
  NotificationResponse,
  SetNotificationReadRequest,
  UploadNotificationRequest,
  ChangeCaptureDateRequest,
  MediaBulkActionRequest,
  MediaBulkActionResponse,
  MediaInfoResponse,
  MediaJobResponse,
  StartMediaJobRequest,
  RemoveGroupMemberRequest,
  RemoveFileRequest,
  RestoreBackupRequest,
  SearchFilesRequest,
  SettingsResponse,
  ServerStateResponse,
  SessionResponse,
  CreateNoteRequest,
  UpdateAlbumRequest,
  UpdateBackupRequest,
  UpdateGroupRequest,
  UpdateGroupMemberRequest,
  UpdateNoteRequest,
  UpdateProfileRequest,
  DeleteUserRequest,
  DeviceMediaHashCheckRequest,
  DeviceMediaHashCheckResponse,
  DeviceMediaUploadChunkResponse,
  DeviceMediaUploadFinalizeRequest,
  DeviceMediaUploadFinalizeResponse,
  DeviceMediaUploadStartRequest,
  DeviceMediaUploadStartResponse,
  UpdateUserRequest,
  TransferGroupOwnershipRequest,
  CommitTransferRequest,
  CompleteTransferRequest,
  LocalTransferRequest,
  PrepareTransferEntryRequest,
  ReadTransferChunkRequest,
  StartFileTransferRequest,
  TransferManifestRequest,
  TransferReceipt,
  TransferSession,
  TransferSnapshot,
  WriteTransferChunkRequest,
  UserResponse,
  UserSearchResponse,
  UpdateSettingsRequest,
  UpdateServerStateRequest,
  FileSearchResponse,
  ViewerTokenResponse,
  UploadConflict,
} from '@repo/shared/common';
import { File as ExpoFile, UploadType } from 'expo-file-system';
import { Platform } from 'react-native';

export const endpoints = {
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

  private authPost<T>(path: string, body: unknown) {
    return this.rawRequest<T>(path, { method: 'POST', body: JSON.stringify(body) }, 'auth');
  }

  private async login(email: string, password: string) {
    await this.applyAuthResponse(await this.authPost<AuthResponse>(endpoints.login, { email, password }));
  }

  private setSessionCredentials(result: AuthResponse | null | undefined, errorMessage: string) {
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
    const refreshed = await this.authPost<AuthResponse | null>(endpoints.refresh, { refreshToken });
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
    revokeSession: (id: string) => this.send<void>('DELETE', `${endpoints.sessions}/${encodeURIComponent(id)}`),
  };

  public readonly serverState = {
    get: async () => {
      const state = await this.rawRequest<ServerStateResponse>(endpoints.serverState, { method: 'GET' });
      return this.applyServerState(state);
    },
    update: async (dto: UpdateServerStateRequest) => {
      const state = await this.send<ServerStateResponse>('PATCH', endpoints.serverState, dto);
      return this.applyServerState(state);
    },
  };

  private async applyServerState(state: ServerStateResponse) {
    if (typeof state?.disabled !== 'boolean') throw new Error('Invalid server state response');
    const result = await this.applyServerName(state, 'Invalid server state response');
    this.setServerDisabled(state.disabled);
    return result;
  }

  public readonly settings = {
    get: async () => this.applyServerName(await this.get<SettingsResponse>(endpoints.settings)),
    update: async (dto: UpdateSettingsRequest) =>
      this.applyServerName(await this.send<SettingsResponse>('PATCH', endpoints.settings, dto)),
    mediaJob: () => this.get<MediaJobResponse>(`${endpoints.settings}/media/jobs`),
    hasPreviews: () => this.get<boolean>(`${endpoints.settings}/media/has-previews`),
    startMediaJob: (dto: StartMediaJobRequest) =>
      this.send<MediaJobResponse>('POST', `${endpoints.settings}/media/jobs`, dto),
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
    selection?: DownloadArchiveRequest | ReadGalleryChunkRequest,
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
    dto: ReadTransferChunkRequest | ReadGalleryChunkRequest,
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
    start: (dto: StartFileTransferRequest, signal: AbortSignal) =>
      this.send<TransferSession>('POST', '/files/transfer/start', dto, signal),
    local: (dto: LocalTransferRequest, signal: AbortSignal) =>
      this.send<{ filePath: string }>('POST', '/files/transfer/local', dto, signal),
    snapshot: (dto: TransferManifestRequest, signal: AbortSignal) =>
      this.send<TransferSnapshot>('POST', '/files/transfer/snapshot', dto, signal),
    prepare: (dto: PrepareTransferEntryRequest, signal: AbortSignal) =>
      this.send<{ offset: number }>('POST', '/files/transfer/prepare', dto, signal),
    read: (dto: ReadTransferChunkRequest, signal: AbortSignal) =>
      this.readTransferChunk('/files/transfer/read', dto, signal),
    write: (dto: WriteTransferChunkRequest, body: Blob, signal: AbortSignal) =>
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
    commit: (dto: CommitTransferRequest, signal: AbortSignal) =>
      this.send<TransferReceipt>('POST', '/files/transfer/commit', dto, signal),
    complete: (dto: CompleteTransferRequest, signal: AbortSignal) =>
      this.send<{ moved: boolean }>('POST', '/files/transfer/complete', dto, signal),
  };

  public readonly galleryTransfer = {
    start: (dto: StartGalleryTransferRequest, signal: AbortSignal) =>
      this.send<TransferSession>('POST', '/gallery/transfer/start', dto, signal),
    snapshot: (dto: GallerySnapshotRequest, signal: AbortSignal) =>
      this.send<GalleryTransferSnapshot>('POST', '/gallery/transfer/snapshot', dto, signal),
    read: (dto: ReadGalleryChunkRequest, signal: AbortSignal) =>
      this.readTransferChunk('/gallery/transfer/read', dto, signal),
    prepare: this.fileTransfer.prepare,
    write: this.fileTransfer.write,
    commit: (dto: CommitGalleryTransferRequest, signal: AbortSignal) =>
      this.send<GalleryTransferReceipt>('POST', '/gallery/transfer/commit', dto, signal),
    complete: (dto: CompleteTransferRequest, signal: AbortSignal) =>
      this.send<{ moved: boolean }>('POST', '/gallery/transfer/complete', dto, signal),
  };

  public readonly files = {
    storage: () => this.get<FileStorageResponse>(`${endpoints.files}/storage`),
    refreshStorage: () => this.send<FileStorageResponse>('POST', `${endpoints.files}/storage`),
    info: (dto: FindFileRequest) => this.get<FileInfoResponse>(buildQuery(`${endpoints.files}/info`, { ...dto })),
    findAll: (dto: FindAllFilesRequest) => this.send<FileEntryResponse[]>('POST', `${endpoints.files}/all`, dto),
    checkUpload: (dto: CheckFileRequest, signal?: AbortSignal) =>
      this.send<FileUploadCheckResponse>('POST', `${endpoints.files}/upload-check`, dto, signal),
    search: (dto: SearchFilesRequest) =>
      this.get<FileSearchResponse[]>(buildQuery(`${endpoints.files}/search`, { ...dto })),
    createFile: (
      dto: UploadFileRequest,
      file: FileUploadSource,
      fileName: string,
      options: UploadRequestOptions = {}
    ) =>
      this.uploadFile<FileUploadResponse>(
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
    createFolder: (dto: CreateFolderRequest) => this.send<FileActionResponse>('POST', `${endpoints.files}/folder`, dto),
    move: (dto: MoveFileRequest) => this.send<FileTransferResponse>('PATCH', endpoints.files, dto),
    copy: (dto: CopyFileRequest) => this.send<FileTransferResponse>('POST', `${endpoints.files}/copy`, dto),
    remove: (dto: RemoveFileRequest) => this.send<FileActionResponse>('DELETE', endpoints.files, dto),
    archive: (dto: DownloadArchiveRequest, signal?: AbortSignal) =>
      this.downloadResponse(`${endpoints.files}/archive`, dto, signal),
    archiveOriginals: (dto: ArchiveSelectionRequest, signal: AbortSignal) =>
      this.send<GalleryArchiveEntry[]>('POST', `${endpoints.files}/archive/originals`, dto, signal),
    readArchiveChunk: (dto: ReadGalleryChunkRequest, signal: AbortSignal) =>
      this.downloadResponse(`${endpoints.files}/archive/read`, dto, signal),
    downloadUrl: (dto: DownloadFileRequest, viewerToken?: string) =>
      this.buildApiUrl(buildQuery(`${endpoints.files}/download`, { ...dto, viewerToken })),
    viewerToken: (dto: DownloadFileRequest) =>
      this.send<ViewerTokenResponse>('POST', `${endpoints.files}/viewer-token`, dto),
    download: (dto: DownloadFileRequest) =>
      this.downloadResponse(buildQuery(`${endpoints.files}/download`, { ...dto })),
    downloadText: (dto: DownloadFileRequest) => this.getText(buildQuery(`${endpoints.files}/download`, { ...dto })),
  };

  public readonly notifications = {
    list: () => this.get<NotificationResponse[]>(endpoints.notifications),
    setRead: (dto: SetNotificationReadRequest) => this.send<void>('PATCH', endpoints.notifications, dto),
    upload: (dto: UploadNotificationRequest) => this.send<void>('POST', `${endpoints.notifications}/upload`, dto),
  };

  public readonly shares = {
    create: (dto: CreateShareRequest) => this.send<ShareUrlResponse>('POST', endpoints.shares, dto),
    list: () => this.get<ShareLinkResponse[]>(endpoints.shares),
    update: (id: string, settings: UpdateShareRequest) =>
      this.send<void>('PATCH', `${endpoints.shares}/${encodeURIComponent(id)}`, settings),
    copy: (id: string) => this.send<ShareUrlResponse>('POST', `${endpoints.shares}/${encodeURIComponent(id)}/copy`),
    revoke: (id: string) => this.send<void>('DELETE', `${endpoints.shares}/${encodeURIComponent(id)}`),
  };

  public readonly groups = {
    create: (dto: CreateGroupRequest) => this.send<GroupResponse>('POST', endpoints.groups, dto),
    addMembers: (id: string, dto: AddGroupMembersRequest) =>
      this.send<GroupResponse>('PATCH', `${endpoints.groups}/${id}/add_members`, dto),
    removeMember: (id: string, dto: RemoveGroupMemberRequest) =>
      this.send<GroupResponse>('PATCH', `${endpoints.groups}/${id}/remove_member`, dto),
    update: (id: string, dto: UpdateGroupRequest) =>
      this.send<GroupResponse>('PATCH', `${endpoints.groups}/${id}`, dto),
    updateMember: (id: string, dto: UpdateGroupMemberRequest) =>
      this.send<GroupResponse>('PATCH', `${endpoints.groups}/${id}/update_member`, dto),
    findInvites: () => this.get<GroupInviteResponse[]>(`${endpoints.groups}/invites`),
    respondToInvite: (id: string, action: 'accept' | 'decline') =>
      this.send<GroupInviteResponse>('POST', `${endpoints.groups}/invites/${encodeURIComponent(id)}/${action}`),
    leave: (id: string) => this.send<GroupResponse>('POST', `${endpoints.groups}/${encodeURIComponent(id)}/leave`),
    transferOwnership: (id: string, dto: TransferGroupOwnershipRequest) =>
      this.send<GroupResponse>('POST', `${endpoints.groups}/${encodeURIComponent(id)}/transfer_ownership`, dto),
    findUserGroups: () => this.get<GroupResponse[]>(endpoints.groups),
    findAll: () => this.get<GroupResponse[]>(`${endpoints.groups}/all`),
    findOne: (id: string) => this.get<GroupResponse>(`${endpoints.groups}/${id}`),
    remove: (id: string) => this.send<GroupResponse>('DELETE', `${endpoints.groups}/${id}`),
  };

  public readonly trash = {
    page: (dto: TrashPageRequest) => this.send<TrashPageResponse>('POST', '/trash/page', dto),
    change: (dto: TrashActionRequest) => this.send<{ count: number; renamed?: number }>('PATCH', '/trash', dto),
  };

  public readonly notes = {
    create: (dto: CreateNoteRequest) => this.send<NoteResponse>('POST', endpoints.notes, dto),
    findTrashed: (id: string) => this.get<NoteResponse>(`${endpoints.notes}/${id}/trash`),
    findAll: (dto: FindNotesRequest) => this.get<NoteResponse[]>(buildQuery(endpoints.notes, { ...dto })),
    update: (id: string, dto: UpdateNoteRequest) => this.send<NoteResponse>('PATCH', `${endpoints.notes}/${id}`, dto),
    remove: (id: string) => this.send<NoteResponse>('DELETE', `${endpoints.notes}/${id}`),
  };

  public readonly users = {
    findAll: () => this.get<UserResponse[]>(endpoints.users),
    create: (dto: CreateUserRequest) => this.send<UserResponse>('POST', endpoints.users, dto),
    getMe: () => this.get<UserResponse>(`${endpoints.users}/me`),
    updateMe: (dto: UpdateProfileRequest) => this.send<UserResponse>('PATCH', `${endpoints.users}/me`, dto),
    changePassword: (dto: ChangePasswordRequest) => this.send<void>('POST', `${endpoints.users}/me/password`, dto),
    findOne: (id: string) => this.get<UserResponse>(`${endpoints.users}/${id}`),
    update: (id: string, dto: UpdateUserRequest) => this.send<UserResponse>('PATCH', `${endpoints.users}/${id}`, dto),
    remove: (id: string, dto: DeleteUserRequest) => this.send<UserResponse>('DELETE', `${endpoints.users}/${id}`, dto),
    search: (query: string) => this.get<UserSearchResponse[]>(`${endpoints.users}/search/${encodeURIComponent(query)}`),
  };

  public readonly backups = {
    findAll: () => this.get<BackupResponse[]>(endpoints.backups),
    createIncoming: (dto: CreateBackupRequest) =>
      this.send<BackupResponse>('POST', `${endpoints.backups}/incoming`, dto),
    createOutgoing: (dto: CreateBackupRequest) =>
      this.send<BackupResponse>('POST', `${endpoints.backups}/outgoing`, dto),
    update: (id: string, dto: UpdateBackupRequest) =>
      this.send<BackupResponse>('PATCH', `${endpoints.backups}/${encodeURIComponent(id)}`, dto),
    trigger: (id: string) =>
      this.send<BackupResponse>('POST', `${endpoints.backups}/${encodeURIComponent(id)}/trigger`),
    remove: (id: string) => this.send<{ unlinked: true }>('DELETE', `${endpoints.backups}/${encodeURIComponent(id)}`),
    browse: (id: string, dto: BrowseBackupRequest, signal?: AbortSignal) =>
      this.send<BackupBrowseResponse>('POST', `${endpoints.backups}/${encodeURIComponent(id)}/browse`, dto, signal),
    restore: (id: string, dto: RestoreBackupRequest) =>
      this.send<BackupRestoreResponse>('POST', `${endpoints.backups}/${encodeURIComponent(id)}/restore`, dto),
  };

  public readonly gallery = {
    timeline: (dto: FindGalleryImagesRequest, signal?: AbortSignal) =>
      this.get<GalleryTimelineGroup[]>(buildQuery(`${endpoints.gallery}/timeline`, { ...dto }), signal),
    findAll: (dto?: FindGalleryImagesRequest, signal?: AbortSignal) =>
      this.get<GalleryImagePageResponse>(buildQuery(endpoints.gallery, { ...dto }), signal),
    getStats: () => this.get<GalleryStatsResponse>(`${endpoints.gallery}/stats`),
    scan: (dto?: GalleryScanRequest) => this.send<GalleryScanResponse>('POST', `${endpoints.gallery}/scan`, dto),
    getScanStatus: () => this.get<GalleryScanResponse>(`${endpoints.gallery}/scan/status`),
    checkDeviceMedia: (dto: DeviceMediaHashCheckRequest, signal?: AbortSignal) =>
      this.send<DeviceMediaHashCheckResponse>('POST', `${endpoints.gallery}/device-media/check`, dto, signal),
    startDeviceMediaUpload: (dto: DeviceMediaUploadStartRequest, signal?: AbortSignal) =>
      this.send<DeviceMediaUploadStartResponse>('POST', `${endpoints.gallery}/device-media/upload`, dto, signal),
    uploadDeviceMediaChunk: (
      sessionId: string,
      componentId: string,
      offset: number,
      file: ExpoFile,
      options: UploadRequestOptions & { automatic?: boolean; direct?: boolean } = {}
    ) =>
      this.uploadNative<DeviceMediaUploadChunkResponse>(
        `${endpoints.gallery}/device-media/upload/${encodeURIComponent(sessionId)}/${options.direct ? 'components' : 'chunks'}/${encodeURIComponent(componentId)}`,
        file,
        { offset: String(offset) },
        options,
        options.direct ? 'component' : 'chunk'
      ),
    finalizeDeviceMediaUpload: (sessionId: string, dto: DeviceMediaUploadFinalizeRequest, signal?: AbortSignal) =>
      this.send<DeviceMediaUploadFinalizeResponse>(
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
    create: (dto: CreateAlbumRequest) => this.send<AlbumResponse>('POST', endpoints.album, dto),
    findAll: (dto?: FindAlbumsRequest) => this.get<AlbumResponse[]>(buildQuery(endpoints.album, { ...dto })),
    syncMembership: (id: string, dto: SyncAlbumMembershipRequest, signal?: AbortSignal) =>
      this.send<SyncAlbumMembershipResponse>(
        'POST',
        `${endpoints.album}/${encodeURIComponent(id)}/sync-membership`,
        dto,
        signal
      ),
    search: (query: string, groupId?: string) =>
      this.get<AlbumSearchResponse[]>(buildQuery(`${endpoints.album}/search`, { query, groupId })),
    addPhotos: (id: string, dto: AlbumPhotosRequest, signal?: AbortSignal) =>
      this.send<AlbumResponse>('POST', `${endpoints.album}/${id}/photos`, dto, signal),
    removePhotos: (id: string, dto: AlbumPhotosRequest) =>
      this.send<AlbumResponse>('DELETE', `${endpoints.album}/${encodeURIComponent(id)}/photos`, dto),
    update: (id: string, dto: UpdateAlbumRequest) => this.send<AlbumResponse>('PATCH', `${endpoints.album}/${id}`, dto),
    remove: (id: string, dto: DeleteAlbumRequest) =>
      this.send<AlbumResponse>('DELETE', `${endpoints.album}/${id}`, dto),
  };

  public readonly photo = {
    thumbnailUrl: (id: string) => this.buildApiUrl(`${mediaPath(id)}/thumbnail`),
    info: (id: string, signal?: AbortSignal) => this.get<MediaInfoResponse>(`${endpoints.photo}/${id}/info`, signal),
    changeCaptureDate: (dto: ChangeCaptureDateRequest) =>
      this.send<{ count: number }>('PATCH', `${endpoints.photo}/capture-date`, dto),
    fileUrl: (id: string, viewerToken?: string, fileId?: string) =>
      this.buildApiUrl(buildQuery(`${mediaPath(id, fileId)}/file`, { viewerToken })),
    previewUrl: (id: string, revision?: number, viewerToken?: string) =>
      this.buildApiUrl(
        buildQuery(`${endpoints.photo}/${encodeURIComponent(id)}/preview`, { v: revision, viewerToken })
      ),
    viewerToken: (id: string, fileId?: string) =>
      this.send<ViewerTokenResponse>('POST', `${mediaPath(id, fileId)}/viewer-token`),
    download: (id: string, fileId?: string) => this.downloadResponse(`${mediaPath(id, fileId)}/file`),
    downloadText: (id: string, fileId?: string) => this.getText(`${mediaPath(id, fileId)}/file`),
    uploadFile: (
      groupId: string,
      file: FileUploadSource,
      fileName: string,
      options: UploadRequestOptions = {},
      conflict?: UploadConflict
    ) =>
      this.uploadFile<GalleryImageResponse>(
        endpoints.photo,
        { groupId, ...(conflict ? { conflict } : {}) },
        file,
        fileName,
        options
      ),
    trashMany: (dto: MediaBulkActionRequest) =>
      this.send<MediaBulkActionResponse>('PATCH', `${endpoints.photo}/trash`, dto),
  };
}
