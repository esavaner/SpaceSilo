import { IsBoolean, IsDate, IsHexColor, IsNotEmpty, IsOptional, IsString } from 'class-validator';

/* ------------------------- Requests -------------------------- */

export class CreateNoteRequest {
  @IsString()
  @IsNotEmpty()
  groupId!: string;

  @IsOptional()
  @IsString()
  title?: string;

  @IsString()
  @IsNotEmpty()
  content!: string;

  @IsOptional()
  @IsBoolean()
  pinned?: boolean;

  @IsOptional()
  @IsHexColor()
  color?: string | null;
}

export class UpdateNoteRequest {
  @IsDate()
  updatedAt!: Date;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  groupId?: string;

  @IsOptional()
  @IsString()
  title?: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  content?: string;

  @IsOptional()
  @IsBoolean()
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

  @IsOptional()
  @IsString()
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

  @IsOptional()
  @IsDate()
  deletedAt?: Date | null;
}
