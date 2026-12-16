import type { ApiMessageKey } from '../constants/api';
import { Transform, Type } from 'class-transformer';
import {
  ArrayNotEmpty,
  IsArray,
  IsBoolean,
  IsDate,
  IsDefined,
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
  OptionalStrings,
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

export class DownloadArchiveRequest {
  @NonEmptyString()
  groupId!: string;

  @IsIn(['files', 'gallery'])
  source!: 'files' | 'gallery';

  // Group-relative paths in Files or media IDs in Gallery.
  @ArrayNotEmpty()
  @IsString({ each: true })
  items!: string[];
}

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

  @Transform(({ value }) => (value === undefined || Array.isArray(value) ? value : [value]))
  @OptionalStrings()
  groupIds?: string[];

  @SearchLimit()
  limit?: number;
}

/* ------------------------- Responses ------------------------- */

export class FileSearchResponse {
  @IsString()
  name!: string;

  @IsString()
  uri!: string;

  @IsBoolean()
  isDirectory!: boolean;

  @IsString()
  groupId!: string;

  @OptionalString()
  type?: string;
}

export class FileEntryResponse extends FileSearchResponse {
  @IsOptional()
  size?: number;

  @IsDate()
  modificationTime!: Date;

  @OptionalString()
  mimeType?: string;
}

export class FileResponse extends FileEntryResponse {
  @IsString()
  md5!: string;
}

export class FileInfoOwnerResponse {
  @IsString()
  id!: string;

  @IsString()
  email!: string;

  @OptionalString()
  name?: string | null;
}

export class FileInfoGroupResponse {
  @IsString()
  id!: string;

  @IsString()
  name!: string;

  @OptionalBoolean()
  personal?: boolean | null;

  @ValidateNested()
  @Type(() => FileInfoOwnerResponse)
  owner!: FileInfoOwnerResponse;

  @OptionalString()
  access?: string;
}

export class FileInfoResponse extends FileResponse {
  @IsDate()
  createdAt!: Date;

  @ValidateNested()
  @Type(() => FileInfoGroupResponse)
  group!: FileInfoGroupResponse;
}

export class FileActionResponse {
  @IsString()
  message!: ApiMessageKey;

  @OptionalString()
  filePath?: string;

  @OptionalString()
  folderDir?: string;
}

export type FileTransferResponse = {
  groupId: string;
  fileUri: string;
  destinationGroupId: string;
  filePath: string;
  message: 'api.filesCopySuccess' | 'api.filesMoveSuccess';
};

export class FileUploadResponse {
  @IsString()
  message!: ApiMessageKey;

  @NonEmptyString()
  filePath!: string;

  @IsDefined()
  @ValidateNested()
  @Type(() => FileResponse)
  file!: FileResponse;

  @IsBoolean()
  skipped!: boolean;
}

export class FileUploadCheckResponse {
  @IsBoolean()
  collision!: boolean;

  @NonEmptyString()
  suggestedName!: string;

  @IsBoolean()
  canReplace!: boolean;
}

export class ViewerTokenResponse {
  @IsString()
  token!: string;
}
