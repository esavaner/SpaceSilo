import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsDate,
  IsDefined,
  IsInt,
  IsIn,
  IsOptional,
  IsString,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import { NonEmptyString, NonNegativeInt, OptionalBoolean, OptionalString, uploadConflicts } from './validation';
import { fileSortFields, type FileSort } from '../constants/files';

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

export class MoveFileRequest extends CreateFileRequest {
  @NonEmptyString()
  fileUri!: string;
}

export class CopyFileRequest extends MoveFileRequest {}

export class DownloadFileRequest {
  @IsString()
  fileUri!: string;

  @NonEmptyString()
  groupId!: string;
}

export class ViewerDownloadFileRequest extends DownloadFileRequest {
  @OptionalString()
  viewerToken?: string;
}

export class RemoveFileRequest extends DownloadFileRequest {}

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
  @IsOptional()
  @NonNegativeInt()
  skip?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(200)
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

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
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

export class FileEntryResponse {
  @IsString()
  name!: string;

  @IsString()
  uri!: string;

  @IsOptional()
  size?: number;

  @IsDate()
  modificationTime!: Date;

  @IsBoolean()
  isDirectory!: boolean;

  @IsString()
  groupId!: string;

  @OptionalString()
  type?: string;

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
  message!: string;

  @OptionalString()
  filePath?: string;

  @OptionalString()
  folderDir?: string;
}

export class FileUploadResponse {
  @IsString()
  message!: string;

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
