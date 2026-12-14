import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsDate,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { NonEmptyString, NonNegativeInt, OptionalDate, OptionalString, StringArray } from './validation';
import { DEVICE_MEDIA_CHECK_BATCH_MAX } from '../constants/device-media';

export const albumChildDeletionActions = ['move-to-parent', 'delete-recursively'] as const;
export type AlbumChildDeletionAction = (typeof albumChildDeletionActions)[number];

/* ------------------------- Requests -------------------------- */

export class CreateAlbumRequest {
  @NonEmptyString()
  name!: string;

  @OptionalString()
  parentId?: string | null;

  @IsOptional()
  @StringArray()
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
  @IsOptional()
  @StringArray()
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

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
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

  @IsOptional()
  @StringArray()
  photoIds?: string[];
}

/* ------------------------- Responses ------------------------- */

export class AlbumSearchPathItem {
  @IsString()
  id!: string;

  @IsString()
  name!: string;
}

export class AlbumSearchResponse {
  @IsString()
  id!: string;

  @IsString()
  name!: string;

  @IsString()
  groupId!: string;

  @OptionalString()
  parentId?: string | null;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => AlbumSearchPathItem)
  path!: AlbumSearchPathItem[];
}

export class AlbumResponse {
  @IsString()
  id!: string;

  @IsString()
  name!: string;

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

  @IsOptional()
  @StringArray()
  subalbumIds?: string[];

  @IsOptional()
  @StringArray()
  photoIds?: string[];

  @IsOptional()
  @NonNegativeInt()
  photoCount?: number;

  @IsOptional()
  @NonNegativeInt()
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
