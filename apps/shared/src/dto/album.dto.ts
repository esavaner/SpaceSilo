import { Transform } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';
import { NonEmptyString, OptionalNonEmptyString, OptionalString, OptionalStrings, SearchLimit } from './validation';
import { DEVICE_MEDIA_CHECK_BATCH_MAX } from '../constants/device-media';

const albumChildDeletionActions = ['move-to-parent', 'delete-recursively'] as const;
export type AlbumChildDeletionAction = (typeof albumChildDeletionActions)[number];

class AlbumOptions {
  @OptionalString()
  parentId?: string | null;

  @OptionalStrings()
  photoIds?: string[];
}

export class CreateAlbumRequest extends AlbumOptions {
  @NonEmptyString()
  name!: string;

  @OptionalNonEmptyString()
  groupId?: string;
}

export class SyncAlbumMembershipRequest {
  @IsArray()
  @ArrayMaxSize(DEVICE_MEDIA_CHECK_BATCH_MAX)
  @IsString({ each: true })
  @IsNotEmpty({ each: true })
  @MaxLength(128, { each: true })
  photoIds!: string[];
}

export type SyncAlbumMembershipResponse = { available: boolean; photoIds: string[] };

export class DeleteAlbumRequest {
  @IsIn(albumChildDeletionActions)
  childAction!: AlbumChildDeletionAction;
}

export class FindAlbumsRequest {
  @OptionalString()
  parentId?: string | null;

  @OptionalString()
  groupId?: string;

  @IsOptional()
  @Transform(({ obj, key }) => {
    const value = (obj as Record<string, unknown>)[key];
    return value === 'true' ? true : value === 'false' ? false : value;
  })
  @IsBoolean()
  trash?: boolean;
}

export class SearchAlbumsRequest {
  @NonEmptyString()
  query!: string;

  @SearchLimit()
  limit?: number;

  @OptionalString()
  groupId?: string;
}

export class UpdateAlbumRequest extends AlbumOptions {
  @OptionalNonEmptyString()
  name?: string;
}

export interface AlbumSearchPathItem {
  id: string;
  name: string;
}

export interface AlbumSearchResponse extends AlbumSearchPathItem {
  groupId: string;
  parentId?: string | null;
  path: AlbumSearchPathItem[];
}

export interface AlbumSummary extends AlbumSearchPathItem {
  groupId: string;
  parentId: string | null;
  createdAt: Date;
  capturedAt: Date | null;
  photoCount: number;
  subalbumCount: number;
}

export interface AlbumPlacementResponse {
  id: string;
  groupId: string;
  deletedAt: Date | null;
  photoIds: string[];
}

export interface AlbumResponse extends AlbumSearchPathItem {
  capturedAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
  deletedAt?: Date | null;
  ownerId: string;
  groupId: string;
  groupName: string;
  parentId?: string | null;
  subalbumIds?: string[];
  photoIds?: string[];
  photoCount?: number;
  subalbumCount?: number;
}

export interface AlbumBulkActionResponse {
  action: 'delete-permanently';
  albumIds: string[];
  scope: 'all';
  status: 'success';
  count: number;
}
