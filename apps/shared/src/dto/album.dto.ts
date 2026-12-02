import { Type } from 'class-transformer';
import { IsArray, IsDate, IsInt, IsNotEmpty, IsOptional, IsString, Max, Min, ValidateNested } from 'class-validator';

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

export class FindAlbumsRequest {
  @IsOptional()
  @IsString()
  parentId?: string | null;

  @IsOptional()
  @IsString()
  groupId?: string;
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
