import type { UserSearchResponse } from './user.dto';
import type { ShelfAccessRequirement } from '../constants/common';
import type { ApiMessageKey } from '../constants/api';
import { ArrayNotEmpty, IsIn, IsOptional, IsString, IsUUID } from 'class-validator';
import {
  IfProvided,
  NestedArray,
  NonEmptyString,
  OptionalBoolean,
  OptionalCount,
  OptionalString,
  PageSize,
  QueryStrings,
  SearchRequest,
  OptionalConflict,
  type UploadConflict,
} from './validation';
import { fileSortFields, type FileSort } from '../constants/files';

export type StorageUsage = { count: number; bytes: number };
export type ShelfStorage = { shelfId: string; files: StorageUsage; trash: StorageUsage };
export type FileStorageStats = ShelfStorage & { measuredAt: number };
type BackupStorage = StorageUsage & { measuredAt: number };
export type BackupStorageStats =
  | { status: 'ready' | 'stale'; usage: BackupStorage }
  | { status: 'calculating'; usage: BackupStorage | null }
  | { status: 'unmeasured' | 'unavailable'; usage: null };
// Missing measurements must not be presented as zero bytes or partial totals.
export type FileStorageResponse = { shelves: FileStorageStats[] | null; backups?: BackupStorageStats };

export type { UploadConflict };

export class CreateEntryRequest {
  @IsString()
  newPath!: string;

  @NonEmptyString()
  name!: string;

  @NonEmptyString()
  shelfId!: string;
}

export class UploadFileRequest extends CreateEntryRequest {
  @OptionalConflict()
  conflict?: UploadConflict;
}

export class CheckFileRequest extends CreateEntryRequest {
  @OptionalBoolean()
  isDirectory?: boolean;
}

export class MoveOrCopyFileRequest extends CreateEntryRequest {
  @NonEmptyString()
  fileUri!: string;

  // The destination defaults to the source shelf identified by shelfId.
  @IfProvided()
  @NonEmptyString()
  destinationShelfId?: string;

  @IsOptional()
  @IsIn(['rename', 'replace'])
  conflict?: 'rename' | 'replace';
}

export class FilePathRequest {
  @IsString()
  fileUri!: string;

  @NonEmptyString()
  shelfId!: string;
}

export class FileLookupRequest extends FilePathRequest {
  @IfProvided()
  @IsUUID('4')
  trashId?: string;
}

export class ViewerDownloadFileRequest extends FileLookupRequest {
  @OptionalString()
  viewerToken?: string;
}

export class ArchiveSelectionRequest {
  @NonEmptyString()
  shelfId!: string;

  // Shelf-relative paths in Files or media IDs in Gallery.
  @ArrayNotEmpty()
  @IsString({ each: true })
  items!: string[];
}

export class DownloadArchiveRequest extends ArchiveSelectionRequest {
  @IsIn(['files', 'gallery'])
  source!: 'files' | 'gallery';
}

export type GalleryArchiveEntry = {
  mediaId: string;
  fileId: string;
  name: string;
  size: number;
  sha256: string;
  modifiedAt: Date | null;
};

class FindAllFilesItemRequest {
  @NonEmptyString()
  shelfId!: string;

  @OptionalString()
  path?: string;

  @OptionalCount()
  take?: number;

  @OptionalCount()
  skip?: number;
}

export class FindAllFilesRequest {
  @NestedArray(() => FindAllFilesItemRequest)
  items!: FindAllFilesItemRequest[];

  // Applied across all requested shelves after any per-folder limits.
  @OptionalCount()
  skip?: number;

  @PageSize()
  take?: number;

  @IsOptional()
  @IsIn(fileSortFields)
  sort?: FileSort['sort'];

  @IsOptional()
  @IsIn([1, -1])
  order?: FileSort['order'];

  @OptionalBoolean()
  directoriesOnly?: boolean;
}

export class SearchFilesRequest extends SearchRequest {
  @QueryStrings()
  shelfIds?: string[];
}

export interface FileSearchResponse {
  name: string;
  uri: string;
  isDirectory: boolean;
  shelfId: string;
  type?: string;
}

export interface FileEntryResponse extends FileSearchResponse {
  size?: number;
  modificationTime: Date;
  // An opaque identity for a listed entry that may wait in a transfer queue.
  version?: string;
  mimeType?: string;
}

export interface FileViewerResponse extends FileEntryResponse {
  token?: string;
}

interface FileInfoShelfResponse {
  id: string;
  name: string;
  personal: boolean;
  owner: UserSearchResponse;
  access: ShelfAccessRequirement;
}

export interface FileInfoResponse extends FileEntryResponse {
  md5: string;
  createdAt: Date;
  shelf: FileInfoShelfResponse;
}

export interface FileActionResponse {
  message: ApiMessageKey;
  folderDir?: string;
}

export type FileTransferResponse = {
  shelfId: string;
  fileUri: string;
  destinationShelfId: string;
  filePath: string;
  message: 'api.filesCopySuccess' | 'api.filesMoveSuccess';
};

export interface FileUploadResponse {
  message: ApiMessageKey;
  filePath: string;
  file: FileEntryResponse;
  skipped: boolean;
}

export interface FileUploadCheckResponse {
  collision: boolean;
  suggestedName: string;
  canReplace: boolean;
}

export interface ViewerTokenResponse {
  token: string;
}
