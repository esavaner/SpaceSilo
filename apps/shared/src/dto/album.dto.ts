import type { Prisma } from '../prisma/generated/client';
import { ArrayMaxSize, IsIn, IsNotEmpty, MaxLength } from 'class-validator';
import {
  NonEmptyString,
  OptionalNonEmptyString,
  OptionalString,
  OptionalStrings,
  SearchRequest,
  StringArray,
} from './validation';
import { DEVICE_MEDIA_CHECK_BATCH_MAX } from '../constants/device-media';

const albumChildDeletionActions = ['move-to-parent', 'delete-recursively'] as const;
export type AlbumChildDeletionAction = (typeof albumChildDeletionActions)[number];

export class CreateAlbumRequest {
  @OptionalString()
  parentId?: string | null;

  @OptionalStrings()
  photoIds?: string[];

  @NonEmptyString()
  name!: string;

  @OptionalNonEmptyString()
  shelfId?: string;
}

export class SyncAlbumMembershipRequest {
  @StringArray()
  @ArrayMaxSize(DEVICE_MEDIA_CHECK_BATCH_MAX)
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
  shelfId?: string;
}

export class SearchAlbumsRequest extends SearchRequest {
  @OptionalString()
  shelfId?: string;
}

export class UpdateAlbumRequest {
  @OptionalString()
  parentId?: string | null;

  @OptionalNonEmptyString()
  name?: string;
}

export const ALBUM_SELECT = { id: true, name: true, parentId: true, shelfId: true } satisfies Prisma.AlbumSelect;
export type AlbumResponse = Prisma.AlbumGetPayload<{ select: typeof ALBUM_SELECT }>;
export type AlbumSearchPathItem = Pick<AlbumResponse, 'id' | 'name'>;

export interface AlbumSearchResponse extends AlbumResponse {
  path: AlbumSearchPathItem[];
}

export interface AlbumSummary extends AlbumResponse {
  createdAt: Date;
  capturedAt: Date | null;
  photoCount: number;
  subalbumCount: number;
}

export interface AlbumPlacementResponse {
  id: string;
  shelfId: string;
  deletedAt: Date | null;
  photoIds: string[];
}
