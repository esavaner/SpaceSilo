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
import { DEVICE_MEDIA_CHECK_BATCH_MAX } from '../constants/device-media';

export const albumChildDeletionActions = ['move-to-parent', 'delete-recursively'] as const;
export type AlbumChildDeletionAction = (typeof albumChildDeletionActions)[number];

/* ------------------------- Requests -------------------------- */

export class CreateAlbumRequest {
  @IsString()
  @IsNotEmpty()
  name!: string;

  @IsOptional()
  @IsString()
  parentId?: string | null;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  photoIds?: string[];

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  groupId?: string;
}

export class AddPhotosToAlbumRequest {
  @IsArray()
  @IsString({ each: true })
  photoIds!: string[];
}

export class RemovePhotosFromAlbumRequest {
  @IsArray()
  @IsString({ each: true })
  photoIds!: string[];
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

export class DeleteAllTrashedAlbumsRequest {
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  groupIds?: string[];
}

export class FindAlbumsRequest {
  @IsOptional()
  @IsString()
  parentId?: string | null;

  @IsOptional()
  @IsString()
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
  @IsString()
  @IsNotEmpty()
  query!: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @IsOptional()
  @IsString()
  groupId?: string;
}

export class UpdateAlbumRequest {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  name?: string;

  @IsOptional()
  @IsString()
  parentId?: string | null;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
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

  @IsOptional()
  @IsString()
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

  @IsOptional()
  @IsDate()
  capturedAt?: Date | null;

  @IsDate()
  createdAt!: Date;

  @IsDate()
  updatedAt!: Date;

  @IsOptional()
  @IsDate()
  deletedAt?: Date | null;

  @IsString()
  ownerId!: string;

  @IsString()
  groupId!: string;

  @IsString()
  groupName!: string;

  @IsOptional()
  @IsString()
  parentId?: string | null;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  subalbumIds?: string[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  photoIds?: string[];

  @IsOptional()
  @IsInt()
  @Min(0)
  photoCount?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  subalbumCount?: number;
}

export class AlbumBulkActionResponse {
  @IsString()
  action!: 'delete-permanently';

  @IsArray()
  @IsString({ each: true })
  albumIds!: string[];

  @IsString()
  scope!: 'all';

  @IsString()
  status!: 'success';

  @IsInt()
  @Min(0)
  count!: number;
}
