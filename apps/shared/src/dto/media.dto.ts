import {
  IsArray,
  IsBoolean,
  IsDate,
  IsDateString,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Min,
} from 'class-validator';
import {
  NonEmptyString,
  NonNegativeInt,
  OptionalDate,
  OptionalString,
  StringArray,
  uploadConflicts,
} from './validation';
import type { UploadConflict } from './files.dto';

/* ------------------------- Requests -------------------------- */

export class UploadMediaRequest {
  @IsOptional()
  @NonEmptyString()
  groupId?: string;

  @IsOptional()
  @IsDateString()
  capturedAt?: string;

  @IsOptional()
  @IsIn(uploadConflicts)
  conflict?: UploadConflict;
}

export class MediaBulkActionRequest {
  @StringArray()
  photoIds!: string[];
}

export class MediaBulkScopeRequest {
  @IsOptional()
  @StringArray()
  groupIds?: string[];
}

/* ------------------------- Responses ------------------------- */

export class MediaBulkActionResponse {
  @IsString()
  action!: 'trash' | 'restore' | 'delete-permanently';

  @StringArray()
  photoIds!: string[];

  @IsString()
  scope!: 'selected' | 'all';

  @IsString()
  status!: 'success';

  @NonNegativeInt()
  count!: number;
}

export class MediaFileInfoResponse {
  @IsString()
  id!: string;

  @IsString()
  originalName!: string;

  @IsString()
  extension!: string;

  @OptionalString()
  mimeType?: string;

  @NonNegativeInt()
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

  @OptionalString()
  camera?: string;

  @OptionalString()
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

  @OptionalDate()
  capturedAt?: Date | null;

  @IsDate()
  createdAt!: Date;

  @OptionalDate()
  deletedAt?: Date | null;

  // The main file comes first, then sidecars in the order they were added.
  @IsArray()
  files!: MediaFileInfoResponse[];
}
