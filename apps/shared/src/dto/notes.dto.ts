import { Transform } from 'class-transformer';
import { IsBoolean, IsDate, IsHexColor, IsOptional, IsString } from 'class-validator';
import {
  NonEmptyString,
  OptionalCount,
  OptionalStrings,
  PageSize,
  OptionalBoolean,
  OptionalDate,
  OptionalString,
} from './validation';

/* ------------------------- Requests -------------------------- */

export class FindNotesRequest {
  @Transform(({ value }) => (value === undefined || Array.isArray(value) ? value : [value]))
  @OptionalStrings()
  groupIds?: string[];

  @OptionalString()
  query?: string;

  @OptionalCount()
  skip?: number;

  @PageSize()
  take?: number;
}

export class CreateNoteRequest {
  @NonEmptyString()
  groupId!: string;

  @OptionalString()
  title?: string;

  @NonEmptyString()
  content!: string;

  @OptionalBoolean()
  pinned?: boolean;

  @IsOptional()
  @IsHexColor()
  color?: string | null;
}

export class UpdateNoteRequest {
  @IsDate()
  updatedAt!: Date;

  @IsOptional()
  @NonEmptyString()
  groupId?: string;

  @OptionalString()
  title?: string;

  @IsOptional()
  @NonEmptyString()
  content?: string;

  @OptionalBoolean()
  pinned?: boolean;

  @IsOptional()
  @IsHexColor()
  color?: string | null;
}

/* ------------------------- Responses ------------------------- */

export class NoteResponse {
  @IsString()
  id!: string;

  @IsString()
  groupId!: string;

  @IsString()
  ownerId!: string;

  @OptionalString()
  title?: string | null;

  @IsString()
  content!: string;

  @IsBoolean()
  pinned!: boolean;

  @IsOptional()
  @IsHexColor()
  color?: string | null;

  @IsDate()
  createdAt!: Date;

  @IsDate()
  updatedAt!: Date;

  @OptionalDate()
  deletedAt?: Date | null;
}
