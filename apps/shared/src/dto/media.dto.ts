import {
  ArrayNotEmpty,
  IsArray,
  IsBoolean,
  IsDate,
  IsDateString,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Min,
  ValidateIf,
} from 'class-validator';
import {
  NonEmptyString,
  NonNegativeInt,
  OptionalDate,
  OptionalNumber,
  OptionalString,
  OptionalStrings,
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

export class ChangeCaptureDateRequest {
  @ArrayNotEmpty()
  @StringArray()
  photoIds!: string[];

  @ValidateIf((_, value) => value !== undefined)
  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}T.*(Z|[+-]\d{2}:\d{2})$/)
  capturedAt?: string;

  @ValidateIf((_, value) => value !== undefined)
  @IsInt()
  offsetMinutes?: number;
}

export class MediaBulkScopeRequest {
  @OptionalStrings()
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

  @IsBoolean()
  available!: boolean;

  @OptionalDate()
  modifiedAt?: Date | null;

  @IsDate()
  createdAt!: Date;

  @IsOptional()
  @IsInt()
  width?: number;

  @IsOptional()
  @IsInt()
  height?: number;

  @OptionalNumber()
  @Min(0)
  duration?: number;

  @OptionalString()
  camera?: string;

  @OptionalString()
  lens?: string;

  @OptionalNumber()
  iso?: number;

  @OptionalNumber()
  aperture?: number;

  @OptionalNumber()
  exposureTime?: number;

  @OptionalNumber()
  focalLength?: number;

  @OptionalNumber()
  latitude?: number;

  @OptionalNumber()
  longitude?: number;
}

export class MediaInfoResponse {
  @IsOptional()
  @NonNegativeInt()
  previewRevision?: number;

  @IsString()
  id!: string;

  @IsString()
  groupId!: string;

  @IsString()
  groupName!: string;

  @IsString()
  access!: string;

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
