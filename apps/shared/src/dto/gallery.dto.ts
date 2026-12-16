import type { ApiMessageKey } from '../constants/api';
import type { StorageUsage } from './files.dto';
import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayNotEmpty,
  IsArray,
  IsBoolean,
  IsDate,
  IsIn,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  Min,
} from 'class-validator';
import {
  NonNegativeInt,
  OptionalBoolean,
  OptionalCount,
  OptionalDate,
  OptionalNumber,
  OptionalString,
  PageSize,
  StringArray,
} from './validation';
import {
  galleryItemTypes,
  galleryScanModes,
  galleryScanPhases,
  galleryScanStatuses,
  galleryViewModes,
  type GalleryItemType,
  type GalleryScanMode,
  type GalleryScanPhase,
  type GalleryScanStatus,
  type GalleryViewMode,
} from '../constants/gallery';

export * from '../constants/gallery';

/* ------------------------- Requests -------------------------- */

const AsArray = () => Transform(({ value }) => (value === undefined || Array.isArray(value) ? value : [value]));

export class FindGalleryImagesRequest {
  @IsOptional()
  @AsArray()
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(60)
  @IsString({ each: true })
  itemIds?: string[];

  @OptionalCount()
  skip?: number;

  @PageSize()
  take?: number;

  @OptionalString()
  parentAlbumId?: string | null;

  @IsOptional()
  @IsIn(galleryViewModes)
  viewMode?: GalleryViewMode;

  @OptionalBoolean()
  trash?: boolean;

  @IsOptional()
  @AsArray()
  @StringArray()
  groupIds?: string[];

  @IsOptional()
  @AsArray()
  @StringArray()
  excludedGroupIds?: string[];
}

export class GalleryScanRequest {
  @IsOptional()
  @IsIn(galleryScanModes)
  mode?: GalleryScanMode;

  @IsOptional()
  @Transform(({ obj, key }) => (obj as Record<string, unknown>)[key])
  @IsBoolean()
  reset?: boolean;
}

/* ------------------------- Responses ------------------------- */

export class GalleryImageResponse {
  @IsString()
  id!: string;

  @IsIn(galleryItemTypes)
  type!: GalleryItemType;

  @IsString()
  groupId!: string;

  @IsString()
  groupName!: string;

  @OptionalString()
  name?: string;

  @OptionalString()
  imagePath?: string;

  @OptionalString()
  previewPath?: string;

  @OptionalString()
  thumbnailPath?: string;

  @OptionalBoolean()
  thumbnailPending?: boolean;

  // False when no file in the group can be rendered; the tile is an empty box.
  @OptionalBoolean()
  displayable?: boolean;

  @OptionalNumber()
  @Min(0)
  duration?: number;

  // Number of files besides the main one.
  @OptionalCount()
  sidecarCount?: number;

  @OptionalDate()
  capturedAt?: Date | null;

  @IsDate()
  createdAt!: Date;

  // For a photo, set only when it is directly in the requested parent album.
  @OptionalString()
  parentAlbumId?: string | null;

  @OptionalCount()
  photoCount?: number;

  @OptionalCount()
  subalbumCount?: number;
}

export class GalleryImagePageResponse {
  @IsArray()
  items!: GalleryImageResponse[];

  @IsBoolean()
  hasMore!: boolean;

  @OptionalCount()
  nextSkip?: number;
}

class GalleryTotals {
  @IsNumber()
  totalFiles!: number;

  @IsNumber()
  totalImages!: number;

  @IsNumber()
  indexedImages!: number;

  @IsNumber()
  storageSize!: number;

  trash!: StorageUsage;
}

export class GalleryStatsResponse extends GalleryTotals {
  @IsArray()
  groups!: GalleryGroupStatsResponse[];

  derivatives?: { thumbnails: StorageUsage; previews: StorageUsage };
}

export class GalleryGroupStatsResponse extends GalleryTotals {
  @IsString()
  groupId!: string;

  @IsString()
  groupName!: string;
}

export class GalleryScanFailureResponse {
  @IsString()
  path!: string;

  @IsString()
  messageKey!: ApiMessageKey;
}

export class GalleryScanResponse {
  @IsIn(galleryScanStatuses)
  status!: GalleryScanStatus;

  @IsIn(galleryScanPhases)
  phase!: GalleryScanPhase;

  @IsIn(galleryScanModes)
  mode!: GalleryScanMode;

  @IsBoolean()
  reset!: boolean;

  @IsNumber()
  @Min(0)
  @Max(100)
  progress!: number;

  @NonNegativeInt()
  totalFiles!: number;

  @NonNegativeInt()
  processedFiles!: number;

  @NonNegativeInt()
  filesSeen!: number;

  @NonNegativeInt()
  imageFiles!: number;

  @NonNegativeInt()
  sidecarFiles!: number;

  @NonNegativeInt()
  otherFiles!: number;

  @NonNegativeInt()
  indexedFiles!: number;

  @NonNegativeInt()
  movedFiles!: number;

  @NonNegativeInt()
  movedItems!: number;

  @NonNegativeInt()
  collisionRenamedItems!: number;

  @NonNegativeInt()
  skippedFiles!: number;

  @NonNegativeInt()
  skippedItems!: number;

  @NonNegativeInt()
  failedFiles!: number;

  @NonNegativeInt()
  failedItems!: number;

  @StringArray()
  reservedRoots!: string[];

  @StringArray()
  unknownRoots!: string[];

  @IsArray()
  failures!: GalleryScanFailureResponse[];

  @OptionalDate()
  startedAt?: Date;

  @OptionalDate()
  completedAt?: Date;

  @OptionalString()
  errorKey?: ApiMessageKey;
}
