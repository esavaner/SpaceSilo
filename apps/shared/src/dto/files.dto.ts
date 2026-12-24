import type { UserSearchResponse } from './user.dto';
import type { GroupAccessRequirement } from '../constants/common';
import type { ApiMessageKey } from '../constants/api';
import { Type } from 'class-transformer';
import { ArrayNotEmpty, IsIn, IsOptional, IsString, IsUUID } from 'class-validator';
import {
  IfProvided,
  NestedArray,
  NonEmptyString,
  NonNegativeInt,
  OptionalBoolean,
  OptionalCount,
  OptionalString,
  PageSize,
  QueryStrings,
  SearchLimit,
  OptionalConflict,
  type UploadConflict,
} from './validation';
import { fileSortFields, type FileSort } from '../constants/files';

export type StorageUsage = { count: number; bytes: number };
export type GroupStorage = { groupId: string; files: StorageUsage; trash: StorageUsage };
export type FileStorageStats = GroupStorage & { measuredAt: number };
// Missing measurements must not be presented as zero bytes or partial totals.
export type FileStorageResponse = { groups: FileStorageStats[] | null };

export type { UploadConflict };

export class CreateEntryRequest {
  @IsString()
  newPath!: string;

  @NonEmptyString()
  name!: string;

  @NonEmptyString()
  groupId!: string;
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

  // groupId identifies the source. Omitting the destination stays in that group.
  @IfProvided()
  @NonEmptyString()
  destinationGroupId?: string;

  @IsOptional()
  @IsIn(['rename', 'replace'])
  conflict?: 'rename' | 'replace';
}

export class FilePathRequest {
  @IsString()
  fileUri!: string;

  @NonEmptyString()
  groupId!: string;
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
  groupId!: string;

  // Group-relative paths in Files or media IDs in Gallery.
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
  groupId!: string;

  @OptionalString()
  path?: string;

  @IsOptional()
  @Type(() => Number)
  @NonNegativeInt()
  take?: number;

  @IsOptional()
  @Type(() => Number)
  @NonNegativeInt()
  skip?: number;
}

export class FindAllFilesRequest {
  @NestedArray(() => FindAllFilesItemRequest)
  items!: FindAllFilesItemRequest[];

  // Applied across all requested groups after any per-folder limits.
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

export class SearchFilesRequest {
  @NonEmptyString()
  query!: string;

  @QueryStrings()
  groupIds?: string[];

  @SearchLimit()
  limit?: number;
}

export interface FileSearchResponse {
  name: string;
  uri: string;
  isDirectory: boolean;
  groupId: string;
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

interface FileInfoGroupResponse {
  id: string;
  name: string;
  personal: boolean;
  owner: UserSearchResponse;
  access: GroupAccessRequirement;
}

export interface FileInfoResponse extends FileEntryResponse {
  md5: string;
  createdAt: Date;
  group: FileInfoGroupResponse;
}

export interface FileActionResponse {
  message: ApiMessageKey;
  filePath?: string;
  folderDir?: string;
}

export type FileTransferResponse = {
  groupId: string;
  fileUri: string;
  destinationGroupId: string;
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
