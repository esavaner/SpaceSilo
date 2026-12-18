import type { UserSearchResponse } from './user.dto';
import type { ApiMessageKey } from '../constants/api';
import { Type } from 'class-transformer';
import {
  ArrayNotEmpty,
  IsArray,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import {
  NonEmptyString,
  NonNegativeInt,
  OptionalBoolean,
  OptionalCount,
  OptionalString,
  QueryStrings,
  PageSize,
  SearchLimit,
  uploadConflicts,
} from './validation';
import { fileSortFields, type FileSort } from '../constants/files';

export type StorageUsage = { count: number; bytes: number };
export type FileStorageStats = { groupId: string; files: StorageUsage; trash: StorageUsage; measuredAt: number };
// Missing measurements must not be presented as zero bytes or partial totals.
export type FileStorageResponse = { groups: FileStorageStats[] | null };

/* ------------------------- Requests -------------------------- */

export type UploadConflict = (typeof uploadConflicts)[number];

export class CreateFileRequest {
  @IsString()
  newPath!: string;

  @NonEmptyString()
  name!: string;

  @NonEmptyString()
  groupId!: string;
}

export class UploadFileRequest extends CreateFileRequest {
  @IsOptional()
  @IsIn(uploadConflicts)
  conflict?: UploadConflict;
}

export class CreateFolderRequest extends CreateFileRequest {}

export class CheckFileRequest extends CreateFileRequest {
  @OptionalBoolean()
  isDirectory?: boolean;
}

export class MoveFileRequest extends CreateFileRequest {
  @NonEmptyString()
  fileUri!: string;

  // groupId identifies the source. Omitting the destination stays in that group.
  @ValidateIf((_, value) => value !== undefined)
  @NonEmptyString()
  destinationGroupId?: string;

  @IsOptional()
  @IsIn(['rename', 'replace'])
  conflict?: 'rename' | 'replace';
}

export class CopyFileRequest extends MoveFileRequest {}

class FilePathRequest {
  @IsString()
  fileUri!: string;

  @NonEmptyString()
  groupId!: string;
}

export class DownloadFileRequest extends FilePathRequest {
  @ValidateIf((_, value) => value !== undefined)
  @IsUUID('4')
  trashId?: string;
}

export class ViewerDownloadFileRequest extends DownloadFileRequest {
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

export class RemoveFileRequest extends FilePathRequest {}

export class FindFileRequest extends DownloadFileRequest {}

export class FindAllFilesItemRequest {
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
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => FindAllFilesItemRequest)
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

/* ------------------------- Responses ------------------------- */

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

export interface FileResponse extends FileEntryResponse {
  md5: string;
}

export interface FileInfoGroupResponse {
  id: string;
  name: string;
  personal?: boolean | null;
  owner: UserSearchResponse;
  access?: string;
}

export interface FileInfoResponse extends FileResponse {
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
  file: FileResponse;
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
