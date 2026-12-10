import {
  IsArray,
  IsBoolean,
  IsDate,
  IsDateString,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Min,
} from 'class-validator';
import type { UploadConflict } from './files.dto';

/* ------------------------- Requests -------------------------- */

export class UploadMediaRequest {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  groupId?: string;

  @IsOptional()
  @IsDateString()
  capturedAt?: string;

  @IsOptional()
  @IsIn(['rename', 'replace', 'skip'])
  conflict?: UploadConflict;
}

export class MediaBulkActionRequest {
  @IsArray()
  @IsString({ each: true })
  photoIds!: string[];
}

export class MediaBulkScopeRequest {
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  groupIds?: string[];
}

/* ------------------------- Responses ------------------------- */

export class MediaBulkActionResponse {
  @IsString()
  action!: 'trash' | 'restore' | 'delete-permanently';

  @IsArray()
  @IsString({ each: true })
  photoIds!: string[];

  @IsString()
  scope!: 'selected' | 'all';

  @IsString()
  status!: 'success';

  @IsInt()
  @Min(0)
  count!: number;
}

export class MediaFileInfoResponse {
  @IsString()
  id!: string;

  @IsString()
  originalName!: string;

  @IsString()
  extension!: string;

  @IsOptional()
  @IsString()
  mimeType?: string;

  @IsInt()
  @Min(0)
  size!: number;

  @IsString()
  hash!: string;

  // Relative to the storage root.
  @IsString()
  path!: string;

  @IsBoolean()
  displayable!: boolean;

  @IsBoolean()
  isMain!: boolean;

  @IsDate()
  createdAt!: Date;

  @IsOptional()
  @IsInt()
  width?: number;

  @IsOptional()
  @IsInt()
  height?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  duration?: number;

  @IsOptional()
  @IsString()
  camera?: string;

  @IsOptional()
  @IsString()
  lens?: string;

  @IsOptional()
  @IsNumber()
  iso?: number;

  @IsOptional()
  @IsNumber()
  aperture?: number;

  @IsOptional()
  @IsNumber()
  exposureTime?: number;

  @IsOptional()
  @IsNumber()
  focalLength?: number;

  @IsOptional()
  @IsNumber()
  latitude?: number;

  @IsOptional()
  @IsNumber()
  longitude?: number;
}

export class MediaInfoResponse {
  @IsString()
  id!: string;

  @IsString()
  groupId!: string;

  @IsString()
  groupName!: string;

  @IsOptional()
  @IsDate()
  capturedAt?: Date | null;

  @IsDate()
  createdAt!: Date;

  @IsOptional()
  @IsDate()
  deletedAt?: Date | null;

  // The main file comes first, then sidecars in the order they were added.
  @IsArray()
  files!: MediaFileInfoResponse[];
}
