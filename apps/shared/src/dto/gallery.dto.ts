import type { ApiMessageKey } from '../constants/api';
import type { StorageUsage } from './files.dto';
import { Transform } from 'class-transformer';
import { ArrayMaxSize, ArrayNotEmpty, IsBoolean, IsIn, IsOptional, MaxLength } from 'class-validator';
import { OptionalBoolean, OptionalString, PageSize, QueryStrings } from './validation';
import {
  GALLERY_PAGE_SIZE,
  galleryScanModes,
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
  @QueryStrings()
  @ArrayNotEmpty()
  @ArrayMaxSize(GALLERY_PAGE_SIZE)
  itemIds?: string[];

  @OptionalString()
  @MaxLength(256)
  cursor?: string;

  @PageSize()
  take?: number;

  @OptionalString()
  parentAlbumId?: string | null;

  @IsOptional()
  @IsIn(galleryViewModes)
  viewMode?: GalleryViewMode;

  @OptionalBoolean()
  trash?: boolean;

  @OptionalBoolean()
  includeMainSizes?: boolean;

  @QueryStrings()
  groupIds?: string[];

  @QueryStrings()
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

export interface GalleryImageResponse {
  id: string;
  type: GalleryItemType;
  groupId: string;
  groupName: string;
  name?: string;
  // A hint for ruling out possible Camera Roll matches, never proof of identity.
  mainSize?: number;
  // Optimistic concurrency token for transfers, including metadata edits.
  version?: string;
  // Fingerprint of the indexed components, independent of dates, albums and derivatives.
  contentVersion?: string;
  incomplete?: boolean;
  imagePath?: string;
  previewPath?: string;
  thumbnailPath?: string;
  thumbnailVersion?: string;
  thumbHash?: string;
  thumbnailPending?: boolean;

  // False when no file in the group can be rendered; the tile is an empty box.
  displayable?: boolean;
  duration?: number;

  // Number of files besides the main one.
  sidecarCount?: number;
  capturedAt?: Date | null;
  createdAt: Date;

  // For a photo, set only when it is directly in the requested parent album.
  parentAlbumId?: string | null;
  photoCount?: number;
  subalbumCount?: number;
}

export interface GalleryImagePageResponse {
  items: GalleryImageResponse[];
  hasMore: boolean;
  nextCursor?: string;
}

// Parallel arrays keep the position index small. Dates are epoch milliseconds.
// Count rows in the viewer's time zone after removing verified phone pairs.
export interface GalleryTimelineGroup {
  groupId: string;
  type: GalleryItemType;
  ids: string[];
  dates: number[];
  mainSizes?: (number | null)[];
}

interface GalleryTotals {
  totalFiles: number;
  totalImages: number;
  indexedImages: number;
  storageSize: number;
  trash: StorageUsage;
}

export interface GalleryStatsResponse extends GalleryTotals {
  groups: GalleryGroupStatsResponse[];
  derivatives?: { thumbnails: StorageUsage; previews: StorageUsage };
}

export interface GalleryGroupStatsResponse extends GalleryTotals {
  groupId: string;
  groupName: string;
}

export interface GalleryScanFailureResponse {
  path: string;
  messageKey: ApiMessageKey;
}

export interface GalleryScanResponse {
  status: GalleryScanStatus;
  phase: GalleryScanPhase;
  mode: GalleryScanMode;
  reset: boolean;
  progress: number;
  totalFiles: number;
  processedFiles: number;
  filesSeen: number;
  imageFiles: number;
  sidecarFiles: number;
  otherFiles: number;
  indexedFiles: number;
  movedFiles: number;
  movedItems: number;
  collisionRenamedItems: number;
  skippedFiles: number;
  skippedItems: number;
  failedFiles: number;
  failedItems: number;
  reservedRoots: string[];
  unknownRoots: string[];
  failures: GalleryScanFailureResponse[];
  startedAt?: Date;
  completedAt?: Date;
  errorKey?: ApiMessageKey;
}
