import { IsBoolean, IsDate, IsHexColor, IsOptional, IsString } from 'class-validator';
import { NonEmptyString, OptionalBoolean, OptionalDate, OptionalString } from './validation';

/* ------------------------- Requests -------------------------- */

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
