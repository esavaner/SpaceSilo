import { Transform } from 'class-transformer';
import { IsArray, IsBoolean, IsDate, IsIn, IsInt, IsNumber, IsOptional, IsString, Max, Min } from 'class-validator';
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

export class FindGalleryImagesRequest {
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
  @IsString()
  parentAlbumId?: string | null;

  @IsOptional()
  @IsIn(galleryViewModes)
  viewMode?: GalleryViewMode;

  @IsOptional()
  @IsBoolean()
  condensed?: boolean;

  @IsOptional()
  @IsBoolean()
  trash?: boolean;

  @IsOptional()
  @Transform(({ value }) => (value === undefined ? undefined : Array.isArray(value) ? value : [value]))
  @IsArray()
  @IsString({ each: true })
  groupIds?: string[];

  @IsOptional()
  @Transform(({ value }) => (value === undefined ? undefined : Array.isArray(value) ? value : [value]))
  @IsArray()
  @IsString({ each: true })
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

  @IsOptional()
  @IsString()
  name?: string;

  @IsOptional()
  @IsString()
  imagePath?: string;

  @IsOptional()
  @IsString()
  previewPath?: string;

  @IsOptional()
  @IsString()
  thumbnailPath?: string;

  // False when no file in the group can be rendered; the tile is an empty box.
  @IsOptional()
  @IsBoolean()
  displayable?: boolean;

  @IsOptional()
  @IsNumber()
  @Min(0)
  duration?: number;

  // Number of files besides the main one.
  @IsOptional()
  @IsInt()
  @Min(0)
  sidecarCount?: number;

  @IsOptional()
  @IsDate()
  capturedAt?: Date | null;

  @IsDate()
  createdAt!: Date;

  // For a photo, set only when it is directly in the requested parent album.
  @IsOptional()
  @IsString()
  parentAlbumId?: string | null;

  @IsOptional()
  @IsInt()
  @Min(0)
  photoCount?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  subalbumCount?: number;
}

export class GalleryImagePageResponse {
  @IsArray()
  items!: GalleryImageResponse[];

  @IsBoolean()
  hasMore!: boolean;

  @IsOptional()
  @IsInt()
  @Min(0)
  nextSkip?: number;
}

export class GalleryStatsResponse {
  @IsNumber()
  totalFiles!: number;

  @IsNumber()
  totalImages!: number;

  @IsNumber()
  indexedImages!: number;

  @IsNumber()
  storageSize!: number;

  @IsArray()
  groups!: GalleryGroupStatsResponse[];
}

export class GalleryGroupStatsResponse {
  @IsString()
  groupId!: string;

  @IsString()
  groupName!: string;

  @IsNumber()
  totalFiles!: number;

  @IsNumber()
  totalImages!: number;

  @IsNumber()
  indexedImages!: number;

  @IsNumber()
  storageSize!: number;
}

export class GalleryScanFailureResponse {
  @IsString()
  path!: string;

  @IsString()
  messageKey!: string;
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

  @IsInt()
  @Min(0)
  totalFiles!: number;

  @IsInt()
  @Min(0)
  processedFiles!: number;

  @IsInt()
  @Min(0)
  filesSeen!: number;

  @IsInt()
  @Min(0)
  imageFiles!: number;

  @IsInt()
  @Min(0)
  sidecarFiles!: number;

  @IsInt()
  @Min(0)
  otherFiles!: number;

  @IsInt()
  @Min(0)
  indexedFiles!: number;

  @IsInt()
  @Min(0)
  movedFiles!: number;

  @IsInt()
  @Min(0)
  movedItems!: number;

  @IsInt()
  @Min(0)
  collisionRenamedItems!: number;

  @IsInt()
  @Min(0)
  skippedFiles!: number;

  @IsInt()
  @Min(0)
  skippedItems!: number;

  @IsInt()
  @Min(0)
  failedFiles!: number;

  @IsInt()
  @Min(0)
  failedItems!: number;

  @IsArray()
  @IsString({ each: true })
  reservedRoots!: string[];

  @IsArray()
  @IsString({ each: true })
  unknownRoots!: string[];

  @IsArray()
  failures!: GalleryScanFailureResponse[];

  @IsOptional()
  @IsDate()
  startedAt?: Date;

  @IsOptional()
  @IsDate()
  completedAt?: Date;

  @IsOptional()
  @IsString()
  errorKey?: string;

  // Kept for clients that still display the previous summary fields.
  @IsNumber()
  scannedImages!: number;

  @IsNumber()
  addedImages!: number;

  @IsArray()
  @IsString({ each: true })
  skippedPaths!: string[];

  @IsArray()
  @IsString({ each: true })
  failedPaths!: string[];
}
