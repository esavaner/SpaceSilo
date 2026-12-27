import { ArrayNotEmpty, IsDateString, IsInt, IsOptional, Matches } from 'class-validator';
import { IfProvided, OptionalConflict, OptionalNonEmptyString, StringArray } from './validation';
import type { UploadConflict } from './files.dto';
import type { ShelfAccessRequirement } from '../constants/common';

export class UploadMediaRequest {
  @OptionalNonEmptyString()
  shelfId?: string;

  // Expo sends the local multipart filename even when a companion follows a renamed photo.
  @OptionalNonEmptyString()
  name?: string;

  @IsOptional()
  @IsDateString()
  capturedAt?: string;

  @OptionalConflict()
  conflict?: UploadConflict;
}

export class PhotoSelectionRequest {
  @StringArray()
  photoIds!: string[];
}

export class ChangeCaptureDateRequest {
  @ArrayNotEmpty()
  @StringArray()
  photoIds!: string[];

  @IfProvided()
  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}T.*(Z|[+-]\d{2}:\d{2})$/)
  capturedAt?: string;

  @IfProvided()
  @IsInt()
  offsetMinutes?: number;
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
  shelfId: string;
  shelfName: string;
  access: ShelfAccessRequirement;
  capturedAt?: Date | null;
  createdAt: Date;
  deletedAt?: Date | null;

  // The main file comes first, then sidecars in the order they were added.
  files: MediaFileInfoResponse[];
}
