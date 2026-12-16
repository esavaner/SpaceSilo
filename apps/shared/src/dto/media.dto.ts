import { ArrayNotEmpty, IsDateString, IsIn, IsInt, IsOptional, Matches, ValidateIf } from 'class-validator';
import { NonEmptyString, OptionalStrings, StringArray, uploadConflicts } from './validation';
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

export interface MediaBulkActionResponse {
  action: 'trash' | 'restore' | 'delete-permanently';
  photoIds: string[];
  scope: 'selected' | 'all';
  status: 'success';
  count: number;
}

export interface MediaFileInfoResponse {
  id: string;
  originalName: string;
  extension: string;
  mimeType?: string;
  size: number;
  hash: string;

  // Relative to the storage root.
  path: string;
  displayable: boolean;
  isMain: boolean;
  available: boolean;
  modifiedAt?: Date | null;
  createdAt: Date;
  width?: number;
  height?: number;
  duration?: number;
  camera?: string;
  lens?: string;
  iso?: number;
  aperture?: number;
  exposureTime?: number;
  focalLength?: number;
  latitude?: number;
  longitude?: number;
}

export interface MediaInfoResponse {
  previewRevision?: number;
  id: string;
  groupId: string;
  groupName: string;
  access: string;
  capturedAt?: Date | null;
  createdAt: Date;
  deletedAt?: Date | null;

  // The main file comes first, then sidecars in the order they were added.
  files: MediaFileInfoResponse[];
}
