import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsDate,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import {
  NonEmptyString,
  NonNegativeInt,
  OptionalCount,
  OptionalDate,
  OptionalString,
  OptionalStrings,
  SearchLimit,
  StringArray,
} from './validation';
import { DEVICE_MEDIA_CHECK_BATCH_MAX } from '../constants/device-media';

export const albumChildDeletionActions = ['move-to-parent', 'delete-recursively'] as const;
export type AlbumChildDeletionAction = (typeof albumChildDeletionActions)[number];

/* ------------------------- Requests -------------------------- */

export class CreateAlbumRequest {
  @NonEmptyString()
  name!: string;

  @OptionalString()
  parentId?: string | null;

  @OptionalStrings()
  photoIds?: string[];

  @IsOptional()
  @NonEmptyString()
  groupId?: string;
}

export class AddPhotosToAlbumRequest {
  @StringArray()
  photoIds!: string[];
}

export class RemovePhotosFromAlbumRequest extends AddPhotosToAlbumRequest {}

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

export class DeleteAllTrashedAlbumsRequest {
  @OptionalStrings()
  groupIds?: string[];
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

export class UpdateAlbumRequest {
  @IsOptional()
  @NonEmptyString()
  name?: string;

  @OptionalString()
  parentId?: string | null;

  @OptionalStrings()
  photoIds?: string[];
}

/* ------------------------- Responses ------------------------- */

export class AlbumSearchPathItem {
  @IsString()
  id!: string;

  @IsString()
  name!: string;
}

export class AlbumSearchResponse extends AlbumSearchPathItem {
  @IsString()
  groupId!: string;

  @OptionalString()
  parentId?: string | null;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => AlbumSearchPathItem)
  path!: AlbumSearchPathItem[];
}

export class AlbumResponse extends AlbumSearchPathItem {
  @OptionalDate()
  capturedAt?: Date | null;

  @IsDate()
  createdAt!: Date;

  @IsDate()
  updatedAt!: Date;

  @OptionalDate()
  deletedAt?: Date | null;

  @IsString()
  ownerId!: string;

  @IsString()
  groupId!: string;

  @IsString()
  groupName!: string;

  @OptionalString()
  parentId?: string | null;

  @OptionalStrings()
  subalbumIds?: string[];

  @OptionalStrings()
  photoIds?: string[];

  @OptionalCount()
  photoCount?: number;

  @OptionalCount()
  subalbumCount?: number;
}

export class AlbumBulkActionResponse {
  @IsString()
  action!: 'delete-permanently';

  @StringArray()
  albumIds!: string[];

  @IsString()
  scope!: 'all';

  @IsString()
  status!: 'success';

  @NonNegativeInt()
  count!: number;
}
