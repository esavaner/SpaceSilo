import { Transform } from 'class-transformer';
import { IsArray, IsBoolean, IsDate, IsIn, IsInt, IsNumber, IsOptional, IsString, Max, Min } from 'class-validator';

export const galleryItemTypes = ['photo', 'album'] as const;

export type GalleryItemType = (typeof galleryItemTypes)[number];

export const galleryViewModes = [
  'photos-only',
  'photos-and-albums',
  'albums-only',
  'photos-not-in-albums-only',
] as const;

export type GalleryViewMode = (typeof galleryViewModes)[number];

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

export class GalleryScanResponse {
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
