import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsDate,
  IsDefined,
  IsInt,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import { fileSortFields, type FileSort } from '../constants/files';

/* ------------------------- Requests -------------------------- */

export type UploadConflict = 'rename' | 'replace' | 'skip';

export class CreateFileRequest {
  @IsString()
  newPath!: string;

  @IsString()
  @IsNotEmpty()
  name!: string;

  @IsString()
  @IsNotEmpty()
  groupId!: string;
}

export class UploadFileRequest extends CreateFileRequest {
  @IsOptional()
  @IsIn(['rename', 'replace', 'skip'])
  conflict?: UploadConflict;
}

export class CreateFolderRequest extends CreateFileRequest {}

export class MoveFileRequest extends CreateFileRequest {
  @IsString()
  @IsNotEmpty()
  fileUri!: string;
}

export class CopyFileRequest extends MoveFileRequest {}

export class DownloadFileRequest {
  @IsString()
  fileUri!: string;

  @IsString()
  @IsNotEmpty()
  groupId!: string;
}

export class ViewerDownloadFileRequest extends DownloadFileRequest {
  @IsOptional()
  @IsString()
  viewerToken?: string;
}

export class RemoveFileRequest extends DownloadFileRequest {}

export class FindFileRequest extends DownloadFileRequest {}

export class FindAllFilesItemRequest {
  @IsString()
  @IsNotEmpty()
  groupId!: string;

  @IsOptional()
  @IsString()
  path?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  take?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  skip?: number;
}

export class FindAllFilesRequest {
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => FindAllFilesItemRequest)
  items!: FindAllFilesItemRequest[];

  // Applied across all requested groups after any per-folder limits.
  @IsOptional()
  @IsInt()
  @Min(0)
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

  @IsOptional()
  @IsBoolean()
  directoriesOnly?: boolean;
}

export class SearchFilesRequest {
  @IsString()
  @IsNotEmpty()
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

  @IsOptional()
  @IsString()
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

  @IsOptional()
  @IsString()
  type?: string;

  @IsOptional()
  @IsString()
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

  @IsOptional()
  @IsString()
  name?: string | null;
}

export class FileInfoGroupResponse {
  @IsString()
  id!: string;

  @IsString()
  name!: string;

  @IsOptional()
  @IsBoolean()
  personal?: boolean | null;

  @ValidateNested()
  @Type(() => FileInfoOwnerResponse)
  owner!: FileInfoOwnerResponse;

  @IsOptional()
  @IsString()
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

  @IsOptional()
  @IsString()
  filePath?: string;

  @IsOptional()
  @IsString()
  folderDir?: string;
}

export class FileUploadResponse {
  @IsString()
  message!: string;

  @IsString()
  @IsNotEmpty()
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

  @IsString()
  @IsNotEmpty()
  suggestedName!: string;

  @IsBoolean()
  canReplace!: boolean;
}

export class ViewerTokenResponse {
  @IsString()
  token!: string;
}
