import { IsDate, IsHexColor, IsOptional } from 'class-validator';
import { NonEmptyString, OptionalCount, QueryStrings, PageSize, OptionalBoolean, OptionalString } from './validation';

/* ------------------------- Requests -------------------------- */

export class FindNotesRequest {
  @QueryStrings()
  groupIds?: string[];

  @OptionalString()
  query?: string;

  @OptionalCount()
  skip?: number;

  @PageSize()
  take?: number;
}

class NoteOptions {
  @OptionalString()
  title?: string;

  @OptionalBoolean()
  pinned?: boolean;

  @IsOptional()
  @IsHexColor()
  color?: string | null;
}

export class CreateNoteRequest extends NoteOptions {
  @NonEmptyString()
  groupId!: string;

  @NonEmptyString()
  content!: string;
}

export class UpdateNoteRequest extends NoteOptions {
  @IsDate()
  updatedAt!: Date;

  @IsOptional()
  @NonEmptyString()
  groupId?: string;

  @IsOptional()
  @NonEmptyString()
  content?: string;
}

/* ------------------------- Responses ------------------------- */

export interface NoteResponse {
  id: string;
  groupId: string;
  ownerId: string;
  title?: string | null;
  content: string;
  pinned: boolean;
  color?: string | null;
  createdAt: Date;
  updatedAt: Date;
  deletedAt?: Date | null;
}
